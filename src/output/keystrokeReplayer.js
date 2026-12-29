/**
 * Paced virtual keystroke replay scheduler with focus-restoration wait,
 * settle delay, and live target-window safety checks.
 */

import GLib from 'gi://GLib';

function createGlibTimer() {
    return {
        scheduleTimeout(ms, callback) {
            return GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                callback();
                return GLib.SOURCE_REMOVE;
            });
        },
        cancelTimeout(id) {
            if (id)
                GLib.source_remove(id);
        },
    };
}

/**
 * Coordinates focus-wait, settle delay, and paced virtual keystroke emission
 * after a Grab & Replay modal session releases focus back to the client window.
 */
export class KeystrokeReplayer {
    /**
     * @param {{
     *   emitter?: {
     *     emitChar: (ch: string) => void,
     *     emitNamedKey: (keyName: string) => void,
     *     releaseAllModifiers: () => void,
     *     releaseAllKeys: () => void
     *   }|null,
     *   canDeliver?: (targetWindow: any) => boolean,
     *   onFinished?: (() => void)|null,
     *   settleDelayMs?: number,
     *   focusWaitTimeoutMs?: number,
     *   charIntervalMs?: number,
     *   timer?: { scheduleTimeout: (ms: number, cb: () => void) => any, cancelTimeout: (id: any) => void }|null
     * }} [options] Replayer dependencies and timing configuration.
     */
    constructor({
        emitter = null,
        canDeliver = () => true,
        onFinished = null,
        settleDelayMs = 45,
        focusWaitTimeoutMs = 150,
        charIntervalMs = 4,
        timer = null,
    } = {}) {
        this._emitter = emitter ?? null;
        this._canDeliver = typeof canDeliver === 'function' ? canDeliver : () => true;
        this._onFinished = typeof onFinished === 'function' ? onFinished : null;
        this._settleDelayMs = settleDelayMs;
        this._focusWaitTimeoutMs = focusWaitTimeoutMs;
        this._charIntervalMs = charIntervalMs;
        this._timer = timer ?? createGlibTimer();

        this._targetWindow = null;
        this._targetUnmanagedId = 0;
        this._focusDisplay = null;
        this._focusWindowSignalId = 0;
        this._focusWaitTimerId = null;
        this._settleTimerId = null;
        this._replayTimerId = null;
        this._replaying = false;
        this._sessionId = 0;
        this._destroyed = false;
    }

    /**
     * Returns whether a focus wait, settle delay, or paced keystroke replay is
     * currently active.
     *
     * @returns {boolean} True while replay is in progress.
     */
    isReplaying() {
        return this._replaying;
    }

    /**
     * Returns the currently tracked target window while alive/managed, or `null`.
     *
     * @returns {any} Tracked target window or `null`.
     */
    getTargetWindow() {
        return this._targetWindow;
    }

    /**
     * Schedules paced keystroke replay after focus settles on `prevWindow`.
     *
     * @param {{ focus_window?: any, connect?: Function, disconnect?: Function }|null} display Display object exposing `focus_window` and `notify::focus-window`.
     * @param {{ connect?: Function, disconnect?: Function }|null} prevWindow Previously focused window, or `null`.
     * @param {{ text?: string, trailingReturn?: boolean }|null} payload Replay payload.
     */
    scheduleAfterFocus(display, prevWindow, payload) {
        if (this._destroyed)
            return;

        this._clearPendingState();

        const text = typeof payload?.text === 'string' ? payload.text : '';
        const trailingReturn = Boolean(payload?.trailingReturn);
        if (text.length === 0 && !trailingReturn) {
            this._onFinished?.();
            return;
        }

        const sessionId = ++this._sessionId;
        this._replaying = true;

        if (prevWindow) {
            this._targetWindow = prevWindow;
            this._targetUnmanagedId = prevWindow.connect('unmanaged', () => {
                this.cancel();
            });
        }

        if (prevWindow && display && display.focus_window !== prevWindow) {
            this._focusDisplay = display;
            this._focusWindowSignalId = display.connect('notify::focus-window', () => {
                if (this._sessionId !== sessionId)
                    return;

                if (display.focus_window === prevWindow) {
                    this._clearFocusWait();
                    this._startSettleTimer(sessionId, text, trailingReturn);
                }
            });

            this._focusWaitTimerId = this._timer.scheduleTimeout(this._focusWaitTimeoutMs, () => {
                this._focusWaitTimerId = null;
                if (this._sessionId !== sessionId)
                    return;

                this._clearFocusWait();
                this._startSettleTimer(sessionId, text, trailingReturn);
            });
            return;
        }

        this._startSettleTimer(sessionId, text, trailingReturn);
    }

