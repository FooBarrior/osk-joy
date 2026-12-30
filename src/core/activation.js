import { EventEmitter } from './eventEmitter.js';
import { angleToSector, clampStick } from './geometry.js';

/** @type {Readonly<{ leftEnter: number, leftExit: number, rightEnter: number, rightHold: number, rightRelease: number }>} */
export const DEFAULT_THRESHOLDS = Object.freeze({
    leftEnter: 0.45,
    leftExit: 0.28,
    rightEnter: 0.50,
    rightHold: 0.38,
    rightRelease: 0.22,
});

/** Minimum user-facing stick action threshold percent. */
export const MIN_STICK_THRESHOLD_PERCENT = 25;
/** Maximum user-facing stick action threshold percent. */
export const MAX_STICK_THRESHOLD_PERCENT = 85;
/** Percent at which thresholds equal DEFAULT_THRESHOLDS. */
export const DEFAULT_STICK_THRESHOLD_PERCENT = 50;

/**
 * Rounds and clamps a stick threshold percent; non-finite values fall back to the default.
 *
 * @param {number} percent Requested percent.
 * @returns {number} Integer percent within the allowed range.
 */
export function normalizeStickThresholdPercent(percent) {
    const value = Number(percent);
    if (!Number.isFinite(value))
        return DEFAULT_STICK_THRESHOLD_PERCENT;
    return Math.min(MAX_STICK_THRESHOLD_PERCENT, Math.max(MIN_STICK_THRESHOLD_PERCENT, Math.round(value)));
}

/**
 * Scales every DEFAULT_THRESHOLDS field proportionally by percent / 50.
 *
 * @param {number} percent Requested percent.
 * @returns {typeof DEFAULT_THRESHOLDS} Scaled thresholds rounded to 4 decimals.
 */
export function computeScaledThresholds(percent) {
    const factor = normalizeStickThresholdPercent(percent) / DEFAULT_STICK_THRESHOLD_PERCENT;
    const scaled = {};
    for (const [name, value] of Object.entries(DEFAULT_THRESHOLDS))
        scaled[name] = Math.round(value * factor * 10000) / 10000;
    return scaled;
}

/** @type {Readonly<Record<'l2'|'r2'|'l1'|'r1', 'shift'|'control'|'alt'|'super'>>} */
export const MODIFIER_BUTTON_MAP = Object.freeze({
    l2: 'shift',
    r2: 'control',
    l1: 'alt',
    r1: 'super',
});

/** @type {Readonly<Record<'dpleft'|'dpup'|'dpdown'|'dpright', 'Left'|'Up'|'Down'|'Right'>>} */
export const DPAD_KEY_MAP = Object.freeze({
    dpleft: 'Left',
    dpup: 'Up',
    dpdown: 'Down',
    dpright: 'Right',
});

/** @type {Readonly<{ delayMs: number, intervalMs: number }>} */
export const DEFAULT_REPEAT = Object.freeze({
    delayMs: 400,
    intervalMs: 60,
});

const FACE_BUTTONS = new Set(['y', 'x', 'a', 'b']);

function zeroStick() {
    return { x: 0, y: 0, r: 0, angleDeg: 0 };
}

function normalizeControllerOptions(options) {
    const opts = options ?? {};
    const hasOptionKeys =
        Object.hasOwn(opts, 'thresholds') ||
        Object.hasOwn(opts, 'repeatDelayMs') ||
        Object.hasOwn(opts, 'repeatIntervalMs') ||
        Object.hasOwn(opts, 'timer');
    return hasOptionKeys ? opts : { thresholds: opts };
}

/**
 * Dual-stick and gamepad-button activation state machine with hysteresis,
 * flick-and-release anti-wobble protection, momentary modifiers, and D-pad repeat.
 *
 * Emits `'state-changed'`, `'activate'`, `'modifier-changed'`,
 * `'button-activate'`, and `'dpad-activate'`.
 */
