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
    Print: Clutter.KEY_Print,
    Left: Clutter.KEY_Left,
    Up: Clutter.KEY_Up,
    Down: Clutter.KEY_Down,
    Right: Clutter.KEY_Right,
    F5: Clutter.KEY_F5,
    d: Clutter.KEY_d,
    Super_L: Clutter.KEY_Super_L,
    Control_L: Clutter.KEY_Control_L,
    Shift_L: Clutter.KEY_Shift_L,
    Alt_L: Clutter.KEY_Alt_L,
    Meta_L: Clutter.KEY_Meta_L,
    Hyper_L: Clutter.KEY_Hyper_L,
});

function toValidClutterKeyval(value) {
    return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? value
        : 0;
}

function unicodeCodePointToKeyval(codePoint) {
    if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10FFFF)
        return 0;
    if (codePoint >= 0xD800 && codePoint <= 0xDFFF)
        return 0;

    return toValidClutterKeyval(Clutter.unicode_to_keysym(codePoint));
}

/**
 * Resolves a key name or accelerator key token to a Clutter/X11 keyval without Gdk.
 *
 * @param {string} keyToken Key name, `XF86*` symbol, `0x...` keysym, `U+XXXX`, or single character.
 * @returns {number} Non-zero Clutter/X11 keyval, or `0` if unresolved.
 */
export function resolveClutterKeyval(keyToken) {
    if (typeof keyToken !== 'string' || keyToken.length === 0)
        return 0;

    if (Object.hasOwn(NAMED_KEYVALS, keyToken))
        return NAMED_KEYVALS[keyToken];

    const directKey = toValidClutterKeyval(Clutter[`KEY_${keyToken}`]);
    if (directKey > 0)
        return directKey;

    if (keyToken.startsWith('XF86') && keyToken.length > 4) {
        const xf86Key = toValidClutterKeyval(Clutter[`KEY_${keyToken.slice(4)}`]);
        if (xf86Key > 0)
            return xf86Key;
    }

    const hexMatch = /^0x([0-9a-f]+)$/i.exec(keyToken);
    if (hexMatch) {
        const parsed = Number.parseInt(hexMatch[1], 16);
        return Number.isFinite(parsed) && parsed > 0 && parsed <= 0xFFFFFFFF ? parsed : 0;
    }

    const unicodeMatch = /^U\+([0-9a-f]+)$/i.exec(keyToken);
    if (unicodeMatch)
        return unicodeCodePointToKeyval(Number.parseInt(unicodeMatch[1], 16));

    if ([...keyToken].length === 1)
        return unicodeCodePointToKeyval(keyToken.codePointAt(0));

    return 0;
}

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
     * Presses and holds a named key from `NAMED_KEYVALS`.
     *
     * @param {string} _keyName Named key identifier.
     */
    keyDown(_keyName) {
        throw new Error('Not implemented');
    }

    /**
     * Releases a previously held named key from `NAMED_KEYVALS`.
     *
     * @param {string} _keyName Named key identifier.
     */
    keyUp(_keyName) {
        throw new Error('Not implemented');
    }

    /**
     * Releases all currently held named keys.
     */
    releaseAllKeys() {
        throw new Error('Not implemented');
    }

    /**
     * Releases resources and prevents further key emission.
     */
    destroy() {
        throw new Error('Not implemented');
    }
}