    /**
     * Synchronously disconnects signals, cancels timers, clears target window,
     * and invokes `onFinished` if a replay was active.
     */
    cancel() {
        const wasReplaying = this._replaying;
        this._clearPendingState();
        if (wasReplaying && !this._destroyed)
            this._onFinished?.();
    }

    /**
     * Marks the replayer destroyed, cancels any pending replay, and releases
     * references.
     */
    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this.cancel();
        this._emitter = null;
        this._onFinished = null;
        this._canDeliver = () => false;
    }

    _clearPendingState() {
        this._sessionId++;
        this._replaying = false;
        this._clearFocusWait();
        this._clearTargetWindow();

        if (this._settleTimerId !== null) {
            const id = this._settleTimerId;
            this._settleTimerId = null;
            this._timer.cancelTimeout(id);
        }

        if (this._replayTimerId !== null) {
            const id = this._replayTimerId;
            this._replayTimerId = null;
            this._timer.cancelTimeout(id);
        }
    }

    _clearFocusWait() {
        if (this._focusDisplay && this._focusWindowSignalId)
            this._focusDisplay.disconnect(this._focusWindowSignalId);
        this._focusDisplay = null;
        this._focusWindowSignalId = 0;

        if (this._focusWaitTimerId !== null) {
            const id = this._focusWaitTimerId;
            this._focusWaitTimerId = null;
            this._timer.cancelTimeout(id);
        }
    }

    _clearTargetWindow() {
        if (this._targetWindow && this._targetUnmanagedId)
            this._targetWindow.disconnect(this._targetUnmanagedId);
        this._targetWindow = null;
        this._targetUnmanagedId = 0;
    }

    _startSettleTimer(sessionId, text, trailingReturn) {
        if (this._destroyed || this._sessionId !== sessionId)
            return;

        if (this._settleTimerId !== null) {
            const id = this._settleTimerId;
            this._settleTimerId = null;
            this._timer.cancelTimeout(id);
        }

        this._settleTimerId = this._timer.scheduleTimeout(this._settleDelayMs, () => {
            this._settleTimerId = null;
            if (this._destroyed || this._sessionId !== sessionId)
                return;

            if (!this._emitter || !this._canDeliver(this._targetWindow)) {
                this.cancel();
                return;
            }

            this._startPacedReplay(sessionId, text, trailingReturn);
        });
    }

    _startPacedReplay(sessionId, text, trailingReturn) {
        if (this._destroyed || this._sessionId !== sessionId)
            return;

        if (!this._emitter || !this._canDeliver(this._targetWindow)) {
            this.cancel();
            return;
        }

        const queue = Array.from(text).map((char) => ({ kind: 'char', char }));
        if (trailingReturn)
            queue.push({ kind: 'key', keyName: 'Return' });

        if (queue.length === 0) {
            this.cancel();
            return;
        }

        this._emitter.releaseAllModifiers();
        this._emitter.releaseAllKeys();

        let index = 0;
        const emitStep = (item) => {
            if (item.kind === 'key')
                this._emitter.emitNamedKey(item.keyName);
            else
                this._emitter.emitChar(item.char);
        };

        const stepNext = () => {
            if (this._destroyed || this._sessionId !== sessionId)
                return;

            if (!this._emitter || !this._canDeliver(this._targetWindow)) {
                this.cancel();
                return;
            }

            emitStep(queue[index++]);
            if (this._destroyed || this._sessionId !== sessionId)
                return;

            if (index >= queue.length) {
                this._finishReplay();
                return;
            }

            this._replayTimerId = this._timer.scheduleTimeout(this._charIntervalMs, () => {
                this._replayTimerId = null;
                stepNext();
            });
        };

        stepNext();
    }

    _finishReplay() {
        const wasReplaying = this._replaying;
        this._clearPendingState();
        if (wasReplaying && !this._destroyed)
            this._onFinished?.();
    }
}
