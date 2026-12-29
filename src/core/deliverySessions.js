/**
 * Pure-JS delivery session strategies separating Live keystroke emission from
 * Grab & Replay local composition editing.
 */

import { CompositionBuffer } from './compositionBuffer.js';

const MODIFIER_NAMES = Object.freeze(['shift', 'control', 'alt', 'super']);

/**
 * Live delivery session that forwards wheel symbols, face buttons, D-pad
 * arrows, and momentary modifiers directly to the keyboard emitter while
 * recording visible characters in the typed-output preview buffer.
 */
export class LiveDeliverySession {
    /**
     * @param {{
     *   keymap: import('./keymap.js').Keymap,
     *   emitter?: {
     *     emitChar?: Function,
     *     emitNamedKey?: Function,
     *     setModifierPressed?: Function
     *   }|null,
     *   typedBuffer?: import('./typedBuffer.js').TypedOutputBuffer|null,
     *   overlay?: {
     *     flashEmitted?: Function,
     *     flashButton?: Function,
     *     flashAction?: Function,
     *     setTypedText?: Function
     *   }|null,
     *   isShowTypedOutput?: () => boolean,
     *   isRestricted?: () => boolean,
     *   onEmitRecord?: ((text: string) => void)|null
     * }} options Session dependencies.
     */
    constructor({
        keymap,
        emitter = null,
        typedBuffer = null,
        overlay = null,
        isShowTypedOutput = () => true,
        isRestricted = () => false,
        onEmitRecord = null,
    }) {
        this._keymap = keymap;
        this._emitter = emitter;
        this._typedBuffer = typedBuffer;
        this._overlay = overlay;
        this._isShowTypedOutput = isShowTypedOutput;
        this._isRestricted = isRestricted;
        this._onEmitRecord = onEmitRecord;
    }

    /**
     * @returns {'live'} Active strategy mode identifier.
     */
    get mode() {
        return 'live';
    }

    /**
     * Synchronizes a modifier transition or modifier map to the virtual keyboard.
     *
     * @param {{ modifier?: string, pressed?: boolean, shift?: boolean, control?: boolean, alt?: boolean, super?: boolean }|null|undefined} payload Modifier transition or flag map.
     */
    handleModifier(payload) {
        if (!payload || !this._emitter)
            return;

        if (typeof payload.modifier === 'string') {
            this._emitter.setModifierPressed(payload.modifier, Boolean(payload.pressed));
            return;
        }

        for (const mod of MODIFIER_NAMES) {
            if (Object.hasOwn(payload, mod))
                this._emitter.setModifierPressed(mod, Boolean(payload[mod]));
        }
    }

    /**
     * Resolves and emits a Layer 1 + Layer 2 wheel symbol immediately.
     *
     * @param {{ layer1: number, layer2: number, modifiers?: Record<string, boolean> }} payload Symbol activation payload.
     */
    handleSymbol({ layer1, layer2, modifiers } = {}) {
        const mods = modifiers ?? this._keymap.getModifiers();
        const entry = this._keymap.resolveSymbol(layer1, layer2, mods);
        if (!entry)
            return;

        this._emitter?.emitChar(entry.emitChar, {
            exactUnshifted: entry.exactUnshifted,
        });
        this._recordTypedOutput(mods, (buf) => buf.appendChar(entry.emitChar));
        this._overlay?.flashEmitted(layer1, layer2);
    }

    /**
     * Resolves and emits a face-button binding immediately.
     *
     * @param {{ button: string, layer1: number|null, modifiers?: Record<string, boolean> }} payload Button activation payload.
     */
    handleButton({ button, layer1, modifiers } = {}) {
        const mods = modifiers ?? this._keymap.getModifiers();
        const binding = this._keymap.getButtonBinding(button, layer1, mods);
        if (!binding)
            return;

        const emitOptions = { exactUnshifted: binding.exactUnshifted };
        if (binding.emitChar !== null)
            this._emitter?.emitChar(binding.emitChar, emitOptions);
        else if (binding.keyName)
            this._emitter?.emitNamedKey(binding.keyName, emitOptions);

        this._recordTypedOutput(mods, (buf) => {
            if (binding.emitChar !== null)
                buf.appendChar(binding.emitChar);
            else if (binding.keyName)
                buf.applyNamedKey(binding.keyName);
        });
        this._overlay?.flashButton(button, binding.label);
    }

    /**
     * Emits a D-pad navigation key immediately.
     *
     * @param {{ keyName: string, modifiers?: Record<string, boolean> }} payload D-pad activation payload.
     */
    handleDpad({ keyName } = {}) {
        if (!keyName)
            return;

        this._emitter?.emitNamedKey(keyName);
        this._overlay?.flashAction(keyName);
    }

    /**
     * Clears the live typed-output preview buffer and display text.
     */
    reset() {
        this._typedBuffer?.clear();
        this._overlay?.setTypedText('');
    }

    _recordTypedOutput(modifiers, updater) {
        if (!this._typedBuffer || this._isRestricted() || !this._isShowTypedOutput())
            return;
        if (this._keymap.isNonShiftModifierActive(modifiers))
            return;

        updater(this._typedBuffer);
        const text = this._typedBuffer.getText();
        this._overlay?.setTypedText(text);
        this._onEmitRecord?.(text);
    }
}

/**
 * Grab & Replay delivery session that buffers edits locally in a
 * `CompositionBuffer`, suppresses live emitter modifiers and non-Shift
 * shortcuts (except `Ctrl+BackSpace` for word deletion), and delegates commit
 * or cancel actions to `onCommit`.
 */
