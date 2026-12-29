/**
 * Pure-JS GTK-style accelerator parsing, formatting, and Global Keys binding
 * resolution for controller buttons.
 */

import { getButtonDescriptor } from './buttonStyles.js';

/**
 * Canonical modifier metadata in key emission and display order.
 *
 * @type {readonly Readonly<{
 *   keyName: 'Control_L'|'Alt_L'|'Shift_L'|'Super_L'|'Hyper_L'|'Meta_L',
 *   tag: string,
 *   label: string
 * }>[]}
 */
export const CANONICAL_MODIFIERS = Object.freeze([
    Object.freeze({ keyName: 'Control_L', tag: '<Control>', label: 'Ctrl' }),
    Object.freeze({ keyName: 'Alt_L', tag: '<Alt>', label: 'Alt' }),
    Object.freeze({ keyName: 'Shift_L', tag: '<Shift>', label: 'Shift' }),
    Object.freeze({ keyName: 'Super_L', tag: '<Super>', label: 'Super' }),
    Object.freeze({ keyName: 'Hyper_L', tag: '<Hyper>', label: 'Hyper' }),
    Object.freeze({ keyName: 'Meta_L', tag: '<Meta>', label: 'Meta' }),
]);

/**
 * Canonical modifier key emission order and key token names.
 *
 * @type {readonly ('Control_L'|'Alt_L'|'Shift_L'|'Super_L'|'Hyper_L'|'Meta_L')[]}
 */
const CANONICAL_MODIFIER_ORDER = Object.freeze(CANONICAL_MODIFIERS.map((mod) => mod.keyName));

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
const MODIFIER_CANONICAL_TAGS = Object.freeze(
    Object.fromEntries(CANONICAL_MODIFIERS.map((mod) => [mod.keyName, mod.tag]))
);

/** @type {Readonly<Record<string, string>>} */
const MODIFIER_HUMAN_LABELS = Object.freeze(
    Object.fromEntries(CANONICAL_MODIFIERS.map((mod) => [mod.keyName, mod.label]))
);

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

const CONFIGURABLE_BUTTON_SPECS = Object.freeze([
    { id: 'a', group: 'face', defaultAccel: 'space' },
    { id: 'b', group: 'face', defaultAccel: 'Escape' },
    { id: 'x', group: 'face', defaultAccel: 'Return' },
    { id: 'y', group: 'face', defaultAccel: 'BackSpace' },
    { id: 'l1', group: 'back', defaultAccel: '<Super>d' },
    { id: 'r1', group: 'back', defaultAccel: '' },
    { id: 'l2', group: 'back', defaultAccel: '' },
    { id: 'r2', group: 'back', defaultAccel: 'F5' },
]);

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
export const GLOBAL_CONFIGURABLE_BUTTONS = Object.freeze(
    CONFIGURABLE_BUTTON_SPECS.map(({ id, group, defaultAccel }) => {
        const descriptor = getButtonDescriptor(id, 'playstation');
        return Object.freeze({
            id,
            group,
            glyph: descriptor.glyph,
            name: descriptor.name,
            defaultAccel,
        });
    })
);

/**
 * Default GTK accelerator strings keyed by controller button ID.
 *
 * @type {Readonly<Record<'a'|'b'|'x'|'y'|'l1'|'r1'|'l2'|'r2', string>>}
 */
export const DEFAULT_GLOBAL_ACCELS = Object.freeze(
    Object.fromEntries(GLOBAL_CONFIGURABLE_BUTTONS.map((btn) => [btn.id, btn.defaultAccel]))
);

/**
 * Returns `GLOBAL_CONFIGURABLE_BUTTONS` entries with `glyph` and `name`
 * resolved for the given controller button label style.
 *
 * @param {string|null|undefined} style Button label style (`'playstation'|'xbox'`).
 * @returns {Array<{
 *   id: 'a'|'b'|'x'|'y'|'l1'|'r1'|'l2'|'r2',
 *   group: 'face'|'back',
 *   glyph: string,
 *   name: string,
 *   defaultAccel: string
 * }>} Styled button metadata entries.
 */
export function getConfigurableButtonsForStyle(style) {
    return GLOBAL_CONFIGURABLE_BUTTONS.map((item) => {
        const descriptor = getButtonDescriptor(item.id, style);
        return {
            ...item,
            glyph: descriptor ? descriptor.glyph : item.glyph,
            name: descriptor ? descriptor.name : item.name,
        };
    });
}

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
