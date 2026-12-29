/**
 * Two-layer radial wheel and face-button keymap for dual-stick text entry.
 *
 * Layer 1 (left stick) selects one of 6 sections; Layer 2 (right stick)
 * selects one of 6 symbols within that section, while face buttons provide
 * layer-contextual punctuation and editing keys.
 */

/** @type {readonly Readonly<{ id: string, label: string, symbols: readonly string[] }>[]} */
export const WHEEL_SECTIONS = Object.freeze([
    Object.freeze({ id: 'af', label: 'A–F', symbols: Object.freeze(['A', 'B', 'C', 'D', 'E', 'F']) }),
    Object.freeze({ id: 'gl', label: 'G–L', symbols: Object.freeze(['G', 'H', 'I', 'J', 'K', 'L']) }),
    Object.freeze({ id: 'mr', label: 'M–R', symbols: Object.freeze(['M', 'N', 'O', 'P', 'Q', 'R']) }),
    Object.freeze({ id: 'sx', label: 'S–X', symbols: Object.freeze(['S', 'T', 'U', 'V', 'W', 'X']) }),
    Object.freeze({ id: 'yz03', label: 'YZ 0–3', symbols: Object.freeze(['Y', 'Z', '0', '1', '2', '3']) }),
    Object.freeze({ id: '49', label: '4–9', symbols: Object.freeze(['4', '5', '6', '7', '8', '9']) }),
]);

/** @type {Readonly<Record<string, string>>} */
export const NUMBER_SHIFT_PAIRS = Object.freeze({
    '1': '\\',
    '2': '@',
    '3': '#',
    '4': '$',
    '5': '%',
    '6': '^',
    '7': '&',
    '8': '*',
    '9': '(',
    '0': ')',
});

/** @type {readonly ('y'|'x'|'a'|'b')[]} */
export const FACE_BUTTON_ORDER = Object.freeze(['y', 'x', 'a', 'b']);

/** @type {Readonly<Record<'y'|'x'|'a'|'b', string>>} */
export const FACE_BUTTON_GLYPHS = Object.freeze({
    y: '△',
    x: '□',
    a: '✕',
    b: '○',
});

function charBinding(button, ch, shiftedOnly = false, shiftEmitChar = null) {
    return Object.freeze({
        button,
        glyph: FACE_BUTTON_GLYPHS[button],
        label: ch,
        keyName: null,
        emitChar: ch,
        shiftedOnly,
        shiftEmitChar,
    });
}

function keyBinding(button, label, keyName) {
    return Object.freeze({
        button,
        glyph: FACE_BUTTON_GLYPHS[button],
        label,
        keyName,
        emitChar: null,
        shiftedOnly: false,
    });
}

/**
 * Face-button bindings active when no Layer 1 section is selected.
 *
 * @type {Readonly<Record<'y'|'x'|'a'|'b', Readonly<{
 *   button: string,
 *   glyph: string,
 *   label: string,
 *   keyName: string,
 *   emitChar: null,
 *   shiftedOnly: boolean
 * }>>>}
 */
export const FACE_BUTTON_IDLE_BINDINGS = Object.freeze({
    y: keyBinding('y', 'BkSp', 'BackSpace'),
    x: keyBinding('x', 'Enter', 'Return'),
    a: keyBinding('a', 'Space', 'space'),
    b: keyBinding('b', 'Esc', 'Escape'),
});

/**
 * Layer-specific face-button bindings indexed by Layer 1 section (`0..5`).
 *
 * @type {readonly Readonly<Record<'y'|'x'|'a'|'b', Readonly<{
 *   button: string,
 *   glyph: string,
 *   label: string,
 *   keyName: string|null,
 *   emitChar: string|null,
 *   shiftedOnly: boolean,
 *   shiftEmitChar?: string|null
 * }>>>[]}
 */
export const FACE_BUTTON_LAYER_BINDINGS = Object.freeze([
    Object.freeze({
        y: charBinding('y', '!', true),
        x: charBinding('x', ',', false),
        a: charBinding('a', '.', false),
        b: charBinding('b', '?', true),
    }),
    Object.freeze({
        y: charBinding('y', '-', false),
        x: charBinding('x', '_', true),
        a: charBinding('a', '=', false),
        b: charBinding('b', '+', true),
    }),
    Object.freeze({
        y: charBinding('y', '/', false),
        x: charBinding('x', '|', true),
        a: charBinding('a', ';', false),
        b: charBinding('b', ':', true),
    }),
    Object.freeze({
        y: charBinding('y', '[', false),
        x: charBinding('x', ']', false),
        a: charBinding('a', '{', true),
        b: charBinding('b', '}', true),
    }),
    Object.freeze({
        y: charBinding('y', "'", false),
        x: charBinding('x', '"', true),
        a: charBinding('a', '<', true),
        b: charBinding('b', '>', true),
    }),
    Object.freeze({
        y: charBinding('y', '`', false, '~'),
        x: keyBinding('x', 'PrtSc', 'Print'),
        a: keyBinding('a', 'Tab', 'Tab'),
        b: keyBinding('b', 'Del', 'Delete'),
    }),
]);