export class GrabCompositionSession {
    /**
     * @param {{
     *   keymap: import('./keymap.js').Keymap,
     *   overlay?: {
     *     flashEmitted?: Function,
     *     flashButton?: Function,
     *     flashAction?: Function,
     *     setCompositionDisplay?: Function
     *   }|null,
     *   buffer?: CompositionBuffer|null,
     *   onCommit?: ((mode: 'commit-enter'|'cancel') => void)|null
     * }} options Session dependencies.
     */
    constructor({
        keymap,
        overlay = null,
        buffer = null,
        onCommit = null,
    }) {
        this._keymap = keymap;
        this._overlay = overlay;
        this._buffer = buffer ?? new CompositionBuffer();
        this._onCommit = onCommit;
    }

    /**
     * @returns {'grab'} Active strategy mode identifier.
     */
    get mode() {
        return 'grab';
    }

    /**
     * Suppresses virtual keyboard modifier emission during grabbed composition.
     *
     * @param {any} _modifiers Ignored modifier transition or flag map.
     */
    handleModifier(_modifiers) {
        // Grabbed sessions never emit live modifier key presses to clients.
    }

    /**
     * Inserts a resolved Layer 1 + Layer 2 wheel symbol into the local buffer
     * unless a non-Shift modifier is active.
     *
     * @param {{ layer1: number, layer2: number, modifiers?: Record<string, boolean> }} payload Symbol activation payload.
     */
    handleSymbol({ layer1, layer2, modifiers } = {}) {
        const mods = modifiers ?? this._keymap.getModifiers();
        if (this._keymap.isNonShiftModifierActive(mods))
            return;

        const entry = this._keymap.resolveSymbol(layer1, layer2, mods);
        if (!entry)
            return;

        this._buffer.insertText(entry.emitChar);
        this.syncDisplay();
        this._overlay?.flashEmitted(layer1, layer2);
    }

    /**
     * Applies face-button bindings to the local composition buffer or triggers
     * commit/cancel callbacks.
     *
     * @param {{ button: string, layer1: number|null, modifiers?: Record<string, boolean> }} payload Button activation payload.
     */
    handleButton({ button, layer1, modifiers } = {}) {
        const mods = modifiers ?? this._keymap.getModifiers();
        const binding = this._keymap.getButtonBinding(button, layer1, mods);
        if (!binding)
            return;

        const isCtrl = Boolean(mods.control);
        const isAlt = Boolean(mods.alt);
        const isSuper = Boolean(mods.super);

        if (isCtrl || isAlt || isSuper) {
            if (isCtrl && !isAlt && !isSuper && binding.emitChar === null && binding.keyName === 'BackSpace') {
                this._buffer.deleteWordBackward();
                this.syncDisplay();
                this._overlay?.flashButton(button, '⌫ word');
            }
            return;
        }

        if (binding.emitChar !== null) {
            this._buffer.insertText(binding.emitChar);
            this.syncDisplay();
            this._overlay?.flashButton(button, binding.label);
            return;
        }

        switch (binding.keyName) {
        case 'space':
            this._buffer.insertChar(' ');
            this.syncDisplay();
            this._overlay?.flashButton(button, binding.label);
            break;
        case 'Tab':
            this._buffer.insertTab();
            this.syncDisplay();
            this._overlay?.flashButton(button, binding.label);
            break;
        case 'BackSpace':
            this._buffer.backspace();
            this.syncDisplay();
            this._overlay?.flashButton(button, binding.label);
            break;
        case 'Delete':
            this._buffer.deleteForward();
            this.syncDisplay();
            this._overlay?.flashButton(button, binding.label);
            break;
        case 'Return':
            this._onCommit?.('commit-enter');
            break;
        case 'Escape':
            this._onCommit?.('cancel');
            break;
        default:
            break;
        }
    }

    /**
     * Moves the local composition cursor in response to D-pad arrows unless a
     * non-Shift modifier is active.
     *
     * @param {{ keyName: string, modifiers?: Record<string, boolean> }} payload D-pad activation payload.
     */
    handleDpad({ keyName, modifiers } = {}) {
        const mods = modifiers ?? this._keymap.getModifiers();
        if (this._keymap.isNonShiftModifierActive(mods))
            return;

        switch (keyName) {
        case 'Left':
            this._buffer.moveLeft();
            break;
        case 'Right':
            this._buffer.moveRight();
            break;
        case 'Up':
            this._buffer.moveStart();
            break;
        case 'Down':
            this._buffer.moveEnd();
            break;
        default:
            return;
        }

        this.syncDisplay();
        this._overlay?.flashAction(keyName);
    }

    /**
     * Returns the full buffered composition text.
     *
     * @returns {string} Buffered text.
     */
    getText() {
        return this._buffer.getText();
    }

    /**
     * Returns display text split around the composition caret.
     *
     * @returns {{ before: string, after: string }} Display segments.
     */
    getDisplayParts() {
        return this._buffer.getDisplayParts();
    }

    /**
     * Pushes the current composition display parts to the overlay.
     */
    syncDisplay() {
        if (this._overlay)
            this._overlay.setCompositionDisplay(this._buffer.getDisplayParts());
    }

    /**
     * Clears the buffered composition text and resets the cursor.
     */
    clear() {
        this._buffer.clear();
    }

    /**
     * Resets the composition session buffer.
     */
    reset() {
        this.clear();
    }
}
