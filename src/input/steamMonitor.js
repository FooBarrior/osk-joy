import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

/**
 * Monitors whether Steam is running by watching `~/.steam/steam.pid`, validating
 * `/proc/<pid>/comm`, and attaching a GLib child watch with targeted warning
 * suppression for non-child `waitid`/`waitpid` messages.
 */
export class SteamMonitor {
    /**
     * @param {{
     *   steamDir?: string,
     *   procDir?: string,
     *   expectedComm?: string,
     *   timer?: { scheduleTimeout?: Function, cancelTimeout?: Function }|null
     * }} [options] Optional overrides for testing.
     */
    constructor(options = {}) {
        this._steamDir = options.steamDir ?? GLib.build_filenamev([GLib.get_home_dir(), '.steam']);
        this._procDir = options.procDir ?? '/proc';
        this._expectedComm = options.expectedComm ?? 'steam';
        this._timer = options.timer ?? null;
        this._pidPath = GLib.build_filenamev([this._steamDir, 'steam.pid']);

        this._listeners = new Map();
        this._running = false;
        this._destroyed = false;
        this._monitor = null;
        this._monitorSignalId = 0;
        this._watchedPid = null;
        this._childWatchId = null;
        this._logHandlerId = null;
    }

    /**
     * Subscribes to monitor events (`'changed'`).
     *
     * @param {'changed'} eventName Event name.
     * @param {(running: boolean) => void} handler Callback invoked with running state.
     * @returns {() => void} Unsubscribe callback.
     */
    on(eventName, handler) {
        let handlers = this._listeners.get(eventName);
        if (!handlers) {
            handlers = new Set();
            this._listeners.set(eventName, handlers);
        }
        handlers.add(handler);
        return () => {
            handlers.delete(handler);
        };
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
     * Stops monitoring, removes active child watches and GLib log handlers,
     * and prevents further updates.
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
        this._listeners.clear();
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
        this._logHandlerId = GLib.log_set_handler(
            'GLib',
            GLib.LogLevelFlags.LEVEL_WARNING,
            (domain, level, msg) => {
                if (
                    msg?.includes(`waitid(pid:${pid},`) ||
                    msg?.includes(`waitpid(pid:${pid})`)
                ) {
                    return;
                }
                GLib.log_default_handler(domain, level, msg, null);
            }
        );

        this._childWatchId = GLib.child_watch_add(GLib.PRIORITY_DEFAULT, pid, () => {
            if (this._watchedPid !== pid)
                return;

            // GLib removes the dispatched one-shot child-watch GSource automatically.
            this._childWatchId = null;
            this._clearWatch();
            if (!this._destroyed)
                this._recheck(pid);
        });

        // Guard against immediate exit or PID reuse right as the watch attaches.
        if (!this._isExpectedProcess(pid)) {
            this._clearWatch();
            this._setRunning(false);
            return;
        }

        this._setRunning(true);
    }

    _clearWatch() {
        if (this._childWatchId !== null) {
            GLib.source_remove(this._childWatchId);
            this._childWatchId = null;
        }

        if (this._logHandlerId !== null) {
            GLib.log_remove_handler('GLib', this._logHandlerId);
            this._logHandlerId = null;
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
            return new TextDecoder().decode(bytes).trim();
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

    _emit(eventName, payload) {
        const handlers = this._listeners.get(eventName);
        if (!handlers)
            return;

        for (const handler of [...handlers])
            handler(payload);
    }
}