export class ActivationController extends EventEmitter {
    /**
     * @param {{
     *   thresholds?: Partial<typeof DEFAULT_THRESHOLDS>,
     *   repeatDelayMs?: number,
     *   repeatIntervalMs?: number,
     *   timer?: { scheduleTimeout: (ms: number, cb: () => void) => any, cancelTimeout: (id: any) => void }|null
     * }} [options] Controller configuration options.
     */
    constructor(options = {}) {
        super();
        const normalized = normalizeControllerOptions(options);
        this._thresholds = { ...DEFAULT_THRESHOLDS, ...(normalized.thresholds ?? {}) };
        this._repeatDelayMs = normalized.repeatDelayMs ?? DEFAULT_REPEAT.delayMs;
        this._repeatIntervalMs = normalized.repeatIntervalMs ?? DEFAULT_REPEAT.intervalMs;
        this._timer = normalized.timer ?? null;
        this._dpadTimerId = null;
        this._dpadSessionId = 0;
        this._resetState();
    }

    /**
     * Replaces activation thresholds (missing fields keep their defaults).
     *
     * @param {Partial<typeof DEFAULT_THRESHOLDS>} thresholds New thresholds.
     */
    setThresholds(thresholds) {
        this._thresholds = { ...DEFAULT_THRESHOLDS, ...(thresholds ?? {}) };
    }

    /**
     * @returns {typeof DEFAULT_THRESHOLDS} Copy of the active thresholds.
     */
    getThresholds() {
        return { ...this._thresholds };
    }

    /**
     * Updates stick coordinates and advances Layer 1 / Layer 2 selection state.
     *
     * @param {'left'|'right'} stick Which stick updated.
     * @param {number} rawX Horizontal axis input.
     * @param {number} rawY Vertical axis input.
     */
    updateStick(stick, rawX, rawY) {
        const clamped = clampStick(rawX, rawY);

        if (stick === 'left') {
            this._updateLeftStick(clamped);
            this._emit('state-changed', this.getState());
            return;
        }

        if (stick === 'right') {
            const activation = this._updateRightStick(clamped);
            // Emit state-changed before activate so listeners see cleared preview
            // and any reset() inside activate stays ordered after this update.
            this._emit('state-changed', this.getState());
            if (activation)
                this._emit('activate', activation);
            return;
        }

        throw new RangeError(`Unknown stick: ${stick}`);
    }

    /**
     * Processes modifier shoulder/trigger buttons, D-pad arrows, and face buttons.
     *
     * @param {{ name?: string, pressed?: boolean }} buttonEvent Button event payload.
     * @returns {boolean} True if the button was handled.
     */
    handleButton(buttonEvent) {
        const { name, pressed } = buttonEvent ?? {};
        if (typeof name !== 'string')
            return false;

        if (Object.hasOwn(MODIFIER_BUTTON_MAP, name))
            return this._handleModifierButton(MODIFIER_BUTTON_MAP[name], Boolean(pressed));

        if (Object.hasOwn(DPAD_KEY_MAP, name))
            return this._handleDpadButton(name, Boolean(pressed));

        if (FACE_BUTTONS.has(name))
            return this._handleFaceButton(name, Boolean(pressed));

        return false;
    }

    /**
     * Resets sticks, layers, active buttons, D-pad repeat, and active modifiers.
     */
    reset() {
        this._cancelDpadTimer();
        const activeModifiers = Object.keys(this._modifiers).filter((mod) => this._modifiers[mod]);
        this._resetStickAndButtonState();

        for (const modifier of activeModifiers) {
            this._modifiers[modifier] = false;
            this._emit('modifier-changed', {
                modifier,
                pressed: false,
                modifiers: { ...this._modifiers },
            });
        }

        this._emit('state-changed', this.getState());
    }

    /**
     * Returns a shallow snapshot of the current controller state.
     *
     * @returns {{
     *   leftStick: { x: number, y: number, r: number, angleDeg: number },
     *   rightStick: { x: number, y: number, r: number, angleDeg: number },
     *   layer1: number|null,
     *   layer2Preview: number|null,
     *   armedLayer2: number|null,
     *   modifiers: { shift: boolean, control: boolean, alt: boolean, super: boolean },
     *   nonShiftModifierActive: boolean,
     *   activeButtons: string[],
     *   activeDpad: string|null
     * }} State snapshot.
     */
    getState() {
        return {
            leftStick: { ...this._leftStick },
            rightStick: { ...this._rightStick },
            layer1: this._layer1,
            layer2Preview: this._layer2Preview,
            armedLayer2: this._armedLayer2,
            modifiers: { ...this._modifiers },
            nonShiftModifierActive:
                this._modifiers.control || this._modifiers.alt || this._modifiers.super,
            activeButtons: [...this._activeButtons],
            activeDpad: this._activeDpad,
        };
    }

