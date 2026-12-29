/**
 * Pure-JS controller button glyph, label, and hint presets for PlayStation and Xbox styles.
 */

/**
 * Frozen button label style definitions keyed by style ID.
 *
 * @type {Readonly<Record<'playstation'|'xbox', Readonly<{
 *   id: 'playstation'|'xbox',
 *   label: string,
 *   faceGlyphs: Readonly<Record<'y'|'x'|'a'|'b', string>>,
 *   faceNames: Readonly<Record<'y'|'x'|'a'|'b', string>>,
 *   backGlyphs: Readonly<Record<'l1'|'r1'|'l2'|'r2', string>>,
 *   backNames: Readonly<Record<'l1'|'r1'|'l2'|'r2', string>>,
 *   modifierPills: readonly Readonly<{ key: 'shift'|'control'|'alt'|'super', label: string }>[],
 *   toggleHint: string
 * }>>>}
 */
export const BUTTON_STYLES = Object.freeze({
    playstation: Object.freeze({
        id: 'playstation',
        label: 'PlayStation',
        faceGlyphs: Object.freeze({ y: '△', x: '□', a: '✕', b: '○' }),
        faceNames: Object.freeze({
            y: 'Triangle (Top)',
            x: 'Square (Left)',
            a: 'Cross (Bottom)',
            b: 'Circle (Right)',
        }),
        backGlyphs: Object.freeze({ l1: 'L1', r1: 'R1', l2: 'L2', r2: 'R2' }),
        backNames: Object.freeze({
            l1: 'Left Bumper (L1)',
            r1: 'Right Bumper (R1)',
            l2: 'Left Trigger (L2)',
            r2: 'Right Trigger (R2)',
        }),
        modifierPills: Object.freeze([
            Object.freeze({ key: 'shift', label: 'L2 Shift' }),
            Object.freeze({ key: 'control', label: 'R2 Ctrl' }),
            Object.freeze({ key: 'alt', label: 'L1 Alt' }),
            Object.freeze({ key: 'super', label: 'R1 Win' }),
        ]),
        toggleHint:
            'Guide+✕: Toggle  •  L-Stick: Section  •  R-Stick: Symbol  •  L1/L2/R1/R2: Mods  •  D-Pad: Arrows',
    }),
    xbox: Object.freeze({
        id: 'xbox',
        label: 'Xbox',
        faceGlyphs: Object.freeze({ y: 'Y', x: 'X', a: 'A', b: 'B' }),
        faceNames: Object.freeze({
            y: 'Y (Top)',
            x: 'X (Left)',
            a: 'A (Bottom)',
            b: 'B (Right)',
        }),
        backGlyphs: Object.freeze({ l1: 'LB', r1: 'RB', l2: 'LT', r2: 'RT' }),
        backNames: Object.freeze({
            l1: 'Left Bumper (LB)',
            r1: 'Right Bumper (RB)',
            l2: 'Left Trigger (LT)',
            r2: 'Right Trigger (RT)',
        }),
        modifierPills: Object.freeze([
            Object.freeze({ key: 'shift', label: 'LT Shift' }),
            Object.freeze({ key: 'control', label: 'RT Ctrl' }),
            Object.freeze({ key: 'alt', label: 'LB Alt' }),
            Object.freeze({ key: 'super', label: 'RB Win' }),
        ]),
        toggleHint:
            'Guide+A: Toggle  •  L-Stick: Section  •  R-Stick: Symbol  •  LT/RT/LB/RB: Mods  •  D-Pad: Arrows',
    }),
});

/**
 * Normalizes a button style identifier to `'xbox'` or `'playstation'`.
 *
 * @param {string|null|undefined} style Raw button style value.
 * @returns {'playstation'|'xbox'} Normalized style ID.
 */
export function normalizeButtonStyle(style) {
    return style === 'xbox' ? 'xbox' : 'playstation';
}

/**
 * Returns the full specification object for a button style.
 *
 * @param {string|null|undefined} style Button style identifier.
 * @returns {(typeof BUTTON_STYLES)['playstation'] | (typeof BUTTON_STYLES)['xbox']} Style specification.
 */
export function getButtonStyleSpec(style) {
    return BUTTON_STYLES[normalizeButtonStyle(style)];
}

/**
 * Ordered button label style IDs derived from `BUTTON_STYLES`.
 *
 * @type {readonly ('playstation'|'xbox')[]}
 */
export const BUTTON_STYLE_IDS = Object.freeze(Object.keys(BUTTON_STYLES));

/**
 * Formats the display label used in preferences combo boxes for a button style.
 *
 * @param {string|null|undefined} style Button style identifier.
 * @returns {string} Formatted style choice label.
 */
export function formatButtonStyleChoiceLabel(style) {
    const spec = getButtonStyleSpec(style);
    const { y, x, a, b } = spec.faceGlyphs;
    const { l1, r2 } = spec.backGlyphs;
    return `${spec.label} (${y} ${x} ${a} ${b} / ${l1}–${r2})`;
}

/**
 * Formats Global Keys face and back button group descriptions for a button style.
 *
 * @param {string|null|undefined} style Button style identifier.
 * @returns {{ face: string, back: string }} Face and back group descriptions.
 */
export function getGlobalKeysGroupDescriptions(style) {
    const spec = getButtonStyleSpec(style);
    const shortFaceName = (id) => spec.faceNames[id].split(' (')[0];
    const { l1, r1, l2, r2 } = spec.backGlyphs;
    return {
        face:
            `Desktop hotkeys emitted by ${shortFaceName('a')}, ${shortFaceName('b')}, ` +
            `${shortFaceName('x')}, and ${shortFaceName('y')} while the OSK is hidden`,
        back:
            `Desktop hotkeys emitted by bumpers (${l1}/${r1}) and triggers (${l2}/${r2}) ` +
            'while the OSK is hidden',
    };
}

/**
 * Resolves `{ id, glyph, name }` for a face or back controller button under a style.
 *
 * @param {'a'|'b'|'x'|'y'|'l1'|'r1'|'l2'|'r2'|string} id Logical controller button ID.
 * @param {string|null|undefined} style Button style identifier.
 * @returns {{ id: string, glyph: string, name: string }|null} Button descriptor or `null` if unknown.
 */
export function getButtonDescriptor(id, style) {
    if (typeof id !== 'string')
        return null;

    const spec = getButtonStyleSpec(style);
    if (Object.hasOwn(spec.faceGlyphs, id))
        return { id, glyph: spec.faceGlyphs[id], name: spec.faceNames[id] };

    if (Object.hasOwn(spec.backGlyphs, id))
        return { id, glyph: spec.backGlyphs[id], name: spec.backNames[id] };

    return null;
}
