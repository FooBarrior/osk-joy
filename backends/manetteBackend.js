import { GamepadBackend, MANETTE_BUTTON_NAMES } from '../src/input/gamepadBackend.js';

const STICK_AXIS_MAP = Object.freeze({
    0x00: { stick: 'left', key: 'leftx' },
    0x01: { stick: 'left', key: 'lefty' },
    0x03: { stick: 'right', key: 'rightx' },
    0x04: { stick: 'right', key: 'righty' },
});

const HAT_AXIS_MAP = Object.freeze({
    0x10: { stateKey: 'hatX', negativeCode: 0x222, positiveCode: 0x223 },
    0x11: { stateKey: 'hatY', negativeCode: 0x220, positiveCode: 0x221 },
});

/**
 * libmanette (`gi://Manette?version=0.2`) gamepad input backend.
 */
export class ManetteBackend extends GamepadBackend {
    /**
     * @param {{ loadManette?: () => Promise<any> }} [options] Optional dependency overrides for testing.
     */
    constructor(options = {}) {
        super();
        this._loadManette = options.loadManette ?? (() => import('gi://Manette?version=0.2'));
        this._monitor = null;
        this._monitorSignalIds = [];
        this._devices = new Map();
        this._nextDeviceSeq = 1;
        this._available = false;
        this._availabilityReason = null;
        this._running = false;
        this._startGeneration = 0;
    }

    /**
     * Dynamically loads `gi://Manette?version=0.2` and begins monitoring devices.
     * Resolves cleanly if libmanette is missing or if `stop()` is called mid-load.
     *
     * @returns {Promise<void>}
     */
    async start() {
        if (this._running)
            return;

        this._running = true;
        const generation = ++this._startGeneration;

        let mod;
        try {
            mod = await this._loadManette();
        } catch (err) {
            if (!this._running || generation !== this._startGeneration)
                return;

            this._running = false;
            this._setAvailability(false, `libmanette unavailable: ${err?.message ?? String(err)}`);
            return;
        }

        if (!this._running || generation !== this._startGeneration)
            return;

        const Manette = mod?.default ?? mod;
        if (!Manette?.Monitor) {
            this._running = false;
            this._setAvailability(false, 'libmanette module missing Monitor class');
            return;
        }

        this._setAvailability(true, null);

        this._monitor = Manette.Monitor.new();
        this._monitorSignalIds = [
            this._monitor.connect('device-connected', (_monitor, device) => {
                this._addDevice(device);
            }),
            this._monitor.connect('device-disconnected', (_monitor, device) => {
                this._removeDevice(device);
            }),
        ];

        const iter = this._monitor.iterate();
        let [ok, device] = iter.next();
        while (ok) {
            if (device)
                this._addDevice(device);
            [ok, device] = iter.next();
        }
    }

    /**
     * Synchronously disconnects all monitor and device signals and clears state.
     */
    stop() {
        this._startGeneration++;
        this._running = false;

        if (this._monitor) {
            for (const signalId of this._monitorSignalIds)
                this._monitor.disconnect(signalId);
            this._monitorSignalIds = [];
            this._monitor = null;
        }

        for (const entry of this._devices.values()) {
            for (const signalId of entry.signalIds)
                entry.device.disconnect(signalId);
            entry.signalIds = [];
            entry.pressedButtons.clear();
        }
        this._devices.clear();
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
     * @returns {boolean} Whether libmanette loaded successfully.
     */
    isAvailable() {
        return this._available;
    }

    /**
     * @override
     * @returns {string|null} Reason when unavailable, or null.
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

    _addDevice(device) {
        if (!device || this._devices.has(device))
            return;

        const guid = device.get_guid() || 'unknown';
        const id = `${guid}#${this._nextDeviceSeq++}`;
        const name = device.get_name() || 'Gamepad';
        const hasSticks =
            typeof device.has_input === 'function'
                ? Boolean(device.has_input(0x03, 0x00))
                : false;

        const entry = {
            device,
            id,
            name,
            hasSticks,
            signalIds: [],
            axes: { leftx: 0, lefty: 0, rightx: 0, righty: 0 },
            pressedButtons: new Set(),
            hatX: 0,
            hatY: 0,
        };

        // Read Manette.Event properties strictly synchronously inside handlers.
        entry.signalIds = [
            device.connect('absolute-axis-event', (_dev, event) => {
                this._onAbsoluteAxis(entry, event);
            }),
            device.connect('button-press-event', (_dev, event) => {
                this._onButtonEvent(entry, event, true);
            }),
            device.connect('button-release-event', (_dev, event) => {
                this._onButtonEvent(entry, event, false);
            }),
            device.connect('hat-axis-event', (_dev, event) => {
                this._onHatAxis(entry, event);
            }),
            device.connect('disconnected', () => {
                this._removeDevice(device);
            }),
        ];

        this._devices.set(device, entry);
        this._emit('connected', { id: entry.id, name: entry.name });
    }

    _removeDevice(device) {
        const entry = this._devices.get(device);
        if (!entry)
            return;

        for (const signalId of entry.signalIds)
            entry.device.disconnect(signalId);
        entry.signalIds = [];
        entry.pressedButtons.clear();
        this._devices.delete(device);

        this._emit('disconnected', { id: entry.id, name: entry.name });
    }

    _onAbsoluteAxis(entry, event) {
        const [ok, axis, value] = event.get_absolute();
        if (!ok)
            return;

        const mapping = STICK_AXIS_MAP[axis];
        if (!mapping)
            return;

        entry.axes[mapping.key] = value;
        const isLeft = mapping.stick === 'left';
        this._emit('stick', {
            deviceId: entry.id,
            stick: mapping.stick,
            x: isLeft ? entry.axes.leftx : entry.axes.rightx,
            y: isLeft ? entry.axes.lefty : entry.axes.righty,
        });
    }

    _onButtonEvent(entry, event, pressed) {
        const [ok, code] = event.get_button();
        if (!ok)
            return;

        this._setButtonState(entry, code, pressed);
    }

    _onHatAxis(entry, event) {
        const [ok, axis, value] = event.get_hat();
        if (!ok)
            return;

        const hat = HAT_AXIS_MAP[axis];
        if (!hat || entry[hat.stateKey] === value)
            return;

        entry[hat.stateKey] = value;
        if (value === 0) {
            this._setButtonState(entry, hat.negativeCode, false);
            this._setButtonState(entry, hat.positiveCode, false);
            return;
        }

        const releaseFirst = value > 0 ? hat.negativeCode : hat.positiveCode;
        const pressSecond = value > 0 ? hat.positiveCode : hat.negativeCode;
        this._setButtonState(entry, releaseFirst, false);
        this._setButtonState(entry, pressSecond, true);
    }

    _setButtonState(entry, code, pressed) {
        // Deduplicate repeated button presses/releases (e.g. analog triggers).
        if (pressed) {
            if (entry.pressedButtons.has(code))
                return;
            entry.pressedButtons.add(code);
        } else {
            if (!entry.pressedButtons.has(code))
                return;
            entry.pressedButtons.delete(code);
        }

        this._emit('button', {
            deviceId: entry.id,
            code,
            name: MANETTE_BUTTON_NAMES[code] ?? null,
            pressed,
        });
    }
}
