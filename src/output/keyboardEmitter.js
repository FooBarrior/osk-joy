import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';

const SPECIAL_CHAR_KEYVALS = Object.freeze({
    '\n': Clutter.KEY_Return,
    '\t': Clutter.KEY_Tab,
    ' ': Clutter.KEY_space,
});

/** @type {Readonly<Record<string, number>>} */
export const NAMED_KEYVALS = Object.freeze({
    BackSpace: Clutter.KEY_BackSpace,
    Return: Clutter.KEY_Return,
    space: Clutter.KEY_space,
    Escape: Clutter.KEY_Escape,
    Tab: Clutter.KEY_Tab,
    Delete: Clutter.KEY_Delete,
    Left: Clutter.KEY_Left,
    Up: Clutter.KEY_Up,
    Down: Clutter.KEY_Down,
    Right: Clutter.KEY_Right,
});

/** @type {Readonly<Record<'shift'|'control'|'alt'|'super', number>>} */
export const MODIFIER_KEYVALS = Object.freeze({
    shift: Clutter.KEY_Shift_L,
    control: Clutter.KEY_Control_L,
    alt: Clutter.KEY_Alt_L,
    super: Clutter.KEY_Super_L,
});

/**
 * Abstract base class for keyboard output emitters.
 */
export class KeyboardEmitter {
    /**
     * Emits a single Unicode character or control whitespace (`'\n'`, `'\t'`, `' '`).
     *
     * @param {string} _ch Single character to emit.
     * @param {{ exactUnshifted?: boolean }} [_options] Emission options.
     */
    emitChar(_ch, _options) {
        throw new Error('Not implemented');
    }

    /**
     * Emits a key press and release for a Clutter/X11 keyval.
     *
     * @param {number} _keyval Keyval constant.
     * @param {{ exactUnshifted?: boolean }} [_options] Emission options.
     */
    emitKeyval(_keyval, _options) {
        throw new Error('Not implemented');
    }

    /**
     * Emits a key press and release for a named key in `NAMED_KEYVALS`.
     *
     * @param {string} _keyName Named key identifier.
     * @param {{ exactUnshifted?: boolean }} [_options] Emission options.
     */
    emitNamedKey(_keyName, _options) {
        throw new Error('Not implemented');
    }

    /**
     * Presses or releases a tracked modifier key.
     *
     * @param {'shift'|'control'|'alt'|'super'} _modifier Logical modifier name.
     * @param {boolean} _pressed Whether the modifier should be pressed.
     */
    setModifierPressed(_modifier, _pressed) {
        throw new Error('Not implemented');
    }

    /**
     * Releases all currently held modifier keys.
     */
    releaseAllModifiers() {
        throw new Error('Not implemented');
    }

    /**
     * Releases resources and prevents further key emission.
     */
    destroy() {
        throw new Error('Not implemented');
    }
}

/**
 * Keyboard emitter backed by a GNOME Shell Clutter virtual keyboard device.
 */
export class ClutterKeyboardEmitter extends KeyboardEmitter {
    /**
     * @param {{ createVirtualDevice?: () => any }} [options] Optional dependency override for testing.
     */
    constructor(options = {}) {
        super();
        this._createVirtualDevice = options.createVirtualDevice ?? null;
        this._virtualDevice = null;
        this._destroyed = false;
        this._heldModifiers = new Set();
    }

    /**
     * Presses or releases a tracked modifier key, skipping duplicate state transitions.
     *
     * @override
     * @param {'shift'|'control'|'alt'|'super'} modifier Logical modifier name.
     * @param {boolean} pressed Whether the modifier is pressed.
     */
    setModifierPressed(modifier, pressed) {
        if (this._destroyed || typeof modifier !== 'string')
            return;

        const keyval = Object.hasOwn(MODIFIER_KEYVALS, modifier)
            ? MODIFIER_KEYVALS[modifier]
            : undefined;
        if (!keyval)
            return;

        const nextPressed = Boolean(pressed);
        if (nextPressed === this._heldModifiers.has(modifier))
            return;

        const device = this._ensureVirtualDevice();
        if (!device)
            return;

        const timeUs = GLib.get_monotonic_time();
        if (nextPressed) {
            this._heldModifiers.add(modifier);
            device.notify_keyval(timeUs, keyval, Clutter.KeyState.PRESSED);
            return;
        }

        this._heldModifiers.delete(modifier);
        device.notify_keyval(timeUs, keyval, Clutter.KeyState.RELEASED);
    }

