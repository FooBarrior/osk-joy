/**
 * Pure-JS global hotkey tracker and desktop controller bindings (Global Keys).
 */

import { DEFAULT_GLOBAL_ACCELS, buildDesktopButtonMap } from './accelerators.js';
import { DPAD_KEY_MAP, MAX_STICK_THRESHOLD_PERCENT, MIN_STICK_THRESHOLD_PERCENT } from './activation.js';
import { EventEmitter } from './eventEmitter.js';

/** @type {Readonly<Record<string, readonly string[]>>} */
export const DEFAULT_DESKTOP_BUTTONS = Object.freeze(
    Object.fromEntries(
        Object.entries(buildDesktopButtonMap(DEFAULT_GLOBAL_ACCELS))
            .map(([id, keys]) => [id, Object.freeze(keys)])
    )
);

/** @type {Readonly<Record<'dpleft'|'dpup'|'dpdown'|'dpright', 'Left'|'Up'|'Down'|'Right'>>} */
export const DEFAULT_DESKTOP_DPAD = DPAD_KEY_MAP;

/** @type {Readonly<{ threshold: number, intervalMs: number }>} */
export const DEFAULT_SCROLL_CONFIG = Object.freeze({
    threshold: 0.50,
    intervalMs: 100,
});

/**
 * Tracks the Guide + A (Button South / Cross) combo to toggle the OSK overlay
 * without leaking standalone Guide or the swallowed A release.
 */
export class GlobalHotkeyTracker {
    constructor() {
        this.reset();
    }

    /**
     * Processes a gamepad button event and reports whether it was consumed by
     * the global toggle chord.
     *
     * @param {{ name?: string|null, pressed?: boolean }} buttonEvent Normalized button event.
     * @returns {{ consumed: boolean, toggleOverlay: boolean }} Consumption and toggle result.
     */
    handleButton(buttonEvent) {
        const { name, pressed } = buttonEvent ?? {};
        if (typeof name !== 'string')
            return { consumed: false, toggleOverlay: false };

        const isPressed = Boolean(pressed);

        if (name === 'guide') {
            this._guidePressed = isPressed;
            return { consumed: true, toggleOverlay: false };
        }

        if (name === 'a') {
            if (isPressed && this._guidePressed) {
                this._swallowedSouthRelease = true;
                return { consumed: true, toggleOverlay: true };
            }

            if (!isPressed && this._swallowedSouthRelease) {
                this._swallowedSouthRelease = false;
                return { consumed: true, toggleOverlay: false };
            }
        }

        return { consumed: false, toggleOverlay: false };
    }

    /**
     * Clears tracked chord state.
     */
    reset() {
        this._guidePressed = false;
        this._swallowedSouthRelease = false;
    }
}

/**
 * Maps gamepad buttons, D-pad arrows, and right-stick vertical deflection to
 * desktop key holds and continuous scroll steps while the OSK is hidden.
 *
 * Emits `'key-down'`, `'key-up'`, and `'scroll'`.
 */
export class DesktopKeysController extends EventEmitter {
    /**
     * @param {{
     *   buttonMap?: Record<string, readonly string[]>,
     *   dpadMap?: Record<string, string>,
     *   scrollThreshold?: number,
     *   scrollIntervalMs?: number,
     *   timer?: { scheduleTimeout: (ms: number, cb: () => void) => any, cancelTimeout: (id: any) => void }|null,
     *   paused?: boolean
     * }} [options] Controller configuration options.
     */
    constructor(options = {}) {
        super();
        this._buttonMap = options.buttonMap ?? DEFAULT_DESKTOP_BUTTONS;
        this._dpadMap = options.dpadMap ?? DEFAULT_DESKTOP_DPAD;
        this._scrollThreshold = options.scrollThreshold ?? DEFAULT_SCROLL_CONFIG.threshold;
        this._scrollIntervalMs = options.scrollIntervalMs ?? DEFAULT_SCROLL_CONFIG.intervalMs;
        this._timer = options.timer ?? null;
        this._paused = Boolean(options.paused);

        this._heldKeyCounts = new Map();
        this._pressedButtons = new Set();
        this._dpadPressed = new Set();
        this._scrollDirection = null;
        this._scrollTimerId = null;
        this._scrollSessionId = 0;
    }

    /**
     * Sets the right-stick scroll threshold, clamped to the supported range.
     *
     * @param {number} threshold Deflection fraction.
     */
    setScrollThreshold(threshold) {
        if (!Number.isFinite(threshold))
            return;
        this._scrollThreshold = Math.min(
            MAX_STICK_THRESHOLD_PERCENT / 100,
            Math.max(MIN_STICK_THRESHOLD_PERCENT / 100, threshold)
        );
    }

    /**
     * @returns {number} Active scroll threshold.
     */
    getScrollThreshold() {
        return this._scrollThreshold;
    }

    /**
     * Returns whether desktop actions are currently paused.
     *
     * @returns {boolean} Pause state.
     */
    isPaused() {
        return this._paused;
    }

    /**
     * Pauses or resumes desktop key and scroll emission.
     *
     * @param {boolean} paused Next pause state.
     */
    setPaused(paused) {
        const nextPaused = Boolean(paused);
        if (nextPaused === this._paused)
            return;

        this._paused = nextPaused;
        if (nextPaused) {
            this.releaseAll();
            return;
        }

        if (this._scrollDirection !== null)
            this._startScrolling(this._scrollDirection);
    }