function ensureClutterVirtualDevice(emitter, deviceType) {
    if (emitter._destroyed)
        return null;

    if (!emitter._virtualDevice) {
        if (emitter._createVirtualDevice) {
            emitter._virtualDevice = emitter._createVirtualDevice(deviceType);
        } else {
            const seat = global.stage.context.get_backend().get_default_seat();
            emitter._virtualDevice = seat.create_virtual_device(deviceType);
        }
    }

    return emitter._virtualDevice;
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
        this._heldNamedKeys = [];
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
     * Resolves a key token or named key identifier to a Clutter/X11 keyval.
     *
     * @param {string} keyToken Key name, `XF86*` symbol, `0x...`, `U+XXXX`, or single character.
     * @returns {number} Non-zero keyval, or `0` if unresolved.
     */
    resolveKeyval(keyToken) {
        return resolveClutterKeyval(keyToken);
    }

    /**
     * Emits a named key or accelerator key token press and release.
     *
     * @override
     * @param {string} keyName Named key or accelerator key token.
     * @param {{ exactUnshifted?: boolean }} [options] Emission options.
     */
    emitNamedKey(keyName, options = {}) {
        if (this._destroyed)
            return;

        const keyval = this.resolveKeyval(keyName);
        if (!keyval)
            return;

        this.emitKeyval(keyval, options);
    }

    /**
     * Presses and holds a named key or accelerator key token, skipping duplicates.
     *
     * @override
     * @param {string} keyName Named key or accelerator key token.
     */
    keyDown(keyName) {
        if (this._destroyed)
            return;

        const keyval = this.resolveKeyval(keyName);
        if (!keyval || this._heldNamedKeys.includes(keyName))
            return;

        const device = this._ensureVirtualDevice();
        if (!device)
            return;

        this._heldNamedKeys.push(keyName);
        device.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.PRESSED);
    }

    /**
     * Releases a previously held named key or accelerator key token.
     *
     * @override
     * @param {string} keyName Named key or accelerator key token.
     */
    keyUp(keyName) {
        if (this._destroyed)
            return;

        const keyval = this.resolveKeyval(keyName);
        if (!keyval)
            return;

        const idx = this._heldNamedKeys.lastIndexOf(keyName);
        if (idx === -1)
            return;

        this._heldNamedKeys.splice(idx, 1);
        const device = this._virtualDevice;
        if (!device)
            return;

        device.notify_keyval(GLib.get_monotonic_time(), keyval, Clutter.KeyState.RELEASED);
    }

    /**
     * Releases every currently held named key in reverse press order.
     *
     * @override
     */
    releaseAllKeys() {
        if (this._destroyed || this._heldNamedKeys.length === 0)
            return;

        const held = [...this._heldNamedKeys];
        this._heldNamedKeys.length = 0;

        const device = this._virtualDevice;
        if (!device)
            return;

        const timeUs = GLib.get_monotonic_time();
        for (let i = held.length - 1; i >= 0; i--) {
            const keyval = this.resolveKeyval(held[i]);
            if (keyval)
                device.notify_keyval(timeUs, keyval, Clutter.KeyState.RELEASED);
        }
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
     * Releases any held keys and modifiers, disposes the underlying Clutter
     * virtual device, and blocks further output.
     *
     * @override
     */
    destroy() {
        if (this._destroyed)
            return;

        this.releaseAllKeys();
        this.releaseAllModifiers();
        this._destroyed = true;
        if (!this._virtualDevice)
            return;

        this._virtualDevice.run_dispose();
        this._virtualDevice = null;
    }

    _ensureVirtualDevice() {
        return ensureClutterVirtualDevice(this, Clutter.InputDeviceType.KEYBOARD_DEVICE);
    }
}

/**
 * Abstract base class for pointer output emitters.
 */
export class PointerEmitter {
    /**
     * Emits a discrete vertical scroll wheel step.
     *
     * @param {'up'|'down'} _direction Scroll direction.
     */
    scrollVertical(_direction) {
        throw new Error('Not implemented');
    }

    /**
     * Releases resources and prevents further pointer emission.
     */
    destroy() {
        throw new Error('Not implemented');
    }
}

/**
 * Pointer emitter backed by a GNOME Shell Clutter virtual pointer device.
 */
export class ClutterPointerEmitter extends PointerEmitter {
    /**
     * @param {{ createVirtualDevice?: () => any }} [options] Optional dependency override for testing.
     */
    constructor(options = {}) {
        super();
        this._createVirtualDevice = options.createVirtualDevice ?? null;
        this._virtualDevice = null;
        this._destroyed = false;
    }

    /**
     * Emits a discrete vertical scroll step via the virtual pointer device.
     *
     * @override
     * @param {'up'|'down'} direction Scroll direction.
     */
    scrollVertical(direction) {
        if (this._destroyed || (direction !== 'up' && direction !== 'down'))
            return;

        const device = this._ensureVirtualDevice();
        if (!device)
            return;

        const scrollDirection = direction === 'up'
            ? Clutter.ScrollDirection.UP
            : Clutter.ScrollDirection.DOWN;
        device.notify_discrete_scroll(
            GLib.get_monotonic_time(),
            scrollDirection,
            Clutter.ScrollSource.WHEEL
        );
    }

    /**
     * Disposes the underlying Clutter virtual pointer device and blocks further output.
     *
     * @override
     */
    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        if (!this._virtualDevice)
            return;

        this._virtualDevice.run_dispose();
        this._virtualDevice = null;
    }

    _ensureVirtualDevice() {
        return ensureClutterVirtualDevice(this, Clutter.InputDeviceType.POINTER_DEVICE);
    }
}