    _resetState() {
        this._modifiers = {
            shift: false,
            control: false,
            alt: false,
            super: false,
        };
        this._resetStickAndButtonState();
    }

    _resetStickAndButtonState() {
        this._leftStick = zeroStick();
        this._rightStick = zeroStick();
        this._layer1 = null;
        this._layer2Preview = null;
        this._armedLayer2 = null;
        this._activeButtons = new Set();
        this._activeDpad = null;
    }

    _handleModifierButton(modifier, isPressed) {
        if (this._modifiers[modifier] === isPressed)
            return true;

        this._modifiers[modifier] = isPressed;
        this._emit('modifier-changed', {
            modifier,
            pressed: isPressed,
            modifiers: { ...this._modifiers },
        });
        this._emit('state-changed', this.getState());
        return true;
    }

    _handleDpadButton(name, isPressed) {
        if (isPressed) {
            if (this._activeDpad === name)
                return true;

            this._cancelDpadTimer();
            const sessionId = this._dpadSessionId;
            this._activeDpad = name;
            this._emit('dpad-activate', {
                direction: name,
                keyName: DPAD_KEY_MAP[name],
            });
            this._emit('state-changed', this.getState());

            if (this._activeDpad === name && this._dpadSessionId === sessionId)
                this._scheduleDpadRepeat(name, this._repeatDelayMs, sessionId);

            return true;
        }

        if (this._activeDpad === name) {
            this._cancelDpadTimer();
            this._activeDpad = null;
            this._emit('state-changed', this.getState());
        }

        return true;
    }

    _handleFaceButton(name, isPressed) {
        if (isPressed) {
            if (this._activeButtons.has(name))
                return true;

            this._activeButtons.add(name);
            this._emit('button-activate', {
                button: name,
                layer1: this._layer1,
                modifiers: { ...this._modifiers },
            });
            this._emit('state-changed', this.getState());
            return true;
        }

        if (this._activeButtons.delete(name))
            this._emit('state-changed', this.getState());

        return true;
    }

    _scheduleDpadRepeat(name, delayMs, sessionId) {
        if (!this._timer?.scheduleTimeout)
            return;

        this._dpadTimerId = this._timer.scheduleTimeout(delayMs, () => {
            this._dpadTimerId = null;
            if (this._activeDpad !== name || this._dpadSessionId !== sessionId)
                return;

            this._emit('dpad-activate', {
                direction: name,
                keyName: DPAD_KEY_MAP[name],
            });

            if (this._activeDpad === name && this._dpadSessionId === sessionId)
                this._scheduleDpadRepeat(name, this._repeatIntervalMs, sessionId);
        });
    }

    _cancelDpadTimer() {
        this._dpadSessionId++;
        if (this._dpadTimerId !== null && this._timer?.cancelTimeout)
            this._timer.cancelTimeout(this._dpadTimerId);
        this._dpadTimerId = null;
    }

    _updateLeftStick(clamped) {
        this._leftStick = clamped;
        const { leftEnter, leftExit } = this._thresholds;

        if (clamped.r >= leftEnter) {
            this._layer1 = angleToSector(clamped.angleDeg);
            return;
        }

        if (clamped.r <= leftExit) {
            this._layer1 = null;
            this._armedLayer2 = null;
            this._layer2Preview = null;
        }
    }

    _updateRightStick(clamped) {
        this._rightStick = clamped;
        const { rightEnter, rightHold, rightRelease } = this._thresholds;

        if (this._layer1 === null) {
            this._armedLayer2 = null;
            this._layer2Preview = null;
            return null;
        }

        if (clamped.r >= rightEnter) {
            const sector = angleToSector(clamped.angleDeg);
            this._armedLayer2 = sector;
            this._layer2Preview = sector;
            return null;
        }

        // Keep updating the armed sector while held outside the release deadband,
        // ignoring angle wobble as the stick springs back inside rightHold.
        if (this._armedLayer2 !== null && clamped.r >= rightHold) {
            const sector = angleToSector(clamped.angleDeg);
            this._armedLayer2 = sector;
            this._layer2Preview = sector;
            return null;
        }

        if (clamped.r <= rightRelease) {
            if (this._armedLayer2 === null) {
                this._layer2Preview = null;
                return null;
            }

            const activation = {
                layer1: this._layer1,
                layer2: this._armedLayer2,
            };
            this._armedLayer2 = null;
            this._layer2Preview = null;
            return activation;
        }

        return null;
    }
}