    /**
     * Releases every currently held modifier key and clears modifier tracking.
     *
     * @override
     */
    releaseAllModifiers() {
        if (this._destroyed || this._heldModifiers.size === 0)
            return;

        const device = this._virtualDevice;
        if (!device) {
            this._heldModifiers.clear();
            return;
        }

        const timeUs = GLib.get_monotonic_time();
        for (const modifier of [...this._heldModifiers]) {
            const keyval = MODIFIER_KEYVALS[modifier];
            if (keyval)
                device.notify_keyval(timeUs, keyval, Clutter.KeyState.RELEASED);
        }
        this._heldModifiers.clear();
    }

    /**
     * Emits a single character using Clutter keyval translation.
     *
     * @override
     * @param {string} ch Single character to emit.
     * @param {{ exactUnshifted?: boolean }} [options] Emission options.
     */
    emitChar(ch, options = {}) {
        if (this._destroyed || typeof ch !== 'string' || ch.length === 0)
            return;

        let keyval = Object.hasOwn(SPECIAL_CHAR_KEYVALS, ch)
            ? SPECIAL_CHAR_KEYVALS[ch]
            : undefined;
        if (keyval === undefined) {
            const codePoint = ch.codePointAt(0);
            if (codePoint === undefined)
                return;
            keyval = Clutter.unicode_to_keysym(codePoint);
        }

        this.emitKeyval(keyval, options);
    }

    /**
     * Emits a named key press and release from `NAMED_KEYVALS`.
     *
     * @override
     * @param {string} keyName Named key identifier.
     * @param {{ exactUnshifted?: boolean }} [options] Emission options.
     */
    emitNamedKey(keyName, options = {}) {
        if (this._destroyed || typeof keyName !== 'string' || keyName.length === 0)
            return;

        const keyval = Object.hasOwn(NAMED_KEYVALS, keyName)
            ? NAMED_KEYVALS[keyName]
            : undefined;
        if (!keyval)
            return;

        this.emitKeyval(keyval, options);
    }

    /**
     * Emits a keyval press followed immediately by release, temporarily lifting
     * held Shift when `exactUnshifted` is requested.
     *
     * @override
     * @param {number} keyval Clutter/X11 keysym value.
     * @param {{ exactUnshifted?: boolean }} [options] Emission options.
     */
    emitKeyval(keyval, options = {}) {
        if (this._destroyed || !keyval)
            return;

        const device = this._ensureVirtualDevice();
        if (!device)
            return;

        const { exactUnshifted = false } = options ?? {};
        const liftShift = Boolean(exactUnshifted) && this._heldModifiers.has('shift');
        const timeUs = GLib.get_monotonic_time();

        if (liftShift)
            device.notify_keyval(timeUs, MODIFIER_KEYVALS.shift, Clutter.KeyState.RELEASED);

        device.notify_keyval(timeUs, keyval, Clutter.KeyState.PRESSED);
        device.notify_keyval(timeUs, keyval, Clutter.KeyState.RELEASED);

        if (liftShift)
            device.notify_keyval(timeUs, MODIFIER_KEYVALS.shift, Clutter.KeyState.PRESSED);
    }

    /**
     * Releases any held modifiers, disposes the underlying Clutter virtual device,
     * and blocks further output.
     *
     * @override
     */
    destroy() {
        if (this._destroyed)
            return;

        this.releaseAllModifiers();
        this._destroyed = true;
        if (!this._virtualDevice)
            return;

        this._virtualDevice.run_dispose();
        this._virtualDevice = null;
    }

    _ensureVirtualDevice() {
        if (this._destroyed)
            return null;

        if (!this._virtualDevice) {
            if (this._createVirtualDevice) {
                this._virtualDevice = this._createVirtualDevice();
            } else {
                const seat = global.stage.context.get_backend().get_default_seat();
                this._virtualDevice = seat.create_virtual_device(
                    Clutter.InputDeviceType.KEYBOARD_DEVICE
                );
            }
        }

        return this._virtualDevice;
    }
}