/**
 * Resolves Layer 1 sections, Layer 2 wheel symbols, and face-button bindings
 * under active modifier state.
 */
export class Keymap {
    constructor() {
        this._modifiers = {
            shift: false,
            control: false,
            alt: false,
            super: false,
        };
        this._buttonLayer = 0;
    }

    /**
     * Enables or disables shift (uppercase letters and number-shift pairs).
     *
     * @param {boolean} active Whether shift is active.
     */
    setShift(active) {
        this._modifiers.shift = Boolean(active);
    }

    /**
     * Returns whether shift is currently active.
     *
     * @returns {boolean} True when shift is active.
     */
    isShiftActive() {
        return this._modifiers.shift;
    }

    /**
     * Updates all tracked modifier flags.
     *
     * @param {Partial<{ shift: boolean, control: boolean, alt: boolean, super: boolean }>} [mods] Modifier flags.
     */
    setModifiers(mods = {}) {
        const next = mods ?? {};
        this._modifiers = {
            shift: Boolean(next.shift),
            control: Boolean(next.control),
            alt: Boolean(next.alt),
            super: Boolean(next.super),
        };
    }

    /**
     * Returns a shallow copy of the current modifier flags.
     *
     * @returns {{ shift: boolean, control: boolean, alt: boolean, super: boolean }} Modifier flags.
     */
    getModifiers() {
        return { ...this._modifiers };
    }

    /**
     * Returns whether any non-shift modifier (`control`, `alt`, `super`) is active.
     *
     * @returns {boolean} True when Control, Alt, or Super is active.
     */
    isNonShiftModifierActive() {
        return this._modifiers.control || this._modifiers.alt || this._modifiers.super;
    }

    /**
     * Sets the active Stage 2 button layer index.
     *
     * @param {number} layer Button layer index.
     */
    setButtonLayer(layer) {
        this._buttonLayer = layer ?? 0;
    }

    /**
     * Returns the active Stage 2 button layer index.
     *
     * @returns {number} Current button layer index.
     */
    getButtonLayer() {
        return this._buttonLayer;
    }

    /**
     * Returns metadata for all 6 Layer 1 wheel sections.
     *
     * @returns {Array<{ index: number, id: string, label: string, symbols: string[] }>} Section descriptors.
     */
    getLayer1Sections() {
        return WHEEL_SECTIONS.map((section, index) => ({
            index,
            id: section.id,
            label: section.label,
            symbols: [...section.symbols],
        }));
    }

    /**
     * Returns the 6 Layer 2 symbol entries for a Layer 1 section.
     *
     * @param {number|null} layer1Index Selected Layer 1 sector index (`0..5`).
     * @returns {Array<{
     *   index: number,
     *   display: string,
     *   cornerDisplay: string|null,
     *   emitChar: string,
     *   isDigit: boolean,
     *   exactUnshifted: boolean
     * }>|null} Symbol entries or null.
     */
    getLayer2Symbols(layer1Index) {
        if (
            layer1Index === null ||
            !Number.isInteger(layer1Index) ||
            layer1Index < 0 ||
            layer1Index >= WHEEL_SECTIONS.length
        ) {
            return null;
        }

        const section = WHEEL_SECTIONS[layer1Index];
        const nonShiftModActive = this.isNonShiftModifierActive();
        const shiftActive = this._modifiers.shift;

        return section.symbols.map((symbol, index) =>
            this._resolveWheelEntry(symbol, index, shiftActive, nonShiftModActive)
        );
    }

    /**
     * Resolves a single Layer 1 + Layer 2 coordinate pair to a symbol entry.
     *
     * @param {number|null} layer1Index Layer 1 section index (`0..5`).
     * @param {number|null} layer2Index Layer 2 symbol index (`0..5`).
     * @returns {{
     *   index: number,
     *   display: string,
     *   cornerDisplay: string|null,
     *   emitChar: string,
     *   isDigit: boolean,
     *   exactUnshifted: boolean
     * }|null} Resolved symbol or null.
     */
    resolveSymbol(layer1Index, layer2Index) {
        const symbols = this.getLayer2Symbols(layer1Index);
        if (
            !symbols ||
            layer2Index === null ||
            !Number.isInteger(layer2Index) ||
            layer2Index < 0 ||
            layer2Index >= symbols.length
        ) {
            return null;
        }

        return symbols[layer2Index];
    }

