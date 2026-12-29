import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import { EventEmitter } from '../core/eventEmitter.js';

const TEXT_DECODER = new TextDecoder();
const DEFAULT_POLL_INTERVAL_SEC = 2;

/**
 * Monitors whether Steam is running by watching `~/.steam/steam.pid` via
 * `Gio.FileMonitor`, validating `/proc/<pid>/comm`, and polling `/proc/<pid>`
 * coarsely only while a valid Steam PID is active.
 *
 * Emits `'changed'` with the current running boolean.
 */
export class SteamMonitor extends EventEmitter {
    /**
     * @param {{
     *   steamDir?: string,
     *   procDir?: string,
     *   expectedComm?: string,
     *   pollIntervalSec?: number,
     *   pollIntervalMs?: number|null,
     *   timer?: { scheduleTimeout?: Function, cancelTimeout?: Function }|null
     * }} [options] Optional overrides for testing.
     */
    constructor(options = {}) {
        super();
        this._steamDir = options.steamDir ?? GLib.build_filenamev([GLib.get_home_dir(), '.steam']);
        this._procDir = options.procDir ?? '/proc';
        this._expectedComm = options.expectedComm ?? 'steam';
        this._pollIntervalSec =
            Number.isFinite(options.pollIntervalSec) && options.pollIntervalSec > 0
                ? options.pollIntervalSec
                : DEFAULT_POLL_INTERVAL_SEC;
        this._pollIntervalMs =
            Number.isFinite(options.pollIntervalMs) && options.pollIntervalMs > 0
                ? options.pollIntervalMs
                : null;
        this._timer = options.timer ?? null;
        this._pidPath = GLib.build_filenamev([this._steamDir, 'steam.pid']);

        this._running = false;
        this._destroyed = false;
        this._monitor = null;
        this._monitorSignalId = 0;
        this._watchedPid = null;
        this._pollTimerId = null;
    }

    /**
     * Returns whether Steam is currently detected as running.
     *
     * @returns {boolean} Current running state.
     */
    isRunning() {
        return this._running;
    }

    /**
     * Starts directory monitoring on `steamDir` and checks the initial PID state.
     */
    start() {
        if (this._destroyed || this._monitor)
            return;

        try {
            const dirFile = Gio.File.new_for_path(this._steamDir);
            this._monitor = dirFile.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._monitorSignalId = this._monitor.connect(
                'changed',
                (_monitor, file, otherFile, _eventType) => {
                    if (this._destroyed)
                        return;

                    if (
                        file?.get_basename() === 'steam.pid' ||
                        otherFile?.get_basename() === 'steam.pid'
                    ) {
                        this._recheck();
                    }
                }
            );
        } catch (err) {
            console.error(`[osk-joy] Failed to watch ${this._steamDir}: ${err?.message ?? err}`);
        }

        this._recheck();
    }

    /**
     * Stops directory monitoring, cancels any active exit-poll timer, and
     * prevents further updates.
     */
    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;

        if (this._monitor) {
            if (this._monitorSignalId) {
                this._monitor.disconnect(this._monitorSignalId);
                this._monitorSignalId = 0;
            }
            this._monitor.cancel();
            this._monitor = null;
        }

        this._clearWatch();
        this._clearListeners();
        this._running = false;
    }

    _recheck(exitedPid = null) {
        if (this._destroyed)
            return;

        const pid = this._readPid();
        if (exitedPid !== null && pid === exitedPid) {
            this._clearWatch();
            this._setRunning(false);
            return;
        }

        const isExpected = pid > 0 && this._isExpectedProcess(pid);
        if (isExpected && pid === this._watchedPid) {
            this._setRunning(true);
            return;
        }

        this._clearWatch();
        if (!isExpected) {
            this._setRunning(false);
            return;
        }

        this._watchedPid = pid;
        this._startPollTimer(pid);
        this._setRunning(true);
    }

    _startPollTimer(pid) {
        if (this._destroyed)
            return;

        if (this._timer && typeof this._timer.scheduleTimeout === 'function') {
            const delayMs = this._pollIntervalMs ?? this._pollIntervalSec * 1000;
            this._pollTimerId = this._timer.scheduleTimeout(delayMs, () => {
                this._pollTimerId = null;
                if (this._destroyed || this._watchedPid !== pid)
                    return;

                if (this._isExpectedProcess(pid)) {
                    this._startPollTimer(pid);
                    return;
                }

                this._clearWatch();
                this._recheck(pid);
            });
            return;
        }

        const onPoll = () => {
            if (this._destroyed || this._watchedPid !== pid) {
                this._pollTimerId = null;
                return GLib.SOURCE_REMOVE;
            }

            if (this._isExpectedProcess(pid))
                return GLib.SOURCE_CONTINUE;

            this._pollTimerId = null;
            this._clearWatch();
            this._recheck(pid);
            return GLib.SOURCE_REMOVE;
        };

        if (this._pollIntervalMs !== null) {
            this._pollTimerId = GLib.timeout_add(
                GLib.PRIORITY_DEFAULT,
                this._pollIntervalMs,
                onPoll
            );
            return;
        }

        this._pollTimerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            this._pollIntervalSec,
            onPoll
        );
    }

    _clearWatch() {
        if (this._pollTimerId !== null) {
            if (this._timer && typeof this._timer.cancelTimeout === 'function')
                this._timer.cancelTimeout(this._pollTimerId);
            else
                GLib.source_remove(this._pollTimerId);
            this._pollTimerId = null;
        }

        this._watchedPid = null;
    }

    _readPid() {
        const raw = this._readTrimmed(this._pidPath);
        if (raw === null || !/^\d+$/.test(raw))
            return 0;

        const pid = Number.parseInt(raw, 10);
        return Number.isSafeInteger(pid) && pid > 0 ? pid : 0;
    }

    _isExpectedProcess(pid) {
        if (pid <= 0)
            return false;

        const commPath = GLib.build_filenamev([this._procDir, String(pid), 'comm']);
        if (this._readTrimmed(commPath) !== this._expectedComm)
            return false;

        const statPath = GLib.build_filenamev([this._procDir, String(pid), 'stat']);
        const stat = this._readTrimmed(statPath);
        if (stat !== null) {
            const rparen = stat.lastIndexOf(')');
            const state = rparen !== -1 ? stat.slice(rparen + 1).trimStart()[0] : null;
            if (state === 'Z' || state === 'X')
                return false;
        }

        return true;
    }

    _readTrimmed(path) {
        try {
            const [ok, bytes] = GLib.file_get_contents(path);
            if (!ok)
                return null;
            return TEXT_DECODER.decode(bytes).trim();
        } catch {
            return null;
        }
    }

    _setRunning(running) {
        const next = Boolean(running);
        if (this._running === next)
            return;

        this._running = next;
        this._emit('changed', next);
    }
}
