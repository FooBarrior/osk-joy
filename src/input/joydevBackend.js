import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';
import Gio from 'gi://Gio';

import { GamepadBackend, MANETTE_BUTTON_NAMES } from './gamepadBackend.js';
import {
    ABS_CNT,
    AXIS_MAX,
    AXIS_SPAN,
    BTN_TL2,
    BTN_TR2,
    DISALLOWED_INPUT_PROPS,
    HAT_AXIS_MAP,
    JS_EVENT_AXIS,
    JS_EVENT_BUTTON,
    JS_EVENT_INIT,
    JS_EVENT_SIZE,
    buildJoydevMaps,
    detectKernelWordBits,
    inspectSysfsDevice,
    parseJsEventFrame,
    parseModaliasCapabilities,
    parseSysfsBitmask,
    qualifyDeviceCapabilities,
} from './joydevSysfs.js';

export {
    ABS_CNT,
    AXIS_MAX,
    AXIS_SPAN,
    DISALLOWED_INPUT_PROPS,
    JS_EVENT_AXIS,
    JS_EVENT_BUTTON,
    JS_EVENT_INIT,
    JS_EVENT_SIZE,
    buildJoydevMaps,
    detectKernelWordBits,
    inspectSysfsDevice,
    parseJsEventFrame,
    parseModaliasCapabilities,
    parseSysfsBitmask,
    qualifyDeviceCapabilities,
};

export const RETRY_DELAYS_MS = Object.freeze([100, 300, 1000]);

const READ_CHUNK_BYTES = 512;
const TRIGGER_PRESS_THRESHOLD = 0.15;
const TRIGGER_RELEASE_THRESHOLD = 0.05;
const TRIGGER_INIT_CENTER_TOLERANCE = 1000;

const WATCH_CONDITION =
    GLib.IOCondition.IN |
    GLib.IOCondition.ERR |
    GLib.IOCondition.HUP |
    GLib.IOCondition.NVAL;

const DISCONNECT_CONDITIONS =
    GLib.IOCondition.ERR |
    GLib.IOCondition.HUP |
    GLib.IOCondition.NVAL;

function clampStickAxis(value) {
    return Math.max(-1, Math.min(1, value / AXIS_MAX));
}

function normalizeTriggerAxis(value, rest = -AXIS_MAX) {
    if (rest === 0)
        return Math.max(0, Math.min(1, value / AXIS_MAX));
    return Math.max(0, Math.min(1, (value + AXIS_MAX) / AXIS_SPAN));
}

function isGioError(err, code) {
    if (!err)
        return false;
    if (typeof err.matches === 'function' && err.matches(Gio.IOErrorEnum, code))
        return true;
    return err.code === code;
}

/**
 * Pure-GJS Linux joydev (`/dev/input/js*`) nonblocking gamepad input backend
 * with `/sys/class/input` qualification and `Gio.FileMonitor` hotplugging.
 */
