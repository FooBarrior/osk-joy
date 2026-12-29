/**
 * Pure-JS GTK-style accelerator parsing, formatting, and Global Keys binding
 * resolution for controller buttons.
 */

/**
 * Canonical modifier key emission order and key token names.
 *
 * @type {readonly ('Control_L'|'Alt_L'|'Shift_L'|'Super_L'|'Hyper_L'|'Meta_L')[]}
 */
const CANONICAL_MODIFIER_ORDER = Object.freeze([
    'Control_L',
    'Alt_L',
    'Shift_L',
    'Super_L',
    'Hyper_L',
    'Meta_L',
]);

/** @type {Readonly<Record<string, string>>} */
const MODIFIER_TAG_MAP = Object.freeze({
    primary: 'Control_L',
    control: 'Control_L',
    ctrl: 'Control_L',
    ctl: 'Control_L',
    shift: 'Shift_L',
    shft: 'Shift_L',
    alt: 'Alt_L',
    super: 'Super_L',
    hyper: 'Hyper_L',
    meta: 'Meta_L',
});

/** @type {Readonly<Record<string, string>>} */
const MODIFIER_CANONICAL_TAGS = Object.freeze({
    Control_L: '<Control>',
    Alt_L: '<Alt>',
    Shift_L: '<Shift>',
    Super_L: '<Super>',
    Hyper_L: '<Hyper>',
    Meta_L: '<Meta>',
});

/** @type {Readonly<Record<string, string>>} */
const MODIFIER_HUMAN_LABELS = Object.freeze({
    Control_L: 'Ctrl',
    Alt_L: 'Alt',
    Shift_L: 'Shift',
    Super_L: 'Super',
    Hyper_L: 'Hyper',
    Meta_L: 'Meta',
});

/** @type {Readonly<Record<string, string>>} */
const KEY_HUMAN_LABELS = Object.freeze({
    space: 'Space',
    Return: 'Enter',
    KP_Enter: 'Enter',
    ISO_Enter: 'Enter',
    BackSpace: 'BkSp',
    Escape: 'Esc',
    Print: 'PrtSc',
    Sys_Req: 'PrtSc',
    Tab: 'Tab',
    ISO_Left_Tab: 'Tab',
    Delete: 'Del',
    KP_Delete: 'Del',
    Insert: 'Ins',
    KP_Insert: 'Ins',
    Page_Up: 'PgUp',
    Prior: 'PgUp',
    Page_Down: 'PgDn',
    Next: 'PgDn',
    Caps_Lock: 'Caps',
    Num_Lock: 'NumLock',
    Scroll_Lock: 'ScrollLock',
    comma: ',',
    period: '.',
    slash: '/',
    backslash: '\\',
    minus: '-',
    equal: '=',
    plus: '+',
    semicolon: ';',
    apostrophe: "'",
    grave: '`',
    bracketleft: '[',
    bracketright: ']',
    underscore: '_',
});

/**
 * Metadata and default bindings for configurable Global Keys buttons.
 *
 * @type {readonly Readonly<{
 *   id: 'a'|'b'|'x'|'y'|'l1'|'r1'|'l2'|'r2',
 *   group: 'face'|'back',
 *   glyph: string,
 *   name: string,
 *   defaultAccel: string
 * }>[]}
 */
export const GLOBAL_CONFIGURABLE_BUTTONS = Object.freeze([
    Object.freeze({ id: 'a', group: 'face', glyph: '✕', name: 'Cross (Button South)', defaultAccel: 'space' }),
    Object.freeze({ id: 'b', group: 'face', glyph: '○', name: 'Circle (Button East)', defaultAccel: 'Escape' }),
    Object.freeze({ id: 'x', group: 'face', glyph: '□', name: 'Square (Button West)', defaultAccel: 'Return' }),
    Object.freeze({ id: 'y', group: 'face', glyph: '△', name: 'Triangle (Button North)', defaultAccel: 'BackSpace' }),
    Object.freeze({ id: 'l1', group: 'back', glyph: 'L1', name: 'Left Bumper (L1 / LB)', defaultAccel: '<Super>d' }),
    Object.freeze({ id: 'r1', group: 'back', glyph: 'R1', name: 'Right Bumper (R1 / RB)', defaultAccel: '' }),
    Object.freeze({ id: 'l2', group: 'back', glyph: 'L2', name: 'Left Trigger (L2 / LT)', defaultAccel: '' }),
    Object.freeze({ id: 'r2', group: 'back', glyph: 'R2', name: 'Right Trigger (R2 / RT)', defaultAccel: 'F5' }),
]);