    /**
     * Replaces the desktop button binding map after releasing any held keys.
     *
     * @param {Record<string, readonly string[]>|null|undefined} buttonMap Next button bindings.
     */
    setButtonMap(buttonMap) {
        this.releaseAll();
        this._buttonMap = buttonMap ?? {};
    }

    /**
     * Processes a gamepad button press or release for mapped buttons and D-pad.
     *
     * @param {{ name?: string|null, pressed?: boolean }} buttonEvent Normalized button event.
     * @returns {boolean} True when an action was emitted while unpaused.
     */
    handleButton(buttonEvent) {
        const { name, pressed } = buttonEvent ?? {};
        if (typeof name !== 'string')
            return false;

        const isPressed = Boolean(pressed);

        if (Object.hasOwn(this._dpadMap, name)) {
            const keyName = this._dpadMap[name];
            // Keep D-pad pressed state synced across pause transitions so a
            // release while paused cannot leave the direction stuck afterwards.
            if (isPressed) {
                if (this._dpadPressed.has(name))
                    return false;
                this._dpadPressed.add(name);
                if (this._paused)
                    return false;
                this._pressKey(keyName);
                return true;
            }

            const wasPressed = this._dpadPressed.delete(name);
            if (this._paused || !wasPressed)
                return false;
            this._releaseKey(keyName);
            return true;
        }

        if (!Object.hasOwn(this._buttonMap, name) || this._paused)
            return false;

        const keys = this._buttonMap[name];
        if (!Array.isArray(keys) || keys.length === 0)
            return false;

        if (isPressed) {
            if (this._pressedButtons.has(name))
                return true;
            this._pressedButtons.add(name);
            for (const keyName of keys)
                this._pressKey(keyName);
            return true;
        }

        if (!this._pressedButtons.delete(name))
            return false;

        for (let i = keys.length - 1; i >= 0; i--)
            this._releaseKey(keys[i]);
        return true;
    }

    /**
     * Updates stick state and drives right-stick vertical scrolling.
     *
     * @param {'left'|'right'} stick Stick identifier.
     * @param {number} _x Horizontal stick axis.
     * @param {number} y Vertical stick axis.
     */
    updateStick(stick, _x, y) {
        if (stick !== 'right' || typeof y !== 'number' || Number.isNaN(y))
            return;

        const dir = y < -this._scrollThreshold
            ? 'up'
            : (y > this._scrollThreshold ? 'down' : null);
        const prev = this._scrollDirection;
        if (dir === prev)
            return;

        this._scrollDirection = dir;
        this._cancelScrollTimer();

        if (dir !== null && !this._paused)
            this._startScrolling(dir);
    }

    /**
     * Cancels active scroll repeats and releases held keys in reverse press order.
     */
    releaseAll() {
        this._cancelScrollTimer();
        this._pressedButtons.clear();
        if (this._heldKeyCounts.size === 0)
            return;

        const held = [...this._heldKeyCounts.keys()];
        this._heldKeyCounts.clear();
        for (let i = held.length - 1; i >= 0; i--)
            this._emit('key-up', { keyName: held[i] });
    }

    /**
     * Clears tracked D-pad state, pressed buttons, scroll direction, and held keys.
     */
    reset() {
        this._dpadPressed.clear();
        this._pressedButtons.clear();
        this._scrollDirection = null;
        this.releaseAll();
    }

    _pressKey(keyName) {
        const count = this._heldKeyCounts.get(keyName) ?? 0;
        this._heldKeyCounts.set(keyName, count + 1);
        if (count === 0)
            this._emit('key-down', { keyName });
    }

    _releaseKey(keyName) {
        const count = this._heldKeyCounts.get(keyName);
        if (!count)
            return;

        if (count === 1) {
            this._heldKeyCounts.delete(keyName);
            this._emit('key-up', { keyName });
            return;
        }

        this._heldKeyCounts.set(keyName, count - 1);
    }

    _startScrolling(direction) {
        const sessionId = this._scrollSessionId;
        this._emit('scroll', { direction });
        if (this._paused || this._scrollDirection !== direction || this._scrollSessionId !== sessionId)
            return;
        this._scheduleScrollRepeat(direction, sessionId);
    }

    _scheduleScrollRepeat(direction, sessionId) {
        if (!this._timer || typeof this._timer.scheduleTimeout !== 'function')
            return;

        this._scrollTimerId = this._timer.scheduleTimeout(this._scrollIntervalMs, () => {
            this._scrollTimerId = null;
            if (this._paused || this._scrollDirection !== direction || this._scrollSessionId !== sessionId)
                return;

            this._emit('scroll', { direction });
            if (!this._paused && this._scrollDirection === direction && this._scrollSessionId === sessionId)
                this._scheduleScrollRepeat(direction, sessionId);
        });
    }

    _cancelScrollTimer() {
        this._scrollSessionId++;
        if (this._scrollTimerId !== null && this._timer && typeof this._timer.cancelTimeout === 'function')
            this._timer.cancelTimeout(this._scrollTimerId);
        this._scrollTimerId = null;
    }
}