export class JoydevBackend extends GamepadBackend {
    /**
     * @param {{
     *   devDir?: string,
     *   sysClassDir?: string,
     *   kernelWordBits?: number|null,
     *   openStream?: (devPath: string) => any,
     *   createMonitor?: (devDir: string) => any,
     *   addFdWatch?: (fd: number, condition: number, cb: (fd: number, cond: number) => boolean) => number,
     *   setFdNonblocking?: (fd: number) => boolean,
     *   removeSource?: (id: number) => boolean,
     *   timer?: { scheduleTimeout: (ms: number, cb: () => void) => any, cancelTimeout: (id: any) => void }|null
     * }} [options] Optional dependency overrides for unit and pipe testing.
     */
    constructor(options = {}) {
        super();
        this._devDir = options.devDir ?? '/dev/input';
        this._sysClassDir = options.sysClassDir ?? '/sys/class/input';
        this._kernelWordBits = options.kernelWordBits ?? null;
        this._openStream = options.openStream ??
            ((devPath) => Gio.File.new_for_path(devPath).read(null));
        this._createMonitor = options.createMonitor ??
            ((devDir) => Gio.File.new_for_path(devDir).monitor_directory(Gio.FileMonitorFlags.NONE, null));
        this._addFdWatch = options.addFdWatch ??
            ((fd, condition, cb) => GLibUnix.fd_add_full(GLib.PRIORITY_DEFAULT, fd, condition, cb));
        this._setFdNonblocking = options.setFdNonblocking ?? ((fd) => {
            try {
                return Boolean(GLibUnix.set_fd_nonblocking(fd, true));
            } catch {
                // Mocked addFdWatch tests may pass synthetic file descriptors.
                return Boolean(options.addFdWatch);
            }
        });
        this._removeSource = options.removeSource ?? ((id) => GLib.source_remove(id));
        this._timer = options.timer ?? {
            scheduleTimeout: (ms, cb) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                cb();
                return GLib.SOURCE_REMOVE;
            }),
            cancelTimeout: (id) => {
                if (id)
                    GLib.source_remove(id);
            },
        };

        this._monitor = null;
        this._monitorSignalId = 0;
        this._devices = new Map();
        this._retryTimers = new Map();
        this._retryAttempts = new Map();
        this._nextDeviceSeq = 1;
        this._available = false;
        this._availabilityReason = null;
        this._running = false;
    }

    /**
     * Opens and monitors `/dev/input`, scans existing `js*` devices, and begins
     * nonblocking `js_event` delivery.
     *
     * @returns {Promise<void>}
     */
    async start() {
        if (this._running)
            return;

        this._running = true;

        let jsNames;
        try {
            jsNames = this._listJoydevNames();
        } catch (err) {
            this._running = false;
            this._setAvailability(false, `Cannot read ${this._devDir}: ${err?.message ?? String(err)}`);
            return;
        }

        let monitor;
        try {
            monitor = this._createMonitor(this._devDir);
        } catch (err) {
            this._running = false;
            this._setAvailability(false, `Cannot watch ${this._devDir}: ${err?.message ?? String(err)}`);
            return;
        }

        this._monitor = monitor;
        this._monitorSignalId = this._monitor.connect(
            'changed',
            (_monitor, file, _otherFile, eventType) => {
                this._onDirectoryChanged(file, eventType);
            }
        );

        this._setAvailability(true, null);
        if (!this._running)
            return;

        for (const jsName of jsNames) {
            if (!this._running)
                break;
            this._probeAndOpen(jsName, 'created');
        }
    }

    /**
     * Synchronously stops directory monitoring, cancels retry timers, removes
     * fd watches, closes device streams, and clears active device state.
     */
    stop() {
        this._running = false;

        for (const timerId of this._retryTimers.values())
            this._timer.cancelTimeout(timerId);
        this._retryTimers.clear();
        this._retryAttempts.clear();

        if (this._monitor) {
            if (this._monitorSignalId) {
                this._monitor.disconnect(this._monitorSignalId);
                this._monitorSignalId = 0;
            }
            this._monitor.cancel();
            this._monitor = null;
        }

        for (const devPath of [...this._devices.keys()])
            this._removeDevice(devPath, false);
    }

    /**
     * @override
     * @returns {Array<{ id: string, name: string, hasSticks: boolean }>} Connected device summaries.
     */
    getDevices() {
        return [...this._devices.values()].map(({ id, name, hasSticks }) => ({
            id,
            name,
            hasSticks,
        }));
    }

    /**
     * @override
     * @returns {boolean} Whether `/dev/input` is readable and watched.
     */
    isAvailable() {
        return this._available;
    }

    /**
     * @override
     * @returns {string|null} Unavailability reason, or `null` when available.
     */
    getAvailabilityReason() {
        return this._availabilityReason;
    }

    _setAvailability(available, reason) {
        if (this._available === available && this._availabilityReason === reason)
            return;

        this._available = available;
        this._availabilityReason = reason;
        this._emit('availability-changed', { available, reason });
    }

    _listJoydevNames() {
        const dir = Gio.File.new_for_path(this._devDir);
        const enumerator = dir.enumerate_children(
            'standard::name',
            Gio.FileQueryInfoFlags.NONE,
            null
        );

        const names = [];
        try {
            let info = enumerator.next_file(null);
            while (info) {
                const name = info.get_name();
                if (/^js\d+$/.test(name))
                    names.push(name);
                info = enumerator.next_file(null);
            }
        } finally {
            enumerator.close(null);
        }

        names.sort((a, b) => Number.parseInt(a.slice(2), 10) - Number.parseInt(b.slice(2), 10));
        return names;
    }

    _onDirectoryChanged(file, eventType) {
        if (!this._running || !file)
            return;

        const jsName = file.get_basename();
        if (!/^js\d+$/.test(jsName))
            return;

        const devPath = GLib.build_filenamev([this._devDir, jsName]);

        if (eventType === Gio.FileMonitorEvent.DELETED) {
            this._clearRetry(jsName);
            this._removeDevice(devPath, true);
            return;
        }

        if (eventType === Gio.FileMonitorEvent.CREATED) {
            this._probeAndOpen(jsName, 'created');
            return;
        }

        if (eventType === Gio.FileMonitorEvent.ATTRIBUTE_CHANGED)
            this._probeAndOpen(jsName, 'attribute');
    }

    _probeAndOpen(jsName, mode = 'created') {
        if (!this._running)
            return;

        const devPath = GLib.build_filenamev([this._devDir, jsName]);
        if (this._devices.has(devPath)) {
            this._clearRetry(jsName);
            return;
        }

        if (mode === 'created')
            this._clearRetry(jsName);
        else if (mode === 'retry')
            this._cancelRetryTimer(jsName);

        const sysDeviceDir = GLib.build_filenamev([this._sysClassDir, jsName, 'device']);
        const info = inspectSysfsDevice(sysDeviceDir, {
            kernelWordBits: this._kernelWordBits,
        });
        if (!info) {
            this._clearRetry(jsName);
            return;
        }

        let stream;
        try {
            stream = this._openStream(devPath);
        } catch (err) {
            if (isGioError(err, Gio.IOErrorEnum.PERMISSION_DENIED)) {
                if (mode !== 'attribute' || !this._retryTimers.has(jsName))
                    this._scheduleRetry(jsName);
                return;
            }
            this._clearRetry(jsName);
            return;
        }

        if (!this._running) {
            this._closeStreamSafely(stream);
            return;
        }

        const fd = stream.get_fd();
        if (!this._setStreamNonblocking(fd)) {
            this._closeStreamSafely(stream);
            this._clearRetry(jsName);
            return;
        }

        const entry = {
            jsName,
            devPath,
            id: `${jsName}#${this._nextDeviceSeq++}`,
            name: info.name,
            hasSticks: info.hasSticks,
            axmap: info.axmap,
            btnmap: info.btnmap,
            stickAxes: info.stickAxes,
            triggerAxes: info.triggerAxes,
            triggerRest: new Map(),
            axes: { leftx: 0, lefty: 0, rightx: 0, righty: 0 },
            hatX: 0,
            hatY: 0,
            pressedButtons: new Set(),
            activeTriggerAxes: new Map([
                [BTN_TL2, new Set()],
                [BTN_TR2, new Set()],
            ]),
            remainder: null,
            stream,
            watchId: 0,
        };

        const watchId = this._addFdWatch(fd, WATCH_CONDITION, (_fd, condition) => {
            return this._onFdEvent(entry, condition);
        });
        if (!watchId) {
            this._closeStreamSafely(stream);
            this._clearRetry(jsName);
            return;
        }

        entry.watchId = watchId;
        this._clearRetry(jsName);
        this._devices.set(devPath, entry);
        this._emit('connected', { id: entry.id, name: entry.name });
    }

    _setStreamNonblocking(fd) {
        try {
            return Boolean(this._setFdNonblocking(fd));
        } catch {
            return false;
        }
    }

    _scheduleRetry(jsName) {
        if (!this._running)
            return;

        const attempt = this._retryAttempts.get(jsName) ?? 0;
        if (attempt >= RETRY_DELAYS_MS.length) {
            this._retryAttempts.delete(jsName);
            return;
        }

        this._retryAttempts.set(jsName, attempt + 1);
        const delayMs = RETRY_DELAYS_MS[attempt];
        const timerId = this._timer.scheduleTimeout(delayMs, () => {
            this._retryTimers.delete(jsName);
            if (this._running)
                this._probeAndOpen(jsName, 'retry');
        });
        this._retryTimers.set(jsName, timerId);
    }

    _cancelRetryTimer(jsName) {
        const timerId = this._retryTimers.get(jsName);
        if (timerId !== undefined) {
            this._retryTimers.delete(jsName);
            this._timer.cancelTimeout(timerId);
        }
    }

    _clearRetry(jsName) {
        this._cancelRetryTimer(jsName);
        this._retryAttempts.delete(jsName);
    }

    _onFdEvent(entry, condition) {
        if (!this._running || this._devices.get(entry.devPath) !== entry)
            return GLib.SOURCE_REMOVE;

        let shouldRemove = false;

        if ((condition & GLib.IOCondition.IN) !== 0) {
            while (this._running && this._devices.get(entry.devPath) === entry) {
                let bytes;
                try {
                    bytes = entry.stream.read_bytes(READ_CHUNK_BYTES, null);
                } catch (err) {
                    if (!isGioError(err, Gio.IOErrorEnum.WOULD_BLOCK))
                        shouldRemove = true;
                    break;
                }

                if (!bytes || bytes.get_size() === 0) {
                    shouldRemove = true;
                    break;
                }

                this._processBytes(entry, bytes.toArray());
            }
        }

        if (!this._running || this._devices.get(entry.devPath) !== entry)
            return GLib.SOURCE_REMOVE;

        if (shouldRemove || (condition & DISCONNECT_CONDITIONS) !== 0) {
            this._removeDevice(entry.devPath, true);
            return GLib.SOURCE_REMOVE;
        }

        return GLib.SOURCE_CONTINUE;
    }

    _processBytes(entry, chunk) {
        if (!chunk || chunk.length === 0)
            return;

        let buffer;
        if (entry.remainder && entry.remainder.length > 0) {
            buffer = new Uint8Array(entry.remainder.length + chunk.length);
            buffer.set(entry.remainder, 0);
            buffer.set(chunk, entry.remainder.length);
        } else {
            buffer = chunk;
        }

        const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        let offset = 0;

        while (offset + JS_EVENT_SIZE <= buffer.length) {
            if (!this._running || this._devices.get(entry.devPath) !== entry)
                return;

            const frame = parseJsEventFrame(view, offset);
            offset += JS_EVENT_SIZE;
            this._dispatchFrame(entry, frame);
        }

        entry.remainder = offset < buffer.length ? buffer.slice(offset) : null;
    }

    _dispatchFrame(entry, frame) {
        const emit = !frame.isInit;

        if (frame.type === JS_EVENT_BUTTON) {
            const code = entry.btnmap[frame.number];
            if (code !== undefined)
                this._setButtonState(entry, code, frame.value !== 0, emit);
            return;
        }

        if (frame.type !== JS_EVENT_AXIS)
            return;

        const absCode = entry.axmap[frame.number];
        if (absCode === undefined)
            return;

        const stickMapping = entry.stickAxes.get(absCode);
        if (stickMapping) {
            const norm = clampStickAxis(frame.value);
            entry.axes[stickMapping.key] = norm;
            if (emit) {
                const isLeft = stickMapping.stick === 'left';
                this._emit('stick', {
                    deviceId: entry.id,
                    stick: stickMapping.stick,
                    x: isLeft ? entry.axes.leftx : entry.axes.rightx,
                    y: isLeft ? entry.axes.lefty : entry.axes.righty,
                });
            }
            return;
        }

        const hat = HAT_AXIS_MAP[absCode];
        if (hat) {
            this._handleHatAxis(entry, hat, frame.value, emit);
            return;
        }

        const triggerCode = entry.triggerAxes.get(absCode);
        if (triggerCode !== undefined)
            this._handleTriggerAxis(entry, absCode, triggerCode, frame.value, emit, frame.isInit);
    }

    _handleHatAxis(entry, hat, value, emit) {
        const dir = Math.sign(value);
        if (entry[hat.stateKey] === dir)
            return;

        entry[hat.stateKey] = dir;
        if (dir === 0) {
            this._setButtonState(entry, hat.negativeCode, false, emit);
            this._setButtonState(entry, hat.positiveCode, false, emit);
            return;
        }

        const releaseFirst = dir > 0 ? hat.negativeCode : hat.positiveCode;
        const pressSecond = dir > 0 ? hat.positiveCode : hat.negativeCode;
        this._setButtonState(entry, releaseFirst, false, emit);
        this._setButtonState(entry, pressSecond, true, emit);
    }

    _handleTriggerAxis(entry, absCode, triggerCode, value, emit, isInit = false) {
        if (isInit) {
            const rest =
                value >= -TRIGGER_INIT_CENTER_TOLERANCE && value <= TRIGGER_INIT_CENTER_TOLERANCE
                    ? 0
                    : -AXIS_MAX;
            entry.triggerRest.set(absCode, rest);
        }

        const rest = entry.triggerRest.get(absCode) ?? -AXIS_MAX;
        const norm = normalizeTriggerAxis(value, rest);
        const activeAxes = entry.activeTriggerAxes.get(triggerCode);
        const wasActive = activeAxes.has(absCode);

        if (!wasActive && norm >= TRIGGER_PRESS_THRESHOLD) {
            activeAxes.add(absCode);
            this._setButtonState(entry, triggerCode, true, emit);
            return;
        }

        if (wasActive && norm <= TRIGGER_RELEASE_THRESHOLD) {
            activeAxes.delete(absCode);
            if (activeAxes.size === 0)
                this._setButtonState(entry, triggerCode, false, emit);
        }
    }

    _setButtonState(entry, code, pressed, emit) {
        if (pressed) {
            if (entry.pressedButtons.has(code))
                return;
            entry.pressedButtons.add(code);
        } else {
            if (!entry.pressedButtons.has(code))
                return;
            entry.pressedButtons.delete(code);
        }

        if (!emit)
            return;

        this._emit('button', {
            deviceId: entry.id,
            code,
            name: MANETTE_BUTTON_NAMES[code] ?? null,
            pressed,
        });
    }

    _removeDevice(devPath, emitDisconnected) {
        const entry = this._devices.get(devPath);
        if (!entry)
            return;

        this._devices.delete(devPath);

        if (entry.watchId) {
            const watchId = entry.watchId;
            entry.watchId = 0;
            this._removeSource(watchId);
        }

        this._closeStreamSafely(entry.stream);
        entry.stream = null;
        entry.pressedButtons.clear();
        entry.triggerRest.clear();
        entry.activeTriggerAxes.forEach((set) => set.clear());
        entry.remainder = null;

        if (emitDisconnected)
            this._emit('disconnected', { id: entry.id, name: entry.name });
    }

    _closeStreamSafely(stream) {
        if (!stream)
            return;
        try {
            stream.close(null);
        } catch {
            // Device node may already be gone after unplug.
        }
    }
}