/**
 * Default GTK accelerator strings keyed by controller button ID.
 *
 * @type {Readonly<Record<'a'|'b'|'x'|'y'|'l1'|'r1'|'l2'|'r2', string>>}
 */
export const DEFAULT_GLOBAL_ACCELS = Object.freeze(
    Object.fromEntries(GLOBAL_CONFIGURABLE_BUTTONS.map((btn) => [btn.id, btn.defaultAccel]))
);

function formatKeyTokenHuman(keyToken) {
    if (Object.hasOwn(KEY_HUMAN_LABELS, keyToken))
        return KEY_HUMAN_LABELS[keyToken];

    if (/^[a-z]$/.test(keyToken))
        return keyToken.toUpperCase();

    if (keyToken.startsWith('XF86') && keyToken.length > 4)
        return keyToken.slice(4);

    return keyToken;
}

/**
 * Parses a GTK-style accelerator string into canonical modifiers, key token,
 * ordered key emission list, and normalized accelerator string.
 *
 * @param {string|null|undefined} accelStr Accelerator string such as `'<Primary><Shift>t'`.
 * @returns {{ modifiers: string[], keyToken: string, keys: string[], normalized: string }|null}
 *   Parsed accelerator object, or `null` if empty or malformed.
 */
export function parseAccelerator(accelStr) {
    if (typeof accelStr !== 'string')
        return null;

    let rest = accelStr.trim();
    if (rest.length === 0)
        return null;

    const seenModifiers = new Set();
    while (rest.startsWith('<')) {
        const closeIdx = rest.indexOf('>');
        if (closeIdx === -1)
            return null;

        const tag = rest.slice(1, closeIdx).trim().toLowerCase();
        const modKey = Object.hasOwn(MODIFIER_TAG_MAP, tag)
            ? MODIFIER_TAG_MAP[tag]
            : null;
        if (!modKey)
            return null;

        seenModifiers.add(modKey);
        rest = rest.slice(closeIdx + 1).trimStart();
    }

    const keyToken = rest.trim();
    if (keyToken.length === 0 || keyToken.includes('<') || keyToken.includes('>') || /\s/.test(keyToken))
        return null;

    const modifiers = CANONICAL_MODIFIER_ORDER.filter((mod) => seenModifiers.has(mod));
    const keys = [...modifiers, keyToken];
    const normalized = `${modifiers.map((mod) => MODIFIER_CANONICAL_TAGS[mod]).join('')}${keyToken}`;

    return { modifiers, keyToken, keys, normalized };
}

/**
 * Formats an accelerator string into a human-readable chord label.
 *
 * @param {string|null|undefined} accelStr Accelerator string.
 * @returns {string} Human-readable label such as `'Super + D'`, `'Space'`, or `'Disabled'`.
 */
export function formatAcceleratorHuman(accelStr) {
    const parsed = parseAccelerator(accelStr);
    if (!parsed)
        return 'Disabled';

    const parts = parsed.modifiers.map((mod) => MODIFIER_HUMAN_LABELS[mod]);
    parts.push(formatKeyTokenHuman(parsed.keyToken));
    return parts.join(' + ');
}

/**
 * Merges `DEFAULT_GLOBAL_ACCELS` with user overrides and produces a
 * `DesktopKeysController`-compatible button map omitting disabled/invalid entries.
 *
 * @param {Record<string, string|null|undefined>|null|undefined} accelMap Partial or full accelerator map.
 * @returns {Record<string, string[]>} Map from button ID to ordered key token array.
 */
export function buildDesktopButtonMap(accelMap) {
    const overrides = accelMap && typeof accelMap === 'object' ? accelMap : null;
    const buttonMap = {};

    for (const { id } of GLOBAL_CONFIGURABLE_BUTTONS) {
        const accelStr = overrides && Object.hasOwn(overrides, id) && overrides[id] !== undefined
            ? overrides[id]
            : DEFAULT_GLOBAL_ACCELS[id];
        const parsed = parseAccelerator(accelStr);
        if (parsed)
            buttonMap[id] = parsed.keys;
    }

    return buttonMap;
}