    /**
     * Returns face-button descriptors in `FACE_BUTTON_ORDER` for the idle or active layer.
     *
     * @param {number|null} layer1Index Active Layer 1 index (`0..5`), or `null` when idle.
     * @returns {Array<{
     *   button: string,
     *   glyph: string,
     *   label: string,
     *   emitChar: string|null,
     *   keyName: string|null,
     *   shiftedOnly: boolean,
     *   visible: boolean,
     *   exactUnshifted: boolean
     * }>|null} Ordered face-button descriptors or null if `layer1Index` is invalid.
     */
    getFaceButtonBindings(layer1Index) {
        if (layer1Index === null) {
            return FACE_BUTTON_ORDER.map((button) => ({
                ...FACE_BUTTON_IDLE_BINDINGS[button],
                visible: true,
                exactUnshifted: false,
            }));
        }

        if (
            !Number.isInteger(layer1Index) ||
            layer1Index < 0 ||
            layer1Index >= FACE_BUTTON_LAYER_BINDINGS.length
        ) {
            return null;
        }

        const layerBindings = FACE_BUTTON_LAYER_BINDINGS[layer1Index];
        const shiftActive = this._modifiers.shift;
        const nonShiftModActive = this.isNonShiftModifierActive();

        return FACE_BUTTON_ORDER.map((button) => {
            const raw = layerBindings[button];
            const visible = !(nonShiftModActive && raw.shiftedOnly);
            const useShiftVariant =
                Boolean(raw.shiftEmitChar) && shiftActive && !nonShiftModActive;
            const label = useShiftVariant ? raw.shiftEmitChar : raw.label;
            const emitChar = useShiftVariant ? raw.shiftEmitChar : raw.emitChar;
            // Lift held Shift around unshifted punctuation chars so LT+dot emits '.' rather than '>',
            // while keeping Shift active when shiftEmitChar is active (e.g. '~' on US XKB).
            const exactUnshifted =
                !useShiftVariant && !nonShiftModActive && !raw.shiftedOnly && raw.emitChar !== null;

            return {
                button: raw.button,
                glyph: raw.glyph,
                label,
                emitChar,
                keyName: raw.keyName,
                shiftedOnly: raw.shiftedOnly,
                visible,
                exactUnshifted,
            };
        });
    }

    /**
     * Resolves a single visible face-button binding for the given Layer 1 state.
     *
     * @param {string} buttonName Logical face button name (`'y'|'x'|'a'|'b'`).
     * @param {number|null} layer1Index Active Layer 1 index (`0..5`), or `null` when idle.
     * @returns {{
     *   button: string,
     *   glyph: string,
     *   label: string,
     *   emitChar: string|null,
     *   keyName: string|null,
     *   shiftedOnly: boolean,
     *   visible: boolean,
     *   exactUnshifted: boolean
     * }|null} Visible binding descriptor or null.
     */
    getButtonBinding(buttonName, layer1Index) {
        const bindings = this.getFaceButtonBindings(layer1Index);
        if (!bindings)
            return null;

        const match = bindings.find((binding) => binding.button === buttonName);
        return match && match.visible ? match : null;
    }

    _resolveWheelEntry(symbol, index, shiftActive, nonShiftModActive) {
        const isDigit = symbol >= '0' && symbol <= '9';
        if (!isDigit) {
            const resolved = shiftActive ? symbol : symbol.toLowerCase();
            return {
                index,
                display: resolved,
                cornerDisplay: null,
                emitChar: resolved,
                isDigit: false,
                exactUnshifted: false,
            };
        }

        if (nonShiftModActive) {
            return {
                index,
                display: symbol,
                cornerDisplay: null,
                emitChar: symbol,
                isDigit: true,
                exactUnshifted: false,
            };
        }

        const shifted = NUMBER_SHIFT_PAIRS[symbol];
        if (shiftActive) {
            return {
                index,
                display: shifted,
                cornerDisplay: symbol,
                emitChar: shifted,
                isDigit: true,
                exactUnshifted: shifted === '\\',
            };
        }

        return {
            index,
            display: symbol,
            cornerDisplay: shifted,
            emitChar: symbol,
            isDigit: true,
            exactUnshifted: false,
        };
    }
}
