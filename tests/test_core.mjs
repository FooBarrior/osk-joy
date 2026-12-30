import GLib from 'gi://GLib';
import GLibUnix from 'gi://GLibUnix';
import Gio from 'gi://Gio';
import GIRepository from 'gi://GIRepository';
import system from 'system';

import {
    ActivationController,
    DEFAULT_REPEAT,
    DEFAULT_THRESHOLDS,
    DEFAULT_STICK_THRESHOLD_PERCENT,
    DPAD_KEY_MAP,
    MAX_STICK_THRESHOLD_PERCENT,
    MIN_STICK_THRESHOLD_PERCENT,
    MODIFIER_BUTTON_MAP,
    computeScaledThresholds,
    normalizeStickThresholdPercent,
} from '../src/core/activation.js';
import {
    CANONICAL_MODIFIERS,
    DEFAULT_GLOBAL_ACCELS,
    GLOBAL_CONFIGURABLE_BUTTONS,
    buildDesktopButtonMap,
    formatAcceleratorHuman,
    getConfigurableButtonsForStyle,
    parseAccelerator,
} from '../src/core/accelerators.js';
import {
    BUTTON_STYLES,
    BUTTON_STYLE_IDS,
    formatButtonStyleChoiceLabel,
    getButtonDescriptor,
    getButtonStyleSpec,
    getGlobalKeysGroupDescriptions,
    normalizeButtonStyle,
} from '../src/core/buttonStyles.js';
import {
    CompositionBuffer,
    DEFAULT_MAX_COMPOSITION_VISIBLE_CHARS,
    INPUT_DELIVERY_MODES,
    INPUT_DELIVERY_MODE_META,
    formatCompositionWindow,
    normalizeInputDeliveryMode,
} from '../src/core/compositionBuffer.js';
import {
    DEFAULT_DESKTOP_BUTTONS,
    DEFAULT_DESKTOP_DPAD,
    DEFAULT_SCROLL_CONFIG,
    DesktopKeysController,
    GlobalHotkeyTracker,
} from '../src/core/desktopKeys.js';
import { EventEmitter } from '../src/core/eventEmitter.js';
import { InputCoordinator } from '../src/core/inputCoordinator.js';
import { TypedOutputBuffer } from '../src/core/typedBuffer.js';
import {
    NUM_SECTORS,
    START_OFFSET_DEG,
    angleToSector,
    clampStick,
    sectorArcAnglesRad,
} from '../src/core/geometry.js';
import {
    FACE_BUTTON_GLYPHS,
    FACE_BUTTON_IDLE_BINDINGS,
    FACE_BUTTON_LAYER_BINDINGS,
    FACE_BUTTON_ORDER,
    Keymap,
    NUMBER_SHIFT_PAIRS,
    WHEEL_SECTIONS,
} from '../src/core/keymap.js';
import { GamepadBackend, MANETTE_BUTTON_NAMES } from '../src/input/gamepadBackend.js';
import {
    DISALLOWED_INPUT_PROPS,
    JS_EVENT_AXIS,
    JS_EVENT_BUTTON,
    JS_EVENT_INIT,
    JS_EVENT_SIZE,
    JoydevBackend,
    RETRY_DELAYS_MS,
    buildJoydevMaps,
    detectKernelWordBits,
    inspectSysfsDevice,
    parseJsEventFrame,
    parseModaliasCapabilities,
    parseSysfsBitmask,
    qualifyDeviceCapabilities,
} from '../src/input/joydevBackend.js';
import { ManetteBackend } from '../backends/manetteBackend.js';
import { SteamMonitor } from '../src/input/steamMonitor.js';
import { KeystrokeReplayer } from '../src/output/keystrokeReplayer.js';

let passed = 0;
let failed = 0;

function assert(condition, message) {
    if (!condition)
        throw new Error(message || 'Assertion failed');
}

function assertEqual(actual, expected, message) {
    if (!Object.is(actual, expected)) {
        throw new Error(
            `${message ? `${message}: ` : ''}expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`
        );
    }
}

function assertNear(actual, expected, epsilon = 1e-6, message = '') {
    if (Math.abs(actual - expected) > epsilon) {
        throw new Error(
            `${message ? `${message}: ` : ''}expected ${expected} ± ${epsilon}, got ${actual}`
        );
    }
}

function assertDeepEqual(actual, expected, message = '') {
    const a = JSON.stringify(actual);
    const e = JSON.stringify(expected);
    if (a !== e) {
        throw new Error(`${message ? `${message}: ` : ''}expected ${e}, got ${a}`);
    }
}

function assertThrows(fn, expectedSubstring, message = '') {
    let threw = false;
    try {
        fn();
    } catch (err) {
        threw = true;
        if (expectedSubstring && !String(err?.message ?? err).includes(expectedSubstring)) {
            throw new Error(
                `${message ? `${message}: ` : ''}expected error containing "${expectedSubstring}", got "${err?.message ?? err}"`
            );
        }
    }
    if (!threw)
        throw new Error(`${message ? `${message}: ` : ''}expected function to throw`);
}

async function assertRejects(promiseFn, expectedSubstring, message = '') {
    let rejected = false;
    try {
        await promiseFn();
    } catch (err) {
        rejected = true;
        if (expectedSubstring && !String(err?.message ?? err).includes(expectedSubstring)) {
            throw new Error(
                `${message ? `${message}: ` : ''}expected rejection containing "${expectedSubstring}", got "${err?.message ?? err}"`
            );
        }
    }
    if (!rejected)
        throw new Error(`${message ? `${message}: ` : ''}expected promise to reject`);
}

function vectorForClockDeg(angleDeg, radius = 1) {
    const rad = (angleDeg * Math.PI) / 180;
    return [Math.cos(rad) * radius, Math.sin(rad) * radius];
}

function createFakeTimer() {
    let now = 0;
    let nextId = 1;
    const tasks = new Map();

    return {
        scheduleTimeout(ms, cb) {
            const id = nextId++;
            tasks.set(id, { at: now + ms, cb });
            return id;
        },
        cancelTimeout(id) {
            tasks.delete(id);
        },
        advance(ms) {
            const target = now + ms;
            while (true) {
                let earliestId = null;
                let earliestTask = null;
                for (const [id, task] of tasks.entries()) {
                    if (task.at <= target && (!earliestTask || task.at < earliestTask.at)) {
                        earliestId = id;
                        earliestTask = task;
                    }
                }
                if (!earliestTask)
                    break;

                tasks.delete(earliestId);
                now = earliestTask.at;
                earliestTask.cb();
            }
            now = target;
        },
        pendingCount() {
            return tasks.size;
        },
    };
}

async function runTest(name, fn) {
    try {
        await fn();
        passed++;
        print(`PASS: ${name}`);
    } catch (err) {
        failed++;
        printerr(`FAIL: ${name}\n  ${err?.stack || err}`);
    }
}

// ---------------------------------------------------------------------------
// Keymap tests
// ---------------------------------------------------------------------------

await runTest('Keymap: exposes 6 Layer 1 sections covering all 36 symbols A-Z and 0-9', () => {
    const keymap = new Keymap();
    const sections = keymap.getLayer1Sections();

    assertEqual(WHEEL_SECTIONS.length, 6, 'WHEEL_SECTIONS length');
    assertEqual(sections.length, 6, 'getLayer1Sections length');
    assertDeepEqual(
        sections.map((s) => s.id),
        ['af', 'gl', 'mr', 'sx', 'yz03', '49'],
        'section IDs'
    );
    assertDeepEqual(
        sections.map((s) => s.label),
        ['A–F', 'G–L', 'M–R', 'S–X', 'YZ 0–3', '4–9'],
        'section labels'
    );

    const expectedLower = [
        ...'abcdefghijklmnopqrstuvwxyz',
        ...'0123456789',
    ];
    const actualLower = [];
    for (let l1 = 0; l1 < 6; l1++) {
        const syms = keymap.getLayer2Symbols(l1);
        assertEqual(syms.length, 6, `section ${l1} length`);
        for (let l2 = 0; l2 < 6; l2++) {
            const entry = keymap.resolveSymbol(l1, l2);
            assertDeepEqual(entry, syms[l2], `resolveSymbol(${l1}, ${l2})`);
            assertEqual(entry.index, l2, 'entry index');
            assertEqual(entry.display, entry.emitChar, 'display matches emitChar');
            const isDigit = entry.emitChar >= '0' && entry.emitChar <= '9';
            assertEqual(entry.isDigit, isDigit, `isDigit for ${entry.emitChar}`);
            assertEqual(entry.exactUnshifted, false, 'exactUnshifted off when unshifted');
            actualLower.push(entry.emitChar);
        }
    }

    assertDeepEqual(actualLower, expectedLower, 'all 36 symbols lowercase default');
});

await runTest('Keymap: shift toggles uppercase letters and number-shift pairs with corner hints', () => {
    const keymap = new Keymap();
    assertEqual(keymap.isShiftActive(), false, 'initial shift off');

    keymap.setShift(true);
    assertEqual(keymap.isShiftActive(), true, 'shift on');

    const expectedShifted = [
        ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ',
        ')', '\\', '@', '#', '$', '%', '^', '&', '*', '(',
    ];
    const actualShifted = [];
    for (let l1 = 0; l1 < 6; l1++) {
        for (let l2 = 0; l2 < 6; l2++) {
            const entry = keymap.resolveSymbol(l1, l2);
            assertEqual(entry.display, entry.emitChar, 'shifted display matches emitChar');
            assertEqual(
                entry.exactUnshifted,
                entry.emitChar === '\\',
                `exactUnshifted for ${entry.emitChar}`
            );
            actualShifted.push(entry.emitChar);
        }
    }
    assertDeepEqual(actualShifted, expectedShifted, 'all 36 symbols shifted');

    keymap.setShift(false);
    assertEqual(keymap.isShiftActive(), false, 'shift off again');
    assertEqual(keymap.resolveSymbol(0, 0).emitChar, 'a', 'restored lowercase');
    assertEqual(keymap.resolveSymbol(4, 3).emitChar, '1', 'restored digit 1');
});

await runTest('Keymap: out-of-range inputs and Stage 2 hooks behave cleanly', () => {
    const keymap = new Keymap();

    for (const invalid of [null, undefined, -1, 6, 100, 1.5, NaN, '0']) {
        assertEqual(keymap.getLayer2Symbols(invalid), null, `getLayer2Symbols(${String(invalid)})`);
        assertEqual(keymap.resolveSymbol(invalid, 0), null, `resolveSymbol(${String(invalid)}, 0)`);
        assertEqual(keymap.resolveSymbol(0, invalid), null, `resolveSymbol(0, ${String(invalid)})`);
        if (invalid !== null) {
            assertEqual(
                keymap.getFaceButtonBindings(invalid),
                null,
                `getFaceButtonBindings(${String(invalid)})`
            );
            assertEqual(
                keymap.getButtonBinding('a', invalid),
                null,
                `getButtonBinding('a', ${String(invalid)})`
            );
        }
    }

    assertEqual(keymap.getButtonLayer(), 0, 'initial button layer');
    keymap.setButtonLayer(2);
    assertEqual(keymap.getButtonLayer(), 2, 'updated button layer');
    assertEqual(keymap.getButtonBinding('a', 0).emitChar, '.', 'Layer 0 A button binding');
    assertEqual(keymap.getButtonBinding('start', 0), null, 'unknown button returns null');
});

await runTest('Keymap: NUMBER_SHIFT_PAIRS and 0-9 cornerDisplay/shift swap cover every digit', () => {
    const expectedPairs = {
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
    };
    assertDeepEqual(NUMBER_SHIFT_PAIRS, expectedPairs, 'NUMBER_SHIFT_PAIRS map');

    const keymap = new Keymap();
    const digitCoords = [
        [4, 2, '0', ')'],
        [4, 3, '1', '\\'],
        [4, 4, '2', '@'],
        [4, 5, '3', '#'],
        [5, 0, '4', '$'],
        [5, 1, '5', '%'],
        [5, 2, '6', '^'],
        [5, 3, '7', '&'],
        [5, 4, '8', '*'],
        [5, 5, '9', '('],
    ];

    for (const [l1, l2, digit, shifted] of digitCoords) {
        keymap.setShift(false);
        const unshiftedEntry = keymap.resolveSymbol(l1, l2);
        assertDeepEqual(unshiftedEntry, {
            index: l2,
            display: digit,
            cornerDisplay: shifted,
            emitChar: digit,
            isDigit: true,
            exactUnshifted: false,
        }, `unshifted digit ${digit}`);

        keymap.setShift(true);
        const shiftedEntry = keymap.resolveSymbol(l1, l2);
        assertDeepEqual(shiftedEntry, {
            index: l2,
            display: shifted,
            cornerDisplay: digit,
            emitChar: shifted,
            isDigit: true,
            exactUnshifted: digit === '1',
        }, `shifted digit ${digit}`);
    }
});

await runTest('Keymap: non-shift modifiers hide corner hints and shifted-only face buttons', () => {
    const keymap = new Keymap();

    assertEqual(keymap.isNonShiftModifierActive(), false, 'initially false');
    keymap.setModifiers({ shift: true });
    assertEqual(keymap.isNonShiftModifierActive(), false, 'shift alone is not non-shift');

    const snapshot = keymap.getModifiers();
    snapshot.control = true;
    assertEqual(keymap.getModifiers().control, false, 'getModifiers returns shallow copy');

    for (const mod of ['control', 'alt', 'super']) {
        for (const shift of [false, true]) {
            keymap.setModifiers({ [mod]: true, shift });
            assertEqual(keymap.isNonShiftModifierActive(), true, `${mod} + shift=${shift}`);

            // Digit 1 stays '1' with cornerDisplay=null and exactUnshifted=false
            const digitOne = keymap.resolveSymbol(4, 3);
            assertDeepEqual(digitOne, {
                index: 3,
                display: '1',
                cornerDisplay: null,
                emitChar: '1',
                isDigit: true,
                exactUnshifted: false,
            }, `${mod}+shift=${shift} digit 1`);

            // Letter A respects shift and hides cornerDisplay
            const letterA = keymap.resolveSymbol(0, 0);
            assertDeepEqual(letterA, {
                index: 0,
                display: shift ? 'A' : 'a',
                cornerDisplay: null,
                emitChar: shift ? 'A' : 'a',
                isDigit: false,
                exactUnshifted: false,
            }, `${mod}+shift=${shift} letter A`);

            // Layer 0 face buttons: y ('!', shiftedOnly) and b ('?', shiftedOnly) hidden;
            // x (',') and a ('.') visible with exactUnshifted=false so Ctrl+. sends Ctrl+period
            const face = keymap.getFaceButtonBindings(0);
            assertDeepEqual(
                face.map((b) => ({ button: b.button, visible: b.visible, exactUnshifted: b.exactUnshifted })),
                [
                    { button: 'y', visible: false, exactUnshifted: false },
                    { button: 'x', visible: true, exactUnshifted: false },
                    { button: 'a', visible: true, exactUnshifted: false },
                    { button: 'b', visible: false, exactUnshifted: false },
                ],
                `${mod}+shift=${shift} Layer 0 face bindings`
            );
            assertEqual(keymap.getButtonBinding('y', 0), null, 'hidden shiftedOnly binding returns null');
            assertEqual(keymap.getButtonBinding('b', 0), null, 'hidden ? binding returns null');
            assertEqual(keymap.getButtonBinding('a', 0).emitChar, '.', 'visible . binding');

            // Layer 5 face buttons: y stays '`' even when Shift is also held, and all 4 remain visible
            const layer5Face = keymap.getFaceButtonBindings(5);
            assertDeepEqual(
                layer5Face,
                [
                    {
                        button: 'y',
                        glyph: '△',
                        label: '`',
                        emitChar: '`',
                        keyName: null,
                        shiftedOnly: false,
                        visible: true,
                        exactUnshifted: false,
                    },
                    {
                        button: 'x',
                        glyph: '□',
                        label: 'PrtSc',
                        emitChar: null,
                        keyName: 'Print',
                        shiftedOnly: false,
                        visible: true,
                        exactUnshifted: false,
                    },
                    {
                        button: 'a',
                        glyph: '✕',
                        label: 'Tab',
                        emitChar: null,
                        keyName: 'Tab',
                        shiftedOnly: false,
                        visible: true,
                        exactUnshifted: false,
                    },
                    {
                        button: 'b',
                        glyph: '○',
                        label: 'Del',
                        emitChar: null,
                        keyName: 'Delete',
                        shiftedOnly: false,
                        visible: true,
                        exactUnshifted: false,
                    },
                ],
                `${mod}+shift=${shift} Layer 5 face bindings`
            );
        }
    }
});

await runTest('Keymap: idle and all 6x4 layer face-button bindings match Stage 2 table', () => {
    assertDeepEqual(FACE_BUTTON_ORDER, ['y', 'x', 'a', 'b'], 'FACE_BUTTON_ORDER');
    assertDeepEqual(
        FACE_BUTTON_GLYPHS,
        { y: '△', x: '□', a: '✕', b: '○' },
        'FACE_BUTTON_GLYPHS'
    );
    assertDeepEqual(FACE_BUTTON_IDLE_BINDINGS, {
        y: { button: 'y', glyph: '△', label: 'BkSp', keyName: 'BackSpace', emitChar: null, shiftedOnly: false },
        x: { button: 'x', glyph: '□', label: 'Enter', keyName: 'Return', emitChar: null, shiftedOnly: false },
        a: { button: 'a', glyph: '✕', label: 'Space', keyName: 'space', emitChar: null, shiftedOnly: false },
        b: { button: 'b', glyph: '○', label: 'Esc', keyName: 'Escape', emitChar: null, shiftedOnly: false },
    }, 'FACE_BUTTON_IDLE_BINDINGS');

    const keymap = new Keymap();

    // Idle bindings
    const idle = keymap.getFaceButtonBindings(null);
    assertEqual(idle.length, 4);
    assertDeepEqual(
        idle.map((b) => [b.button, b.glyph, b.label, b.keyName, b.emitChar, b.visible, b.exactUnshifted]),
        [
            ['y', '△', 'BkSp', 'BackSpace', null, true, false],
            ['x', '□', 'Enter', 'Return', null, true, false],
            ['a', '✕', 'Space', 'space', null, true, false],
            ['b', '○', 'Esc', 'Escape', null, true, false],
        ],
        'idle face bindings'
    );
    assertEqual(keymap.getButtonBinding('y', null).keyName, 'BackSpace');
    assertEqual(keymap.getButtonBinding('x', null).keyName, 'Return');
    assertEqual(keymap.getButtonBinding('a', null).keyName, 'space');
    assertEqual(keymap.getButtonBinding('b', null).keyName, 'Escape');

    const expectedLayers = [
        [
            { button: 'y', glyph: '△', label: '!', emitChar: '!', keyName: null, shiftedOnly: true },
            { button: 'x', glyph: '□', label: ',', emitChar: ',', keyName: null, shiftedOnly: false },
            { button: 'a', glyph: '✕', label: '.', emitChar: '.', keyName: null, shiftedOnly: false },
            { button: 'b', glyph: '○', label: '?', emitChar: '?', keyName: null, shiftedOnly: true },
        ],
        [
            { button: 'y', glyph: '△', label: '-', emitChar: '-', keyName: null, shiftedOnly: false },
            { button: 'x', glyph: '□', label: '_', emitChar: '_', keyName: null, shiftedOnly: true },
            { button: 'a', glyph: '✕', label: '=', emitChar: '=', keyName: null, shiftedOnly: false },
            { button: 'b', glyph: '○', label: '+', emitChar: '+', keyName: null, shiftedOnly: true },
        ],
        [
            { button: 'y', glyph: '△', label: '/', emitChar: '/', keyName: null, shiftedOnly: false },
            { button: 'x', glyph: '□', label: '|', emitChar: '|', keyName: null, shiftedOnly: true },
            { button: 'a', glyph: '✕', label: ';', emitChar: ';', keyName: null, shiftedOnly: false },
            { button: 'b', glyph: '○', label: ':', emitChar: ':', keyName: null, shiftedOnly: true },
        ],
        [
            { button: 'y', glyph: '△', label: '[', emitChar: '[', keyName: null, shiftedOnly: false },
            { button: 'x', glyph: '□', label: ']', emitChar: ']', keyName: null, shiftedOnly: false },
            { button: 'a', glyph: '✕', label: '{', emitChar: '{', keyName: null, shiftedOnly: true },
            { button: 'b', glyph: '○', label: '}', emitChar: '}', keyName: null, shiftedOnly: true },
        ],
        [
            { button: 'y', glyph: '△', label: "'", emitChar: "'", keyName: null, shiftedOnly: false },
            { button: 'x', glyph: '□', label: '"', emitChar: '"', keyName: null, shiftedOnly: true },
            { button: 'a', glyph: '✕', label: '<', emitChar: '<', keyName: null, shiftedOnly: true },
            { button: 'b', glyph: '○', label: '>', emitChar: '>', keyName: null, shiftedOnly: true },
        ],
        [
            {
                button: 'y',
                glyph: '△',
                label: '`',
                emitChar: '`',
                shiftEmitChar: '~',
                keyName: null,
                shiftedOnly: false,
            },
            { button: 'x', glyph: '□', label: 'PrtSc', emitChar: null, keyName: 'Print', shiftedOnly: false },
            { button: 'a', glyph: '✕', label: 'Tab', emitChar: null, keyName: 'Tab', shiftedOnly: false },
            { button: 'b', glyph: '○', label: 'Del', emitChar: null, keyName: 'Delete', shiftedOnly: false },
        ],
    ];

    assertEqual(FACE_BUTTON_LAYER_BINDINGS.length, 6, '6 layer tables');

    for (const shift of [false, true]) {
        keymap.setModifiers({ shift });
        for (let layer = 0; layer < 6; layer++) {
            const bindings = keymap.getFaceButtonBindings(layer);
            const expected = expectedLayers[layer].map(({ shiftEmitChar, ...item }) => {
                const useShiftVariant = Boolean(shiftEmitChar) && shift;
                return {
                    ...item,
                    label: useShiftVariant ? shiftEmitChar : item.label,
                    emitChar: useShiftVariant ? shiftEmitChar : item.emitChar,
                    visible: true,
                    exactUnshifted:
                        !useShiftVariant && !item.shiftedOnly && item.emitChar !== null,
                };
            });
            assertDeepEqual(bindings, expected, `layer ${layer} shift=${shift}`);

            for (const entry of expected) {
                assertDeepEqual(
                    keymap.getButtonBinding(entry.button, layer),
                    entry,
                    `getButtonBinding(${entry.button}, ${layer})`
                );
            }
        }
    }
});

// ---------------------------------------------------------------------------
// Geometry tests
// ---------------------------------------------------------------------------

await runTest('geometry: clampStick normalizes unit circle and handles origin/diagonal', () => {
    assertEqual(NUM_SECTORS, 6);
    assertEqual(START_OFFSET_DEG, -90);

    const origin = clampStick(0, 0);
    assertDeepEqual(origin, { x: 0, y: 0, r: 0, angleDeg: 0 }, 'origin');

    const inside = clampStick(0.3, -0.4);
    assertNear(inside.x, 0.3, 1e-9, 'inside x');
    assertNear(inside.y, -0.4, 1e-9, 'inside y');
    assertNear(inside.r, 0.5, 1e-9, 'inside r');
    assertNear(inside.angleDeg, -53.130102354, 1e-6, 'inside angle');

    const outside = clampStick(3, 4);
    assertNear(outside.x, 0.6, 1e-9, 'clamped x');
    assertNear(outside.y, 0.8, 1e-9, 'clamped y');
    assertEqual(outside.r, 1, 'clamped r');

    const up = clampStick(0, -2);
    assertNear(up.x, 0, 1e-9, 'up x');
    assertNear(up.y, -1, 1e-9, 'up y');
    assertEqual(up.r, 1, 'up r');
    assertNear(up.angleDeg, -90, 1e-9, 'up angle');
});

await runTest('geometry: angleToSector maps 12, 2, 4, 6, 8, 10 o-clock and boundaries', () => {
    const clockCenters = [
        { deg: -90, expected: 0, label: '12 o-clock' },
        { deg: -30, expected: 1, label: '2 o-clock' },
        { deg: 30, expected: 2, label: '4 o-clock' },
        { deg: 90, expected: 3, label: '6 o-clock' },
        { deg: 150, expected: 4, label: '8 o-clock' },
        { deg: -150, expected: 5, label: '10 o-clock (-150)' },
        { deg: 210, expected: 5, label: '10 o-clock (+210)' },
    ];

    for (const { deg, expected, label } of clockCenters) {
        assertEqual(angleToSector(deg), expected, label);
        const [x, y] = vectorForClockDeg(deg, 0.8);
        const stick = clampStick(x, y);
        assertEqual(angleToSector(stick.angleDeg), expected, `${label} via clampStick`);
    }

    const boundaries = [
        { deg: -120, expected: 0 },
        { deg: -120.01, expected: 5 },
        { deg: -60.01, expected: 0 },
        { deg: -60, expected: 1 },
        { deg: -0.01, expected: 1 },
        { deg: 0, expected: 2 },
        { deg: 59.99, expected: 2 },
        { deg: 60, expected: 3 },
        { deg: 119.99, expected: 3 },
        { deg: 120, expected: 4 },
        { deg: 179.99, expected: 4 },
        { deg: 180, expected: 5 },
        { deg: -180, expected: 5 },
        { deg: 239.99, expected: 5 },
        { deg: 240, expected: 0 },
    ];

    for (const { deg, expected } of boundaries)
        assertEqual(angleToSector(deg), expected, `boundary ${deg} deg`);
});

await runTest('geometry: sectorArcAnglesRad produces contiguous 60-degree Cairo arcs', () => {
    const sectorSpan = Math.PI / 3;
    for (let i = 0; i < NUM_SECTORS; i++) {
        const arc = sectorArcAnglesRad(i);
        assertNear(arc.endRad - arc.startRad, sectorSpan, 1e-9, `sector ${i} span`);
        assertNear(arc.centerRad, (arc.startRad + arc.endRad) / 2, 1e-9, `sector ${i} center`);
        if (i === 0)
            assertNear(arc.centerRad, -Math.PI / 2, 1e-9, 'sector 0 centered at 12 o-clock');
        if (i > 0) {
            const prev = sectorArcAnglesRad(i - 1);
            assertNear(arc.startRad, prev.endRad, 1e-9, `sector ${i} contiguous with ${i - 1}`);
        }
    }
});

// ---------------------------------------------------------------------------
// ActivationController tests
// ---------------------------------------------------------------------------

await runTest('ActivationController: left hold + right flick-and-release emits all 36 symbols', () => {
    const controller = new ActivationController();
    const keymap = new Keymap();
    const activations = [];
    controller.on('activate', (evt) => activations.push(evt));

    const sectorAngles = [-90, -30, 30, 90, 150, -150];
    const emittedChars = [];

    for (let l1 = 0; l1 < 6; l1++) {
        const [lx, ly] = vectorForClockDeg(sectorAngles[l1], 0.8);
        controller.updateStick('left', lx, ly);

        for (let l2 = 0; l2 < 6; l2++) {
            const [rx, ry] = vectorForClockDeg(sectorAngles[l2], 0.8);
            controller.updateStick('right', rx, ry);
            assertEqual(controller.getState().armedLayer2, l2, 'armedLayer2 while flicked');
            assertEqual(controller.getState().layer2Preview, l2, 'layer2Preview while flicked');

            controller.updateStick('right', 0, 0);
            const last = activations[activations.length - 1];
            assertDeepEqual(last, { layer1: l1, layer2: l2 }, `activate (${l1}, ${l2})`);
            emittedChars.push(keymap.resolveSymbol(last.layer1, last.layer2).emitChar);
        }
    }

    assertDeepEqual(
        emittedChars,
        [...'abcdefghijklmnopqrstuvwxyz', ...'0123456789'],
        'all 36 emitted chars'
    );
});

await runTest('ActivationController: right stick without active left stick updates reticle but never emits', () => {
    const controller = new ActivationController();
    const activations = [];
    const states = [];
    controller.on('activate', (e) => activations.push(e));
    controller.on('state-changed', (s) => states.push(s));

    controller.updateStick('right', 0.8, 0);
    let state = controller.getState();
    assertEqual(state.layer1, null);
    assertEqual(state.armedLayer2, null);
    assertEqual(state.layer2Preview, null);
    assertNear(state.rightStick.x, 0.8, 1e-9, 'rightStick x updated');

    controller.updateStick('right', 0, 0);
    state = controller.getState();
    assertEqual(state.rightStick.r, 0, 'rightStick returned to center');
    assertEqual(activations.length, 0, 'no activation without Layer 1');
    assertEqual(states.length, 2, 'state-changed fired for reticle feedback');
});

await runTest('ActivationController: dropping left stick before releasing right stick cancels emission', () => {
    const controller = new ActivationController();
    const activations = [];
    controller.on('activate', (e) => activations.push(e));

    // Select Layer 1 sector 2 and arm Layer 2 sector 4
    const [lx, ly] = vectorForClockDeg(30, 0.7);
    const [rx, ry] = vectorForClockDeg(150, 0.85);
    controller.updateStick('left', lx, ly);
    controller.updateStick('right', rx, ry);

    assertEqual(controller.getState().layer1, 2);
    assertEqual(controller.getState().armedLayer2, 4);
    assertEqual(controller.getState().layer2Preview, 4);

    // Drop left stick below leftExit (0.28) before releasing right stick
    controller.updateStick('left', 0.1, 0.1);
    const afterDrop = controller.getState();
    assertEqual(afterDrop.layer1, null, 'layer1 cleared');
    assertEqual(afterDrop.armedLayer2, null, 'armedLayer2 cleared');
    assertEqual(afterDrop.layer2Preview, null, 'layer2Preview cleared');

    // Now release right stick to center
    controller.updateStick('right', 0, 0);
    assertEqual(activations.length, 0, 'cancelled flick must not emit');
});

await runTest('ActivationController: hysteresis prevents left flicker and right spring-back wobble typo', () => {
    const controller = new ActivationController();
    const activations = [];
    controller.on('activate', (e) => activations.push(e));

    // Left stick enters sector 0 at r = 0.60 >= 0.45
    const [lxEnter, lyEnter] = vectorForClockDeg(-90, 0.60);
    controller.updateStick('left', lxEnter, lyEnter);
    assertEqual(controller.getState().layer1, 0);

    // Left stick relaxes to r = 0.35 (between leftExit=0.28 and leftEnter=0.45) -> stays active
    const [lxMid, lyMid] = vectorForClockDeg(-90, 0.35);
    controller.updateStick('left', lxMid, lyMid);
    assertEqual(controller.getState().layer1, 0, 'left stick stays active inside hysteresis band');

    // Right stick flicks to sector 1 (2 o'clock) at r = 0.80 >= 0.50 -> armedLayer2 = 1
    const [rxFlick, ryFlick] = vectorForClockDeg(-30, 0.80);
    controller.updateStick('right', rxFlick, ryFlick);
    assertEqual(controller.getState().armedLayer2, 1);

    // Still above rightHold (0.38): passes through r = 0.42 in sector 1 -> stays 1
    const [rxHold, ryHold] = vectorForClockDeg(-30, 0.42);
    controller.updateStick('right', rxHold, ryHold);
    assertEqual(controller.getState().armedLayer2, 1);

    // Near center spring-back wobble: r = 0.30 (between rightRelease=0.22 and rightHold=0.38)
    // points toward opposite sector 4 (8 o'clock)! Must NOT overwrite armedLayer2 = 1.
    const [rxWobble, ryWobble] = vectorForClockDeg(150, 0.30);
    controller.updateStick('right', rxWobble, ryWobble);
    assertEqual(controller.getState().armedLayer2, 1, 'armedLayer2 preserved across wobble');
    assertEqual(controller.getState().layer2Preview, 1, 'layer2Preview preserved across wobble');

    // Settle inside rightRelease (<= 0.22) -> emits locked-in sector 1
    controller.updateStick('right', -0.1, 0.1);
    assertEqual(activations.length, 1, 'exactly one activation');
    assertDeepEqual(activations[0], { layer1: 0, layer2: 1 }, 'emits original flick sector 1');
    assertEqual(controller.getState().armedLayer2, null, 'armedLayer2 cleared after emit');
    assertEqual(controller.getState().layer2Preview, null, 'layer2Preview cleared after emit');

    // Sub-threshold right stick movement (< rightEnter=0.50) never arms
    const [rxSub, rySub] = vectorForClockDeg(90, DEFAULT_THRESHOLDS.rightEnter - 0.05);
    controller.updateStick('right', rxSub, rySub);
    assertEqual(controller.getState().armedLayer2, null, 'sub-threshold does not arm');
    controller.updateStick('right', 0, 0);
    assertEqual(activations.length, 1, 'sub-threshold release does not emit');
});

await runTest('ActivationController: reset clears state, emits state-changed, and unsubscribe works', () => {
    const controller = new ActivationController();
    const events = [];
    const unsubscribe = controller.on('state-changed', (s) => events.push(s));

    controller.updateStick('left', 0, -0.8);
    controller.updateStick('right', 0.8, 0);
    assertEqual(events.length, 2);

    controller.reset();
    assertEqual(events.length, 3);
    assertDeepEqual(controller.getState(), {
        leftStick: { x: 0, y: 0, r: 0, angleDeg: 0 },
        rightStick: { x: 0, y: 0, r: 0, angleDeg: 0 },
        layer1: null,
        layer2Preview: null,
        armedLayer2: null,
        modifiers: { shift: false, control: false, alt: false, super: false },
        nonShiftModifierActive: false,
        activeButtons: [],
        activeDpad: null,
    });

    unsubscribe();
    controller.updateStick('left', 0, -0.9);
    assertEqual(events.length, 3, 'unsubscribed listener is not called');
    assertEqual(controller.handleButton({ name: 'start', pressed: true }), false, 'unbound button');
    assertEqual(controller.handleButton({ name: 'a', pressed: true }), true, 'Stage 2 face button');
});

await runTest('ActivationController: LT/RT/LB/RB momentary modifiers and reset release held modifiers', () => {
    assertDeepEqual(
        MODIFIER_BUTTON_MAP,
        { l2: 'shift', r2: 'control', l1: 'alt', r1: 'super' },
        'MODIFIER_BUTTON_MAP'
    );

    const controller = new ActivationController();
    const modEvents = [];
    const stateEvents = [];
    controller.on('modifier-changed', (e) => modEvents.push(e));
    controller.on('state-changed', (s) => stateEvents.push(s));

    assertEqual(controller.handleButton({ name: 'l2', pressed: true }), true);
    assertEqual(controller.getState().modifiers.shift, true);
    assertEqual(controller.getState().nonShiftModifierActive, false);

    assertEqual(controller.handleButton({ name: 'r2', pressed: true }), true);
    assertEqual(controller.getState().modifiers.control, true);
    assertEqual(controller.getState().nonShiftModifierActive, true);

    assertEqual(controller.handleButton({ name: 'l1', pressed: true }), true);
    assertEqual(controller.handleButton({ name: 'r1', pressed: true }), true);
    assertDeepEqual(
        controller.getState().modifiers,
        { shift: true, control: true, alt: true, super: true },
        'all modifiers held'
    );

    assertEqual(controller.handleButton({ name: 'r2', pressed: false }), true);
    assertEqual(controller.handleButton({ name: 'l1', pressed: false }), true);
    assertDeepEqual(
        controller.getState().modifiers,
        { shift: true, control: false, alt: false, super: true },
        'shift and super remain held'
    );
    assertEqual(controller.getState().nonShiftModifierActive, true, 'super keeps nonShiftModifierActive');

    modEvents.length = 0;
    stateEvents.length = 0;
    controller.reset();

    assertDeepEqual(
        modEvents,
        [
            {
                modifier: 'shift',
                pressed: false,
                modifiers: { shift: false, control: false, alt: false, super: true },
            },
            {
                modifier: 'super',
                pressed: false,
                modifiers: { shift: false, control: false, alt: false, super: false },
            },
        ],
        'reset emits modifier-changed only for held modifiers'
    );
    assertEqual(stateEvents.length, 1, 'reset emits one state-changed');
    assertEqual(controller.getState().nonShiftModifierActive, false);
});

await runTest('ActivationController: face buttons emit button-activate with layer1 and modifiers', () => {
    const controller = new ActivationController();
    const activates = [];
    controller.on('button-activate', (e) => activates.push(e));

    // Idle press/release + duplicate press deduplication
    const stateEvents = [];
    controller.on('state-changed', (s) => stateEvents.push(s));
    assertEqual(controller.handleButton({ name: 'y', pressed: true }), true);
    assertEqual(controller.handleButton({ name: 'y', pressed: true }), true);
    assertEqual(activates.length, 1, 'duplicate pressed: true must not emit second button-activate');
    assertEqual(stateEvents.length, 1, 'duplicate pressed: true must not emit extra state-changed');
    assertDeepEqual(controller.getState().activeButtons, ['y']);
    assertEqual(controller.handleButton({ name: 'y', pressed: false }), true);
    assertEqual(controller.handleButton({ name: 'y', pressed: false }), true);
    assertEqual(stateEvents.length, 2, 'duplicate pressed: false must not emit extra state-changed');
    assertDeepEqual(controller.getState().activeButtons, []);
    assertEqual(activates.length, 1, 'release must not emit button-activate');
    assertDeepEqual(activates[0], {
        button: 'y',
        layer1: null,
        modifiers: { shift: false, control: false, alt: false, super: false },
    });

    // Pressing again after release emits normally
    assertEqual(controller.handleButton({ name: 'y', pressed: true }), true);
    assertEqual(activates.length, 2, 're-press after release emits button-activate');
    assertEqual(controller.handleButton({ name: 'y', pressed: false }), true);

    // With Layer 1 sector 3 and Shift+Ctrl held
    const [lx, ly] = vectorForClockDeg(90, 0.8);
    controller.updateStick('left', lx, ly);
    controller.handleButton({ name: 'l2', pressed: true });
    controller.handleButton({ name: 'r2', pressed: true });

    controller.handleButton({ name: 'a', pressed: true });
    controller.handleButton({ name: 'b', pressed: true });
    assertDeepEqual(controller.getState().activeButtons, ['a', 'b']);

    assertDeepEqual(activates[2], {
        button: 'a',
        layer1: 3,
        modifiers: { shift: true, control: true, alt: false, super: false },
    });
    assertDeepEqual(activates[3], {
        button: 'b',
        layer1: 3,
        modifiers: { shift: true, control: true, alt: false, super: false },
    });

    controller.reset();
    assertDeepEqual(controller.getState().activeButtons, [], 'reset clears activeButtons');
});

await runTest('ActivationController: D-pad press, deterministic auto-repeat, release, and reset', () => {
    assertDeepEqual(
        DPAD_KEY_MAP,
        { dpleft: 'Left', dpup: 'Up', dpdown: 'Down', dpright: 'Right' },
        'DPAD_KEY_MAP'
    );
    assertDeepEqual(DEFAULT_REPEAT, { delayMs: 400, intervalMs: 60 }, 'DEFAULT_REPEAT');

    const timer = createFakeTimer();
    const controller = new ActivationController({ timer });
    const dpadEvents = [];
    controller.on('dpad-activate', (e) => dpadEvents.push(e));

    // Press dpleft -> immediate activation
    assertEqual(controller.handleButton({ name: 'dpleft', pressed: true }), true);
    assertEqual(controller.getState().activeDpad, 'dpleft');
    assertEqual(dpadEvents.length, 1);
    assertDeepEqual(dpadEvents[0], { direction: 'dpleft', keyName: 'Left' });
    assertEqual(timer.pendingCount(), 1, 'initial repeat timer scheduled');

    // Duplicate press while active is ignored without resetting delay
    controller.handleButton({ name: 'dpleft', pressed: true });
    assertEqual(dpadEvents.length, 1);

    // Before 400ms delay: no repeat yet
    timer.advance(399);
    assertEqual(dpadEvents.length, 1, 'no repeat before 400ms');

    // At 400ms: first repeat
    timer.advance(1);
    assertEqual(dpadEvents.length, 2, 'first repeat at 400ms');

    // Every 60ms thereafter
    timer.advance(180);
    assertEqual(dpadEvents.length, 5, '3 additional repeats across 180ms (60ms interval)');

    // Releasing an inactive D-pad button leaves active dpleft running
    controller.handleButton({ name: 'dpright', pressed: false });
    assertEqual(controller.getState().activeDpad, 'dpleft');
    timer.advance(60);
    assertEqual(dpadEvents.length, 6);

    // Switching direction cancels prior timer and starts new initial delay
    controller.handleButton({ name: 'dpup', pressed: true });
    assertEqual(controller.getState().activeDpad, 'dpup');
    assertEqual(dpadEvents.length, 7);
    assertDeepEqual(dpadEvents[6], { direction: 'dpup', keyName: 'Up' });
    assertEqual(timer.pendingCount(), 1, 'only new direction timer pending');

    timer.advance(399);
    assertEqual(dpadEvents.length, 7, 'new direction waits full 400ms');
    timer.advance(1);
    assertEqual(dpadEvents.length, 8, 'new direction repeats at 400ms');

    // Release stops repeat
    controller.handleButton({ name: 'dpup', pressed: false });
    assertEqual(controller.getState().activeDpad, null);
    assertEqual(timer.pendingCount(), 0, 'timer cancelled on release');
    timer.advance(500);
    assertEqual(dpadEvents.length, 8, 'no events after release');

    // reset() stops active D-pad repeat
    controller.handleButton({ name: 'dpdown', pressed: true });
    assertEqual(dpadEvents.length, 9);
    assertDeepEqual(dpadEvents[8], { direction: 'dpdown', keyName: 'Down' });
    controller.reset();
    assertEqual(controller.getState().activeDpad, null);
    assertEqual(timer.pendingCount(), 0, 'timer cancelled on reset');
    timer.advance(500);
    assertEqual(dpadEvents.length, 9, 'no events after reset');

    // Controller without timer still emits initial dpad press cleanly
    const noTimerController = new ActivationController();
    const noTimerEvents = [];
    noTimerController.on('dpad-activate', (e) => noTimerEvents.push(e));
    noTimerController.handleButton({ name: 'dpright', pressed: true });
    assertDeepEqual(noTimerEvents, [{ direction: 'dpright', keyName: 'Right' }]);
    noTimerController.handleButton({ name: 'dpright', pressed: false });
    assertEqual(noTimerController.getState().activeDpad, null);
});

// ---------------------------------------------------------------------------
// GamepadBackend tests
// ---------------------------------------------------------------------------

await runTest('GamepadBackend: abstract methods throw and emitter/button map work', async () => {
    assertEqual(MANETTE_BUTTON_NAMES[0x130], 'a');
    assertEqual(MANETTE_BUTTON_NAMES[0x13e], 'r3');
    assertEqual(MANETTE_BUTTON_NAMES[0x220], 'dpup');
    assertEqual(MANETTE_BUTTON_NAMES[0x223], 'dpright');

    const backend = new GamepadBackend();
    await assertRejects(() => backend.start(), 'Not implemented', 'start()');
    assertThrows(() => backend.stop(), 'Not implemented', 'stop()');
    assertThrows(() => backend.getDevices(), 'Not implemented', 'getDevices()');
    assertThrows(() => backend.isAvailable(), 'Not implemented', 'isAvailable()');
    assertThrows(() => backend.getAvailabilityReason(), 'Not implemented', 'getAvailabilityReason()');

    const seen = [];
    const off = backend.on('stick', (p) => seen.push(p));
    backend._emit('stick', { deviceId: 'pad1', stick: 'left', x: 0.5, y: -0.25 });
    off();
    backend._emit('stick', { deviceId: 'pad1', stick: 'left', x: 0, y: 0 });
    assertDeepEqual(seen, [{ deviceId: 'pad1', stick: 'left', x: 0.5, y: -0.25 }]);
});

// ---------------------------------------------------------------------------
// ManetteBackend tests (mocked event pipeline + real gi://Manette smoke test)
// ---------------------------------------------------------------------------

function createFakeSignalEmitter() {
    let nextId = 1;
    const handlers = new Map();
    return {
        connect(signalName, cb) {
            const id = nextId++;
            handlers.set(id, { signalName, cb });
            return id;
        },
        disconnect(id) {
            handlers.delete(id);
        },
        emit(signalName, ...args) {
            for (const entry of [...handlers.values()]) {
                if (entry.signalName === signalName)
                    entry.cb(this, ...args);
            }
        },
        signalCount() {
            return handlers.size;
        },
    };
}

function createFakeDevice(guid, name, hasSticks = true) {
    return {
        ...createFakeSignalEmitter(),
        get_guid() {
            return guid;
        },
        get_name() {
            return name;
        },
        has_input(type, code) {
            return hasSticks && type === 0x03 && code === 0x00;
        },
    };
}

await runTest('ManetteBackend: missing libmanette emits availability-changed without throwing', async () => {
    const backend = new ManetteBackend({
        loadManette: async () => {
            throw new Error('Typelib Manette not found');
        },
    });
    const availability = [];
    backend.on('availability-changed', (evt) => availability.push(evt));

    await backend.start();
    assertEqual(backend.isAvailable(), false);
    assert(backend.getAvailabilityReason().includes('Typelib Manette not found'));
    assertEqual(availability.length, 1);
    assertEqual(availability[0].available, false);
});

await runTest('ManetteBackend: stop() while awaiting dynamic import aborts cleanly', async () => {
    let resolveLoad;
    let monitorCreated = false;
    const backend = new ManetteBackend({
        loadManette: () => new Promise((resolve) => {
            resolveLoad = resolve;
        }),
    });

    const startPromise = backend.start();
    backend.stop();
    resolveLoad({
        default: {
            Monitor: {
                new() {
                    monitorCreated = true;
                    return createFakeSignalEmitter();
                },
            },
        },
    });
    await startPromise;

    assertEqual(monitorCreated, false, 'monitor must not be created after stop()');
    assertDeepEqual(backend.getDevices(), []);
});

await runTest('ManetteBackend: handles devices, stick axes, button dedup, hat axes, and stop cleanup', async () => {
    const dev1 = createFakeDevice('guid-1', 'Controller One', true);
    const dev2 = createFakeDevice('guid-2', 'Controller Two', false);
    const dev3 = {
        ...createFakeSignalEmitter(),
        get_guid: () => 'guid-3',
        get_name: () => 'Legacy Pad',
    };
    const monitor = {
        ...createFakeSignalEmitter(),
        iterate() {
            const items = [dev1];
            let idx = 0;
            return {
                next() {
                    if (idx < items.length)
                        return [true, items[idx++]];
                    return [false, null];
                },
            };
        },
    };

    const backend = new ManetteBackend({
        loadManette: async () => ({
            default: {
                Monitor: { new: () => monitor },
            },
        }),
    });

    const connected = [];
    const disconnected = [];
    const sticks = [];
    const buttons = [];
    backend.on('connected', (e) => connected.push(e));
    backend.on('disconnected', (e) => disconnected.push(e));
    backend.on('stick', (e) => sticks.push(e));
    backend.on('button', (e) => buttons.push(e));

    await backend.start();
    assertEqual(backend.isAvailable(), true);
    assertEqual(backend.getAvailabilityReason(), null);
    assertEqual(connected.length, 1);
    assertDeepEqual(backend.getDevices(), [
        { id: connected[0].id, name: 'Controller One', hasSticks: true },
    ]);

    // Hot-plug second device (no sticks) and third device (no has_input method)
    monitor.emit('device-connected', dev2);
    monitor.emit('device-connected', dev3);
    assertEqual(connected.length, 3);
    assertDeepEqual(backend.getDevices(), [
        { id: connected[0].id, name: 'Controller One', hasSticks: true },
        { id: connected[1].id, name: 'Controller Two', hasSticks: false },
        { id: connected[2].id, name: 'Legacy Pad', hasSticks: false },
    ]);

    // Stick axis updates (leftx, lefty, rightx, righty)
    dev1.emit('absolute-axis-event', { get_absolute: () => [true, 0x00, 0.5] });
    dev1.emit('absolute-axis-event', { get_absolute: () => [true, 0x01, -0.25] });
    dev1.emit('absolute-axis-event', { get_absolute: () => [true, 0x03, -0.75] });
    dev1.emit('absolute-axis-event', { get_absolute: () => [true, 0x04, 0.4] });

    assertDeepEqual(sticks, [
        { deviceId: connected[0].id, stick: 'left', x: 0.5, y: 0 },
        { deviceId: connected[0].id, stick: 'left', x: 0.5, y: -0.25 },
        { deviceId: connected[0].id, stick: 'right', x: -0.75, y: 0 },
        { deviceId: connected[0].id, stick: 'right', x: -0.75, y: 0.4 },
    ]);

    // Button press/release deduplication
    dev1.emit('button-press-event', { get_button: () => [true, 0x138] }); // l2
    dev1.emit('button-press-event', { get_button: () => [true, 0x138] }); // duplicate press
    dev1.emit('button-release-event', { get_button: () => [true, 0x138] });
    dev1.emit('button-release-event', { get_button: () => [true, 0x138] }); // duplicate release

    // Hat axis -> synthetic dpad events
    dev1.emit('hat-axis-event', { get_hat: () => [true, 0x10, -1] }); // dpleft press
    dev1.emit('hat-axis-event', { get_hat: () => [true, 0x10, 1] }); // dpleft release, dpright press
    dev1.emit('hat-axis-event', { get_hat: () => [true, 0x10, 0] }); // dpright release

    assertDeepEqual(buttons, [
        { deviceId: connected[0].id, code: 0x138, name: 'l2', pressed: true },
        { deviceId: connected[0].id, code: 0x138, name: 'l2', pressed: false },
        { deviceId: connected[0].id, code: 0x222, name: 'dpleft', pressed: true },
        { deviceId: connected[0].id, code: 0x222, name: 'dpleft', pressed: false },
        { deviceId: connected[0].id, code: 0x223, name: 'dpright', pressed: true },
        { deviceId: connected[0].id, code: 0x223, name: 'dpright', pressed: false },
    ]);

    // Device disconnect removes signals
    dev2.emit('disconnected');
    assertEqual(disconnected.length, 1);
    assertEqual(disconnected[0].id, connected[1].id);
    assertEqual(dev2.signalCount(), 0, 'disconnected device signals removed');

    // stop() disconnects monitor and remaining device signals synchronously
    backend.stop();
    assertEqual(monitor.signalCount(), 0, 'monitor signals disconnected');
    assertEqual(dev1.signalCount(), 0, 'remaining device signals disconnected');
    assertEqual(dev3.signalCount(), 0, 'dev3 signals disconnected');
    assertDeepEqual(backend.getDevices(), [], 'device list cleared');
});

await runTest('ManetteBackend: real gi://Manette?version=0.2 start/stop smoke test', async () => {
    const backend = new ManetteBackend();
    await backend.start();
    assertEqual(backend.isAvailable(), true, 'real Manette typelib available');
    assert(Array.isArray(backend.getDevices()), 'getDevices returns array');
    backend.stop();
    assertDeepEqual(backend.getDevices(), [], 'devices cleared after stop()');
});

// ---------------------------------------------------------------------------
// JoydevBackend tests (sysfs, modalias, js_event frames, pipe & hotplug)
// ---------------------------------------------------------------------------

function encodeJsEvent(time, value, type, number) {
    const buf = new Uint8Array(JS_EVENT_SIZE);
    const view = new DataView(buf.buffer);
    view.setUint32(0, time, true);
    view.setInt16(4, value, true);
    view.setUint8(6, type);
    view.setUint8(7, number);
    return buf;
}

function concatUint8Arrays(...arrays) {
    const total = arrays.reduce((sum, arr) => sum + arr.length, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const arr of arrays) {
        merged.set(arr, offset);
        offset += arr.length;
    }
    return merged;
}

function removeTree(path) {
    if (!GLib.file_test(path, GLib.FileTest.EXISTS))
        return;

    if (!GLib.file_test(path, GLib.FileTest.IS_DIR)) {
        GLib.unlink(path);
        return;
    }

    const dir = GLib.Dir.open(path, 0);
    try {
        let name = dir.read_name();
        while (name !== null) {
            removeTree(GLib.build_filenamev([path, name]));
            name = dir.read_name();
        }
    } finally {
        dir.close();
    }
    GLib.rmdir(path);
}

function createFakeJoydevTree(devices) {
    const root = GLib.dir_make_tmp('osk-joy-joydev-XXXXXX');
    const devDir = GLib.build_filenamev([root, 'dev']);
    const sysClassDir = GLib.build_filenamev([root, 'sys']);
    GLib.mkdir_with_parents(devDir, 0o755);
    GLib.mkdir_with_parents(sysClassDir, 0o755);

    for (const dev of devices) {
        if (dev.createDevNode !== false)
            GLib.file_set_contents(GLib.build_filenamev([devDir, dev.jsName]), '');

        if (dev.createSysfs === false)
            continue;

        const deviceDir = GLib.build_filenamev([sysClassDir, dev.jsName, 'device']);
        const capsDir = GLib.build_filenamev([deviceDir, 'capabilities']);
        GLib.mkdir_with_parents(capsDir, 0o755);

        if (dev.name !== undefined)
            GLib.file_set_contents(GLib.build_filenamev([deviceDir, 'name']), `${dev.name}\n`);
        if (dev.properties !== undefined)
            GLib.file_set_contents(GLib.build_filenamev([deviceDir, 'properties']), `${dev.properties}\n`);
        if (dev.modalias !== undefined)
            GLib.file_set_contents(GLib.build_filenamev([deviceDir, 'modalias']), `${dev.modalias}\n`);
        if (dev.ev !== undefined)
            GLib.file_set_contents(GLib.build_filenamev([capsDir, 'ev']), `${dev.ev}\n`);
        if (dev.key !== undefined)
            GLib.file_set_contents(GLib.build_filenamev([capsDir, 'key']), `${dev.key}\n`);
        if (dev.abs !== undefined)
            GLib.file_set_contents(GLib.build_filenamev([capsDir, 'abs']), `${dev.abs}\n`);
    }

    return { root, devDir, sysClassDir };
}

function makePermissionDeniedError() {
    return GLib.Error.new_literal(
        Gio.io_error_quark(),
        Gio.IOErrorEnum.PERMISSION_DENIED,
        'Permission denied'
    );
}

function createFakeFdStream(fd, chunks = []) {
    const queue = [...chunks];
    let closed = false;
    return {
        get_fd: () => fd,
        isClosed: () => closed,
        pushChunk(chunk) {
            queue.push(chunk);
        },
        read_bytes(_size, _cancellable) {
            if (queue.length === 0) {
                throw GLib.Error.new_literal(
                    Gio.io_error_quark(),
                    Gio.IOErrorEnum.WOULD_BLOCK,
                    'Resource temporarily unavailable'
                );
            }
            const next = queue.shift();
            if (next instanceof Error || next instanceof GLib.Error)
                throw next;
            if (next === null)
                return new GLib.Bytes(new Uint8Array(0));
            return new GLib.Bytes(next);
        },
        close(_cancellable) {
            closed = true;
            return true;
        },
    };
}

function createFakeFileMonitor() {
    let cancelled = false;
    return {
        ...createFakeSignalEmitter(),
        cancel() {
            cancelled = true;
            return true;
        },
        isCancelled: () => cancelled,
    };
}

function createFakeSourceRegistry() {
    let nextWatchId = 1;
    const watches = new Map();
    return {
        addFdWatch(fd, condition, cb) {
            const id = nextWatchId++;
            watches.set(id, { fd, condition, cb });
            return id;
        },
        removeSource(id) {
            return watches.delete(id);
        },
        trigger(id, condition) {
            const entry = watches.get(id);
            if (!entry)
                return null;
            const keep = entry.cb(entry.fd, condition);
            if (!keep)
                watches.delete(id);
            return keep;
        },
        hasWatch: (id) => watches.has(id),
        activeIds: () => [...watches.keys()],
        count: () => watches.size,
    };
}

await runTest('JoydevBackend: detectKernelWordBits and parseSysfsBitmask', () => {
    assertEqual(detectKernelWordBits(['1'], 32, 'x86_64'), 32, 'explicit 32 override wins');
    assertEqual(detectKernelWordBits(['1'], 64, 'i686'), 64, 'explicit 64 override wins');
    assertEqual(detectKernelWordBits(['7fdb000000000000', '0'], null, 'i686'), 64, 'hex word > 8 chars implies 64-bit');
    assertEqual(detectKernelWordBits(['2420', '10000'], null, 'x86_64'), 64, 'x86_64 implies 64-bit');
    assertEqual(detectKernelWordBits(['2420', '10000'], null, 'aarch64'), 64, 'aarch64 implies 64-bit');
    assertEqual(detectKernelWordBits(['2420', '10000'], null, 'i686'), 32, 'i686 implies 32-bit');
    assertEqual(detectKernelWordBits(['2420', '10000'], null, 'armv7'), 32, 'armv7 implies 32-bit');
    assertEqual(detectKernelWordBits(['2420', '10000'], null, 'arm'), 32, 'arm implies 32-bit');

    // Non-zero-padded multi-word touchpad mask: "2420 10000 0 0 0 0"
    const bits64 = parseSysfsBitmask('2420 10000 0 0 0 0', 64);
    assertDeepEqual(
        [...bits64].sort((a, b) => a - b),
        [0x110, 0x145, 0x14a, 0x14d],
        '64-bit parseSysfsBitmask decodes unpadded multi-word mask'
    );

    const bits32 = parseSysfsBitmask('2420 10000 0 0 0 0', 32);
    assertDeepEqual(
        [...bits32].sort((a, b) => a - b),
        [0x90, 0xa5, 0xaa, 0xad],
        '32-bit parseSysfsBitmask uses 32-bit word stride'
    );

    // DualSense gamepad key bitmask: "7fdb000000000000 0 0 0 0" (auto-detected 64-bit)
    const dsKeys = parseSysfsBitmask('7fdb000000000000 0 0 0 0');
    assertDeepEqual(
        [...dsKeys].sort((a, b) => a - b),
        [0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e],
        'DualSense 64-bit key mask decoded cleanly'
    );

    assertEqual(parseSysfsBitmask('').size, 0);
    assertEqual(parseSysfsBitmask(null).size, 0);
    assertEqual(parseSysfsBitmask('0 0 0').size, 0);
});

await runTest('JoydevBackend: parseModaliasCapabilities, qualifyDeviceCapabilities, inspectSysfsDevice, and buildJoydevMaps', () => {
    assertEqual(DISALLOWED_INPUT_PROPS, 0x47);
    assertDeepEqual(RETRY_DELAYS_MS, [100, 300, 1000]);

    // Modalias with empty 'r' before 'a' and hex codes containing a/e/f
    const dsModalias = parseModaliasCapabilities(
        'input:b0003v054Cp0CE6e8111-e0,1,3,k130,131,133,134,136,137,138,139,13A,13B,13C,13D,13E,ra0,1,2,3,4,5,10,11,mlsfw'
    );
    assert(dsModalias !== null, 'valid DualSense modalias parsed');
    assertDeepEqual([...dsModalias.ev].sort((a, b) => a - b), [0, 1, 3]);
    assertDeepEqual(
        [...dsModalias.key].sort((a, b) => a - b),
        [0x130, 0x131, 0x133, 0x134, 0x136, 0x137, 0x138, 0x139, 0x13a, 0x13b, 0x13c, 0x13d, 0x13e]
    );
    assertDeepEqual([...dsModalias.abs].sort((a, b) => a - b), [0, 1, 2, 3, 4, 5, 0x10, 0x11]);

    // Modalias without 'r' tag
    const xboxModalias = parseModaliasCapabilities(
        'input:b0003v045Ep028Ee0110-e0,1,3,k130,131,133,134,a0,1,3,4,mlsfw'
    );
    assert(xboxModalias !== null, 'modalias without rel tag parsed');
    assertDeepEqual([...xboxModalias.key].sort((a, b) => a - b), [0x130, 0x131, 0x133, 0x134]);
    assertDeepEqual([...xboxModalias.abs].sort((a, b) => a - b), [0, 1, 3, 4]);

    for (const bad of [null, '', 'usb:v1234', 'input:b0003', 'input:b0003-', 'input:b0003-k130'])
        assertEqual(parseModaliasCapabilities(bad), null, `invalid modalias: ${String(bad)}`);

    // qualifyDeviceCapabilities unit cases
    assertDeepEqual(
        qualifyDeviceCapabilities({
            properties: 0,
            ev: new Set([1, 3]),
            key: new Set([0x130, 0x131]),
            abs: new Set([0, 1]),
        }),
        { qualified: true, hasSticks: true, reason: null },
        'accepts gamepad with sticks'
    );
    assertDeepEqual(
        qualifyDeviceCapabilities({
            properties: 0,
            ev: new Set([1]),
            key: new Set([0x130]),
            abs: new Set(),
        }),
        { qualified: true, hasSticks: false, reason: null },
        'accepts stickless gamepad'
    );
    assertEqual(
        qualifyDeviceCapabilities({
            properties: 0x40,
            ev: new Set([1, 3]),
            key: new Set([0x130]),
            abs: new Set([0, 1]),
        }).qualified,
        false,
        'rejects Motion Sensors (prop=0x40)'
    );
    assertEqual(
        qualifyDeviceCapabilities({
            properties: 0x05,
            ev: new Set([1, 3]),
            key: new Set([0x130]),
            abs: new Set([0, 1]),
        }).qualified,
        false,
        'rejects Touchpad (prop=0x05)'
    );
    assertEqual(
        qualifyDeviceCapabilities({
            properties: 0,
            ev: new Set([1, 3]),
            key: new Set([0x130, 0x14a]),
            abs: new Set([0, 1]),
        }).qualified,
        false,
        'rejects BTN_TOUCH (0x14a)'
    );
    assertEqual(
        qualifyDeviceCapabilities({
            properties: 0,
            ev: new Set([1, 3]),
            key: new Set([0x110, 30, 31]),
            abs: new Set([0, 1]),
        }).qualified,
        false,
        'rejects Steam extest fake device (BTN_LEFT + kbd + ABS_X/Y without gamepad buttons)'
    );

    // buildJoydevMaps: btnmap 0x120..0x2ff BEFORE 0x100..0x11f
    const orderedMaps = buildJoydevMaps(
        new Set([0x100, 0x110, 0x120, 0x130, 0x131, 0x220]),
        new Set([0, 1, 3, 4, 16, 17])
    );
    assertDeepEqual(orderedMaps.btnmap, [0x120, 0x130, 0x131, 0x220, 0x100, 0x110], 'btnmap kernel order');
    assertDeepEqual(orderedMaps.axmap, [0, 1, 3, 4, 16, 17], 'axmap kernel order');

    // DualSense digital triggers vs Xbox analog triggers vs DirectInput fallback
    const dsMaps = buildJoydevMaps(
        new Set([0x130, 0x138, 0x139]),
        new Set([0, 1, 2, 3, 4, 5])
    );
    assertEqual(dsMaps.triggerAxes.size, 0, 'DualSense digital BTN_TL2/TR2 disables ABS_Z/RZ triggers');

    const xboxMaps = buildJoydevMaps(
        new Set([0x130, 0x131]),
        new Set([0, 1, 2, 3, 4, 5, 9, 10])
    );
    assertDeepEqual(
        [...xboxMaps.triggerAxes.entries()],
        [[2, 0x138], [10, 0x138], [5, 0x139], [9, 0x139]],
        'Xbox analog ABS_Z/RZ + ABS_BRAKE/GAS triggers'
    );

    const directInputMaps = buildJoydevMaps(
        new Set([0x130, 0x131]),
        new Set([0, 1, 2, 5, 9, 10])
    );
    assertEqual(directInputMaps.stickAxes.get(2).key, 'rightx', 'DirectInput ABS_Z -> rightx fallback');
    assertEqual(directInputMaps.stickAxes.get(5).key, 'righty', 'DirectInput ABS_RZ -> righty fallback');
    assertDeepEqual(
        [...directInputMaps.triggerAxes.entries()],
        [[10, 0x138], [9, 0x139]],
        'DirectInput excludes ABS_Z/RZ from triggerAxes'
    );

    // inspectSysfsDevice against real temp sysfs trees
    const tree = createFakeJoydevTree([
        {
            jsName: 'js0',
            name: 'DualSense Wireless Controller',
            properties: '0',
            ev: 'b',
            key: '7fdb000000000000 0 0 0 0',
            abs: '3003f',
        },
        {
            jsName: 'js1',
            name: 'DualSense Wireless Controller Motion Sensors',
            properties: '40',
            ev: 'b',
            key: '7fdb000000000000 0 0 0 0',
            abs: '3f',
        },
        {
            jsName: 'js2',
            name: 'DualSense Wireless Controller Touchpad',
            properties: '5',
            ev: 'b',
            key: '2420 10000 0 0 0 0',
            abs: '3',
        },
        {
            jsName: 'js3',
            name: 'Touchpad without prop flag',
            properties: '0',
            ev: 'b',
            key: '2420 10000 0 0 0 0',
            abs: '3',
        },
        {
            jsName: 'js4',
            name: 'extest fake device',
            properties: '0',
            ev: 'b',
            key: '10000 0 0 0 40000000',
            abs: '3',
        },
    ]);

    try {
        const dsInfo = inspectSysfsDevice(
            GLib.build_filenamev([tree.sysClassDir, 'js0', 'device']),
            { kernelWordBits: 64 }
        );
        assert(dsInfo !== null, 'DualSense gamepad accepted by inspectSysfsDevice');
        assertEqual(dsInfo.name, 'DualSense Wireless Controller');
        assertEqual(dsInfo.hasSticks, true);
        assertDeepEqual(dsInfo.axmap, [0, 1, 2, 3, 4, 5, 16, 17]);
        assertEqual(dsInfo.triggerAxes.size, 0);

        assertEqual(
            inspectSysfsDevice(GLib.build_filenamev([tree.sysClassDir, 'js1', 'device']), { kernelWordBits: 64 }),
            null,
            'Motion Sensors (prop=0x40) rejected'
        );
        assertEqual(
            inspectSysfsDevice(GLib.build_filenamev([tree.sysClassDir, 'js2', 'device']), { kernelWordBits: 64 }),
            null,
            'Touchpad (prop=0x05) rejected'
        );
        assertEqual(
            inspectSysfsDevice(GLib.build_filenamev([tree.sysClassDir, 'js3', 'device']), { kernelWordBits: 64 }),
            null,
            'Touchpad (BTN_TOUCH) rejected'
        );
        assertEqual(
            inspectSysfsDevice(GLib.build_filenamev([tree.sysClassDir, 'js4', 'device']), { kernelWordBits: 64 }),
            null,
            'Steam extest fake device rejected'
        );
        assertEqual(
            inspectSysfsDevice(GLib.build_filenamev([tree.sysClassDir, 'missing', 'device'])),
            null,
            'missing sysfs device dir returns null'
        );
    } finally {
        removeTree(tree.root);
    }
});

await runTest('JoydevBackend: parseJsEventFrame, split frames, INIT sync, triggers, fallback stick, and hat flips', async () => {
    // Direct 8-byte LE frame decoding
    const rawSample = encodeJsEvent(0x12345678, -32767, JS_EVENT_INIT | JS_EVENT_AXIS, 3);
    assertDeepEqual(parseJsEventFrame(new DataView(rawSample.buffer)), {
        time: 0x12345678,
        value: -32767,
        type: JS_EVENT_AXIS,
        number: 3,
        isInit: true,
    });

    const tree = createFakeJoydevTree([
        {
            jsName: 'js0',
            name: 'DualSense Pad',
            properties: '0',
            ev: 'b',
            key: '7fdb000000000000 0 0 0 0',
            abs: '3003f', // axmap: [0:X, 1:Y, 2:Z, 3:RX, 4:RY, 5:RZ, 6:HAT0X, 7:HAT0Y]
        },
        {
            jsName: 'js1',
            name: 'Xbox Pad',
            properties: '0',
            modalias: 'input:b0003v045Ep028Ee0110-e0,1,3,k130,131,133,134,a0,1,2,3,4,5,9,A,mlsfw',
            // axmap: [0:X, 1:Y, 2:Z, 3:RX, 4:RY, 5:RZ, 6:GAS(9), 7:BRAKE(10)]
        },
        {
            jsName: 'js2',
            name: 'Generic DirectInput Pad',
            properties: '0',
            modalias: 'input:b0003v1234p5678e0100-e0,1,3,k130,131,133,134,a0,1,2,5,mlsfw',
            // axmap: [0:X, 1:Y, 2:Z(rightx), 3:RZ(righty)]
        },
    ]);

    const streams = new Map();
    const sources = createFakeSourceRegistry();
    const monitor = createFakeFileMonitor();
    const backend = new JoydevBackend({
        devDir: tree.devDir,
        sysClassDir: tree.sysClassDir,
        kernelWordBits: 64,
        openStream: (devPath) => {
            const fd = streams.size + 100;
            const s = createFakeFdStream(fd);
            streams.set(devPath, s);
            return s;
        },
        createMonitor: () => monitor,
        addFdWatch: (fd, cond, cb) => sources.addFdWatch(fd, cond, cb),
        removeSource: (id) => sources.removeSource(id),
    });

    const connected = [];
    const sticks = [];
    const buttons = [];
    backend.on('connected', (e) => connected.push(e));
    backend.on('stick', (e) => sticks.push(e));
    backend.on('button', (e) => buttons.push(e));

    try {
        await backend.start();
        assertEqual(connected.length, 3, 'all 3 devices connected');
        const dsId = connected[0].id;
        const xboxId = connected[1].id;
        const diId = connected[2].id;
        const [dsWatchId, xboxWatchId, diWatchId] = sources.activeIds();
        const dsStream = streams.get(GLib.build_filenamev([tree.devDir, 'js0']));
        const xboxStream = streams.get(GLib.build_filenamev([tree.devDir, 'js1']));
        const diStream = streams.get(GLib.build_filenamev([tree.devDir, 'js2']));

        // 1. DualSense: JS_EVENT_INIT silent sync + split-frame assembly + digital triggers + hat flips
        const dsInit = concatUint8Arrays(
            encodeJsEvent(10, 16383, JS_EVENT_INIT | JS_EVENT_AXIS, 0), // leftx ~ 0.5 silent
            encodeJsEvent(10, 1, JS_EVENT_INIT | JS_EVENT_BUTTON, 0), // btnmap[0]=0x130 ('a') held silently
            encodeJsEvent(10, -1, JS_EVENT_INIT | JS_EVENT_AXIS, 6) // hatX=-1 ('dpleft') held silently
        );
        dsStream.pushChunk(dsInit);
        sources.trigger(dsWatchId, GLib.IOCondition.IN);
        assertDeepEqual(sticks, [], 'JS_EVENT_INIT axis does not emit stick');
        assertDeepEqual(buttons, [], 'JS_EVENT_INIT button/hat does not emit button');

        // Active stick Y uses silent initial X; active release of 'a' fires; duplicate press ignored
        const fStickY = encodeJsEvent(20, -16383, JS_EVENT_AXIS, 1);
        const fRelA = encodeJsEvent(21, 0, JS_EVENT_BUTTON, 0);
        const fPressA = encodeJsEvent(22, 1, JS_EVENT_BUTTON, 0);
        const fDupPressA = encodeJsEvent(23, 1, JS_EVENT_BUTTON, 0);
        const combined = concatUint8Arrays(fStickY, fRelA, fPressA, fDupPressA);

        // Split into 5 bytes + 11 bytes + remaining 16 bytes
        dsStream.pushChunk(combined.slice(0, 5));
        dsStream.pushChunk(combined.slice(5, 16));
        dsStream.pushChunk(combined.slice(16));
        sources.trigger(dsWatchId, GLib.IOCondition.IN);

        assertEqual(sticks.length, 1);
        assertEqual(sticks[0].deviceId, dsId);
        assertEqual(sticks[0].stick, 'left');
        assertNear(sticks[0].x, 16383 / 32767, 1e-5);
        assertNear(sticks[0].y, -16383 / 32767, 1e-5);

        assertDeepEqual(buttons, [
            { deviceId: dsId, code: 0x130, name: 'a', pressed: false },
            { deviceId: dsId, code: 0x130, name: 'a', pressed: true },
        ], 'split-frame assembly & INIT button sync + press dedup');

        // DualSense digital triggers (btnmap[6]=0x138 'l2', btnmap[7]=0x139 'r2') ignore ABS_Z/RZ (axmap[2], axmap[5])
        buttons.length = 0;
        dsStream.pushChunk(concatUint8Arrays(
            encodeJsEvent(30, 32767, JS_EVENT_AXIS, 2), // ABS_Z ignored
            encodeJsEvent(31, 32767, JS_EVENT_AXIS, 5), // ABS_RZ ignored
            encodeJsEvent(32, 1, JS_EVENT_BUTTON, 6), // 0x138 l2 press
            encodeJsEvent(33, 1, JS_EVENT_BUTTON, 6), // duplicate ignored
            encodeJsEvent(34, 0, JS_EVENT_BUTTON, 6), // l2 release
            encodeJsEvent(35, 1, JS_EVENT_BUTTON, 7), // 0x139 r2 press
            encodeJsEvent(36, 0, JS_EVENT_BUTTON, 7) // r2 release
        ));
        sources.trigger(dsWatchId, GLib.IOCondition.IN);
        assertDeepEqual(buttons, [
            { deviceId: dsId, code: 0x138, name: 'l2', pressed: true },
            { deviceId: dsId, code: 0x138, name: 'l2', pressed: false },
            { deviceId: dsId, code: 0x139, name: 'r2', pressed: true },
            { deviceId: dsId, code: 0x139, name: 'r2', pressed: false },
        ], 'DualSense digital triggers ignore ABS_Z/RZ and deduplicate');

        // Hat flip releases opposite direction first (hatX was -1 from INIT; flip directly to +1 -> release dpleft then press dpright)
        buttons.length = 0;
        dsStream.pushChunk(concatUint8Arrays(
            encodeJsEvent(40, 1, JS_EVENT_AXIS, 6), // hatX: -1 -> +1
            encodeJsEvent(41, 0, JS_EVENT_AXIS, 6), // hatX: +1 -> 0
            encodeJsEvent(42, -1, JS_EVENT_AXIS, 7), // hatY: 0 -> -1 (dpup)
            encodeJsEvent(43, 1, JS_EVENT_AXIS, 7), // hatY: -1 -> +1 (release dpup first, press dpdown)
            encodeJsEvent(44, 0, JS_EVENT_AXIS, 7) // hatY: +1 -> 0 (release dpdown)
        ));
        sources.trigger(dsWatchId, GLib.IOCondition.IN);
        assertDeepEqual(buttons, [
            { deviceId: dsId, code: 0x222, name: 'dpleft', pressed: false },
            { deviceId: dsId, code: 0x223, name: 'dpright', pressed: true },
            { deviceId: dsId, code: 0x223, name: 'dpright', pressed: false },
            { deviceId: dsId, code: 0x220, name: 'dpup', pressed: true },
            { deviceId: dsId, code: 0x220, name: 'dpup', pressed: false },
            { deviceId: dsId, code: 0x221, name: 'dpdown', pressed: true },
            { deviceId: dsId, code: 0x221, name: 'dpdown', pressed: false },
        ], 'hat flips release opposite direction before pressing new direction');

        // 2. Xbox analog ABS_Z/RZ & ABS_BRAKE/GAS trigger hysteresis
        buttons.length = 0;
        xboxStream.pushChunk(concatUint8Arrays(
            encodeJsEvent(50, -25000, JS_EVENT_AXIS, 2), // ABS_Z ~ 0.118 < 0.15 -> no press
            encodeJsEvent(51, -22000, JS_EVENT_AXIS, 2), // ABS_Z ~ 0.164 >= 0.15 -> press l2
            encodeJsEvent(52, -27000, JS_EVENT_AXIS, 2), // ABS_Z ~ 0.088 > 0.05 -> stay pressed (hysteresis)
            encodeJsEvent(53, 10000, JS_EVENT_AXIS, 7), // ABS_BRAKE ~ 0.65 -> second axis for l2 active
            encodeJsEvent(54, -32767, JS_EVENT_AXIS, 2), // ABS_Z = 0, but ABS_BRAKE still held -> stay pressed
            encodeJsEvent(55, -31000, JS_EVENT_AXIS, 7), // ABS_BRAKE ~ 0.027 <= 0.05 -> release l2
            encodeJsEvent(56, 0, JS_EVENT_AXIS, 5), // ABS_RZ = 0.50 >= 0.15 -> press r2
            encodeJsEvent(57, -30000, JS_EVENT_AXIS, 5), // ABS_RZ ~ 0.042 <= 0.05 -> release r2
            encodeJsEvent(58, 32767, JS_EVENT_AXIS, 6), // ABS_GAS = 1.0 -> press r2
            encodeJsEvent(59, -32767, JS_EVENT_AXIS, 6) // ABS_GAS = 0.0 -> release r2
        ));
        sources.trigger(xboxWatchId, GLib.IOCondition.IN);
        assertDeepEqual(buttons, [
            { deviceId: xboxId, code: 0x138, name: 'l2', pressed: true },
            { deviceId: xboxId, code: 0x138, name: 'l2', pressed: false },
            { deviceId: xboxId, code: 0x139, name: 'r2', pressed: true },
            { deviceId: xboxId, code: 0x139, name: 'r2', pressed: false },
            { deviceId: xboxId, code: 0x139, name: 'r2', pressed: true },
            { deviceId: xboxId, code: 0x139, name: 'r2', pressed: false },
        ], 'Xbox ABS_Z/RZ and ABS_BRAKE/GAS trigger hysteresis');

        // 3. DirectInput ABS_Z/RZ right-stick fallback when ABS_RX/RY absent
        sticks.length = 0;
        buttons.length = 0;
        diStream.pushChunk(concatUint8Arrays(
            encodeJsEvent(60, 32767, JS_EVENT_AXIS, 2), // ABS_Z -> rightx = 1
            encodeJsEvent(61, -32767, JS_EVENT_AXIS, 3) // ABS_RZ -> righty = -1
        ));
        sources.trigger(diWatchId, GLib.IOCondition.IN);
        assertDeepEqual(buttons, [], 'DirectInput ABS_Z/RZ does not emit trigger buttons');
        assertDeepEqual(sticks, [
            { deviceId: diId, stick: 'right', x: 1, y: 0 },
            { deviceId: diId, stick: 'right', x: 1, y: -1 },
        ], 'DirectInput ABS_Z/RZ drives right stick');
    } finally {
        backend.stop();
        removeTree(tree.root);
    }
});

await runTest('JoydevBackend: live OS pipe nonblocking reads catch WOULD_BLOCK and drain trailing bytes before EOF/HUP', async () => {
    const tree = createFakeJoydevTree([
        {
            jsName: 'js0',
            name: 'Live Pipe Pad',
            properties: '0',
            ev: 'b',
            key: '7fdb000000000000 0 0 0 0',
            abs: '3',
        },
    ]);

    const proc = Gio.Subprocess.new(
        ['cat'],
        Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE
    );
    const outPipe = proc.get_stdout_pipe();
    const inPipe = proc.get_stdin_pipe();
    const monitor = createFakeFileMonitor();
    const backend = new JoydevBackend({
        devDir: tree.devDir,
        sysClassDir: tree.sysClassDir,
        kernelWordBits: 64,
        openStream: () => {
            const stream = Gio.File.new_for_path(`/proc/self/fd/${outPipe.get_fd()}`).read(null);
            outPipe.close(null);
            return stream;
        },
        createMonitor: () => monitor,
    });

    const connected = [];
    const disconnected = [];
    const sticks = [];
    const buttons = [];
    backend.on('connected', (e) => connected.push(e));
    backend.on('disconnected', (e) => disconnected.push(e));
    backend.on('stick', (e) => sticks.push(e));
    backend.on('button', (e) => buttons.push(e));

    const loop = GLib.MainLoop.new(null, false);
    let timedOut = false;
    let safetyTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
        safetyTimerId = null;
        timedOut = true;
        loop.quit();
        return GLib.SOURCE_REMOVE;
    });
    let phase2TimerId = null;

    try {
        await backend.start();
        assertEqual(connected.length, 1);

        const fBtnDown = encodeJsEvent(20, 1, JS_EVENT_BUTTON, 0); // 'a' down
        const fBtnUp = encodeJsEvent(30, 0, JS_EVENT_BUTTON, 0); // 'a' up

        backend.on('stick', () => {
            if (phase2TimerId !== null)
                return;
            // Wait 20ms so _onFdEvent finishes Batch 1, hits WOULD_BLOCK, and returns SOURCE_CONTINUE,
            // then send trailing remainder + fBtnUp right before closing stdin (HUP/EOF).
            phase2TimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 20, () => {
                phase2TimerId = null;
                inPipe.write_bytes(
                    new GLib.Bytes(concatUint8Arrays(fBtnDown.slice(5), fBtnUp)),
                    null
                );
                inPipe.close(null);
                return GLib.SOURCE_REMOVE;
            });
        });

        backend.on('disconnected', () => loop.quit());

        // Batch 1: silent INIT X, active Y, and partial 5-byte button press frame
        inPipe.write_bytes(
            new GLib.Bytes(concatUint8Arrays(
                encodeJsEvent(10, 16383, JS_EVENT_INIT | JS_EVENT_AXIS, 0),
                encodeJsEvent(11, -16383, JS_EVENT_AXIS, 1),
                fBtnDown.slice(0, 5)
            )),
            null
        );

        loop.run();

        assertEqual(timedOut, false, 'live pipe MainLoop completed without timeout');
        assertEqual(sticks.length, 1, 'live pipe emitted active stick update');
        assertNear(sticks[0].x, 16383 / 32767, 1e-5);
        assertNear(sticks[0].y, -16383 / 32767, 1e-5);
        assertDeepEqual(buttons, [
            { deviceId: connected[0].id, code: 0x130, name: 'a', pressed: true },
            { deviceId: connected[0].id, code: 0x130, name: 'a', pressed: false },
        ], 'trailing bytes drained completely before EOF/HUP disconnect');
        assertDeepEqual(disconnected, [{ id: connected[0].id, name: 'Live Pipe Pad' }]);
        assertDeepEqual(backend.getDevices(), []);
    } finally {
        if (safetyTimerId !== null)
            GLib.source_remove(safetyTimerId);
        if (phase2TimerId !== null)
            GLib.source_remove(phase2TimerId);
        try {
            inPipe.close(null);
        } catch {
            // Already closed.
        }
        proc.wait(null);
        backend.stop();
        removeTree(tree.root);
    }
});

await runTest('JoydevBackend: Gio.FileMonitor hotplug retries, ATTRIBUTE_CHANGED, DELETED, and stop() cleanup', async () => {
    const tree = createFakeJoydevTree([
        {
            jsName: 'js0',
            createDevNode: false,
            name: 'Hotplug Pad 0',
            properties: '0',
            ev: 'b',
            key: '7fdb000000000000 0 0 0 0',
            abs: '3',
        },
        {
            jsName: 'js1',
            createDevNode: false,
            name: 'Hotplug Pad 1',
            properties: '0',
            ev: 'b',
            key: '7fdb000000000000 0 0 0 0',
            abs: '3',
        },
        {
            jsName: 'js2',
            createDevNode: false,
            name: 'Exhaustion Pad 2',
            properties: '0',
            ev: 'b',
            key: '7fdb000000000000 0 0 0 0',
            abs: '3',
        },
    ]);

    const timer = createFakeTimer();
    const sources = createFakeSourceRegistry();
    const monitor = createFakeFileMonitor();
    const openCounts = new Map();
    const streams = new Map();
    let denyPermissionFor = new Set(['js0', 'js2']);

    const backend = new JoydevBackend({
        devDir: tree.devDir,
        sysClassDir: tree.sysClassDir,
        kernelWordBits: 64,
        timer,
        openStream: (devPath) => {
            const base = GLib.path_get_basename(devPath);
            openCounts.set(base, (openCounts.get(base) ?? 0) + 1);
            if (denyPermissionFor.has(base))
                throw makePermissionDeniedError();
            const stream = createFakeFdStream(200 + streams.size);
            streams.set(devPath, stream);
            return stream;
        },
        createMonitor: () => monitor,
        addFdWatch: (fd, cond, cb) => sources.addFdWatch(fd, cond, cb),
        removeSource: (id) => sources.removeSource(id),
    });

    const connected = [];
    const disconnected = [];
    backend.on('connected', (e) => connected.push(e));
    backend.on('disconnected', (e) => disconnected.push(e));

    const fakeFile = (name) => ({ get_basename: () => name });

    try {
        await backend.start();
        assertEqual(backend.isAvailable(), true);
        assertDeepEqual(backend.getDevices(), []);

        // Non-js* filenames are ignored
        monitor.emit('changed', fakeFile('event0'), null, Gio.FileMonitorEvent.CREATED);
        assertEqual(openCounts.size, 0, 'non-js filename ignored');

        // 1. Bounded retries on js2: CREATED + [100, 300, 1000] = 4 total attempts, then stops
        monitor.emit('changed', fakeFile('js2'), null, Gio.FileMonitorEvent.CREATED);
        assertEqual(openCounts.get('js2'), 1, 'initial CREATED attempt');
        assertEqual(timer.pendingCount(), 1, '100ms retry scheduled');

        timer.advance(100);
        assertEqual(openCounts.get('js2'), 2, 'retry 1 at 100ms');
        assertEqual(timer.pendingCount(), 1, '300ms retry scheduled');

        timer.advance(300);
        assertEqual(openCounts.get('js2'), 3, 'retry 2 at +300ms');
        assertEqual(timer.pendingCount(), 1, '1000ms retry scheduled');

        timer.advance(1000);
        assertEqual(openCounts.get('js2'), 4, 'retry 3 at +1000ms');
        assertEqual(timer.pendingCount(), 0, 'no further retries after bounded delays exhausted');

        timer.advance(5000);
        assertEqual(openCounts.get('js2'), 4, 'stays bounded');

        // 2. js0: CREATED fails with PERMISSION_DENIED -> 100ms retry fails -> ATTRIBUTE_CHANGED succeeds
        monitor.emit('changed', fakeFile('js0'), null, Gio.FileMonitorEvent.CREATED);
        assertEqual(openCounts.get('js0'), 1);
        timer.advance(100);
        assertEqual(openCounts.get('js0'), 2);
        assertEqual(timer.pendingCount(), 1, '300ms retry pending before ATTRIBUTE_CHANGED');

        denyPermissionFor.delete('js0');
        monitor.emit('changed', fakeFile('js0'), null, Gio.FileMonitorEvent.ATTRIBUTE_CHANGED);
        assertEqual(openCounts.get('js0'), 3, 'ATTRIBUTE_CHANGED probed immediately');
        assertEqual(timer.pendingCount(), 0, 'pending retry timer cancelled upon ATTRIBUTE_CHANGED success');
        assertEqual(connected.length, 1);
        assertEqual(connected[0].name, 'Hotplug Pad 0');
        assertEqual(sources.count(), 1);
        const js0Path = GLib.build_filenamev([tree.devDir, 'js0']);
        const js0WatchId = sources.activeIds()[0];
        const js0Stream = streams.get(js0Path);

        // DELETED removes watch, closes stream, clears device, emits disconnected
        monitor.emit('changed', fakeFile('js0'), null, Gio.FileMonitorEvent.DELETED);
        assertEqual(sources.hasWatch(js0WatchId), false, 'DELETED removes fd watch');
        assertEqual(js0Stream.isClosed(), true, 'DELETED closes stream');
        assertDeepEqual(disconnected, [{ id: connected[0].id, name: 'Hotplug Pad 0' }]);
        assertDeepEqual(backend.getDevices(), []);

        // DELETED during pending retry cancels retry timer without disconnecting
        denyPermissionFor.add('js0');
        monitor.emit('changed', fakeFile('js0'), null, Gio.FileMonitorEvent.CREATED);
        assertEqual(timer.pendingCount(), 1);
        monitor.emit('changed', fakeFile('js0'), null, Gio.FileMonitorEvent.DELETED);
        assertEqual(timer.pendingCount(), 0, 'DELETED cancels pending retry timer');
        assertEqual(disconnected.length, 1);

        // 3. stop() cancels pending retry timers, monitor, active watches, closes streams, clears devices
        monitor.emit('changed', fakeFile('js1'), null, Gio.FileMonitorEvent.CREATED);
        denyPermissionFor.add('js2');
        monitor.emit('changed', fakeFile('js2'), null, Gio.FileMonitorEvent.CREATED);
        assertEqual(connected.length, 2);
        assertEqual(sources.count(), 1);
        assertEqual(timer.pendingCount(), 1);

        const js1Stream = streams.get(GLib.build_filenamev([tree.devDir, 'js1']));
        backend.stop();

        assertEqual(timer.pendingCount(), 0, 'stop() cancels all retry timers');
        assertEqual(monitor.signalCount(), 0, 'stop() disconnects monitor signal');
        assertEqual(monitor.isCancelled(), true, 'stop() cancels monitor');
        assertEqual(sources.count(), 0, 'stop() removes active fd watches');
        assertEqual(js1Stream.isClosed(), true, 'stop() closes active stream');
        assertDeepEqual(backend.getDevices(), [], 'stop() clears devices');
        assertEqual(disconnected.length, 1, 'stop() does not emit disconnected');
    } finally {
        backend.stop();
        removeTree(tree.root);
    }

    // Missing devDir sets isAvailable() === false cleanly
    const missingBackend = new JoydevBackend({ devDir: '/nonexistent-osk-joy-dev-input' });
    const availEvents = [];
    missingBackend.on('availability-changed', (e) => availEvents.push(e));
    await missingBackend.start();
    assertEqual(missingBackend.isAvailable(), false);
    assert(missingBackend.getAvailabilityReason().includes('Cannot read'));
    assertEqual(availEvents.length, 1);
    assertEqual(availEvents[0].available, false);
});

await runTest('JoydevBackend: real /dev/input start/stop smoke test', async () => {
    const backend = new JoydevBackend();
    await backend.start();
    assertEqual(backend.isAvailable(), true, '/dev/input readable and watched');
    assertEqual(backend.getAvailabilityReason(), null);
    assert(Array.isArray(backend.getDevices()), 'getDevices returns array');
    backend.stop();
    assertDeepEqual(backend.getDevices(), [], 'devices cleared after stop()');
});

// ---------------------------------------------------------------------------
// Stage 3: GlobalHotkeyTracker tests
// ---------------------------------------------------------------------------

await runTest('GlobalHotkeyTracker: Guide + A toggles overlay and swallows A release cleanly', () => {
    const tracker = new GlobalHotkeyTracker();

    // Standalone A is never consumed
    assertDeepEqual(tracker.handleButton({ name: 'a', pressed: true }), {
        consumed: false,
        toggleOverlay: false,
    });
    assertDeepEqual(tracker.handleButton({ name: 'a', pressed: false }), {
        consumed: false,
        toggleOverlay: false,
    });

    // Standalone Guide is consumed without toggling
    assertDeepEqual(tracker.handleButton({ name: 'guide', pressed: true }), {
        consumed: true,
        toggleOverlay: false,
    });
    assertDeepEqual(tracker.handleButton({ name: 'b', pressed: true }), {
        consumed: false,
        toggleOverlay: false,
    });
    assertDeepEqual(tracker.handleButton({ name: 'guide', pressed: false }), {
        consumed: true,
        toggleOverlay: false,
    });

    // Guide + A toggles, then A release swallowed even after Guide is released first
    assertDeepEqual(tracker.handleButton({ name: 'guide', pressed: true }), {
        consumed: true,
        toggleOverlay: false,
    });
    assertDeepEqual(tracker.handleButton({ name: 'a', pressed: true }), {
        consumed: true,
        toggleOverlay: true,
    });
    assertDeepEqual(tracker.handleButton({ name: 'guide', pressed: false }), {
        consumed: true,
        toggleOverlay: false,
    });
    assertDeepEqual(tracker.handleButton({ name: 'a', pressed: false }), {
        consumed: true,
        toggleOverlay: false,
    });

    // Next standalone A press/release works normally
    assertDeepEqual(tracker.handleButton({ name: 'a', pressed: true }), {
        consumed: false,
        toggleOverlay: false,
    });
    assertDeepEqual(tracker.handleButton({ name: 'a', pressed: false }), {
        consumed: false,
        toggleOverlay: false,
    });

    // Releasing A while Guide is held is NOT swallowed if A was pressed before Guide (avoids stuck space)
    assertDeepEqual(tracker.handleButton({ name: 'a', pressed: true }), {
        consumed: false,
        toggleOverlay: false,
    });
    assertDeepEqual(tracker.handleButton({ name: 'guide', pressed: true }), {
        consumed: true,
        toggleOverlay: false,
    });
    assertDeepEqual(tracker.handleButton({ name: 'a', pressed: false }), {
        consumed: false,
        toggleOverlay: false,
    });
    assertDeepEqual(tracker.handleButton({ name: 'guide', pressed: false }), {
        consumed: true,
        toggleOverlay: false,
    });

    // reset() clears pending Guide and swallowed-release state
    tracker.handleButton({ name: 'guide', pressed: true });
    tracker.handleButton({ name: 'a', pressed: true });
    tracker.reset();
    assertDeepEqual(tracker.handleButton({ name: 'a', pressed: false }), {
        consumed: false,
        toggleOverlay: false,
    });
});

// ---------------------------------------------------------------------------
// Stage 3: DesktopKeysController tests
// ---------------------------------------------------------------------------

await runTest('DesktopKeysController: default button mappings, L1 Super_L+d order, R2 F5, and D-pad', () => {
    assertDeepEqual(DEFAULT_DESKTOP_BUTTONS, {
        a: ['space'],
        b: ['Escape'],
        x: ['Return'],
        y: ['BackSpace'],
        l1: ['Super_L', 'd'],
        r2: ['F5'],
    });
    assertEqual(DEFAULT_DESKTOP_DPAD, DPAD_KEY_MAP, 'DEFAULT_DESKTOP_DPAD aliases DPAD_KEY_MAP');
    assertDeepEqual(DEFAULT_DESKTOP_DPAD, {
        dpleft: 'Left',
        dpup: 'Up',
        dpdown: 'Down',
        dpright: 'Right',
    });
    assertDeepEqual(DEFAULT_SCROLL_CONFIG, { threshold: 0.50, intervalMs: 100 });

    const controller = new DesktopKeysController();
    const events = [];
    const offDown = controller.on('key-down', (e) => events.push(['down', e.keyName]));
    const offUp = controller.on('key-up', (e) => events.push(['up', e.keyName]));

    for (const [btn, expectedKey] of [
        ['a', 'space'],
        ['b', 'Escape'],
        ['x', 'Return'],
        ['y', 'BackSpace'],
        ['r2', 'F5'],
    ]) {
        assertEqual(controller.handleButton({ name: btn, pressed: true }), true, `${btn} down`);
        assertEqual(controller.handleButton({ name: btn, pressed: false }), true, `${btn} up`);
        assertDeepEqual(events.slice(-2), [['down', expectedKey], ['up', expectedKey]], btn);
    }

    events.length = 0;
    // L1 -> Super_L + d forward press, reverse release
    controller.handleButton({ name: 'l1', pressed: true });
    controller.handleButton({ name: 'l1', pressed: false });
    assertDeepEqual(events, [
        ['down', 'Super_L'],
        ['down', 'd'],
        ['up', 'd'],
        ['up', 'Super_L'],
    ], 'L1 Super_L+d press/release order');

    events.length = 0;
    // D-pad presses & releases without duplicate key-down
    controller.handleButton({ name: 'dpleft', pressed: true });
    controller.handleButton({ name: 'dpleft', pressed: true });
    controller.handleButton({ name: 'dpup', pressed: true });
    controller.handleButton({ name: 'dpleft', pressed: false });
    controller.handleButton({ name: 'dpup', pressed: false });
    controller.handleButton({ name: 'dpright', pressed: false });
    assertDeepEqual(events, [
        ['down', 'Left'],
        ['down', 'Up'],
        ['up', 'Left'],
        ['up', 'Up'],
    ], 'D-pad press/release');

    offDown();
    offUp();
    controller.handleButton({ name: 'a', pressed: true });
    assertEqual(events.length, 4, 'unsubscribed listeners not invoked');
});

await runTest('DesktopKeysController: pause releases held keys and preserves D-pad state across pause', () => {
    const timer = createFakeTimer();
    const controller = new DesktopKeysController({ timer });
    const events = [];
    controller.on('key-down', (e) => events.push(['down', e.keyName]));
    controller.on('key-up', (e) => events.push(['up', e.keyName]));

    controller.handleButton({ name: 'dpleft', pressed: true });
    controller.handleButton({ name: 'l1', pressed: true });
    assertEqual(controller.isPaused(), false);

    // Pausing releases all held keys in reverse press order
    controller.setPaused(true);
    assertEqual(controller.isPaused(), true);
    assertDeepEqual(events, [
        ['down', 'Left'],
        ['down', 'Super_L'],
        ['down', 'd'],
        ['up', 'd'],
        ['up', 'Super_L'],
        ['up', 'Left'],
    ], 'setPaused(true) releases in reverse order');

    events.length = 0;
    // Releasing dpleft while paused clears _dpadPressed cleanly without emitting key-up
    controller.handleButton({ name: 'dpleft', pressed: false });
    // Pressing another D-pad or face button while paused emits nothing
    controller.handleButton({ name: 'dpdown', pressed: true });
    controller.handleButton({ name: 'dpdown', pressed: false });
    controller.handleButton({ name: 'a', pressed: true });
    assertDeepEqual(events, [], 'no keys emitted while paused');

    // After unpausing, dpleft and dpdown can be pressed normally (not stuck!)
    controller.setPaused(false);
    controller.handleButton({ name: 'dpleft', pressed: true });
    controller.handleButton({ name: 'dpdown', pressed: true });
    assertDeepEqual(events, [
        ['down', 'Left'],
        ['down', 'Down'],
    ], 'D-pad state unstuck after unpause');
});

await runTest('DesktopKeysController: right stick scroll threshold, 100ms repeat, pause/resume, and reset', () => {
    const timer = createFakeTimer();
    const controller = new DesktopKeysController({ timer });
    const scrolls = [];
    const keyUps = [];
    controller.on('scroll', (e) => scrolls.push(e.direction));
    controller.on('key-up', (e) => keyUps.push(e.keyName));

    // Left stick is ignored; exact threshold 0.50 / -0.50 does not scroll
    controller.updateStick('left', 0, -0.95);
    controller.updateStick('right', 0, 0.50);
    controller.updateStick('right', 0, -0.50);
    assertDeepEqual(scrolls, [], 'no scroll at or below threshold');
    assertEqual(timer.pendingCount(), 0);

    // Beyond +0.50 -> immediate down + 100ms repeats
    controller.updateStick('right', 0, 0.51);
    assertDeepEqual(scrolls, ['down'], 'immediate scroll on threshold crossing');
    assertEqual(timer.pendingCount(), 1);

    // Wobbling inside active direction must not emit extra scroll or reset timer
    timer.advance(50);
    controller.updateStick('right', 0, 0.85);
    assertDeepEqual(scrolls, ['down'], 'no duplicate scroll on wobble');

    timer.advance(49);
    assertDeepEqual(scrolls, ['down'], 'no repeat before 100ms');
    timer.advance(1);
    assertDeepEqual(scrolls, ['down', 'down'], 'first repeat at 100ms');

    timer.advance(200);
    assertDeepEqual(scrolls, ['down', 'down', 'down', 'down'], 'repeats every 100ms');

    // Direct reversal to up cancels down timer and emits up immediately
    controller.updateStick('right', 0, -0.75);
    assertDeepEqual(scrolls, ['down', 'down', 'down', 'down', 'up']);
    timer.advance(100);
    assertDeepEqual(scrolls, ['down', 'down', 'down', 'down', 'up', 'up']);

    // Pausing stops scroll timer; resuming while stick still tilted restarts scroll immediately
    controller.setPaused(true);
    assertEqual(timer.pendingCount(), 0, 'scroll timer cancelled on pause');
    timer.advance(500);
    assertEqual(scrolls.length, 6, 'no scroll while paused');

    controller.setPaused(false);
    assertDeepEqual(scrolls.slice(-1), ['up'], 'scroll restarts on unpause while stick held');
    timer.advance(100);
    assertEqual(scrolls.length, 8);

    // Centering stops scrolling
    controller.updateStick('right', 0, 0);
    assertEqual(timer.pendingCount(), 0, 'scroll timer cancelled on center');
    timer.advance(500);
    assertEqual(scrolls.length, 8);

    // reset() clears held keys, D-pad, and scroll direction
    controller.handleButton({ name: 'a', pressed: true });
    controller.updateStick('right', 0, 0.9);
    assertEqual(scrolls.length, 9);
    controller.reset();
    assertDeepEqual(keyUps, ['space']);
    assertEqual(timer.pendingCount(), 0);
    controller.setPaused(true);
    controller.setPaused(false);
    assertEqual(scrolls.length, 9, 'reset cleared scroll direction');
});

// ---------------------------------------------------------------------------
// Stage 3: SteamMonitor tests (real non-child exited PID + FileMonitor + stderr check)
// ---------------------------------------------------------------------------

await runTest('SteamMonitor: tracks FileMonitor changes and real non-child exit with zero GLib-WARNING', async () => {
    const tmpDir = GLib.dir_make_tmp('osk-joy-steam-test-XXXXXX');
    const pidPath = GLib.build_filenamev([tmpDir, 'steam.pid']);
    let monitor = null;

    try {
        // Spawn a real non-child process (detaching stdio so spawn returns immediately)
        const [, stdoutBytes] = GLib.spawn_command_line_sync(
            "bash -c 'sleep 0.2 >/dev/null 2>&1 </dev/null & p=$!; while [ \"$(cat /proc/$p/comm 2>/dev/null)\" != sleep ]; do :; done; echo $p'"
        );
        const sleepPid = Number.parseInt(new TextDecoder().decode(stdoutBytes).trim(), 10);
        assert(sleepPid > 0, `valid spawned non-child pid (${sleepPid})`);

        monitor = new SteamMonitor({
            steamDir: tmpDir,
            expectedComm: 'sleep',
            pollIntervalMs: 30,
        });
        const changes = [];
        monitor.on('changed', (running) => changes.push(running));

        monitor.start();
        assertEqual(monitor.isRunning(), false, 'initially not running when steam.pid missing');

        // Write steam.pid and run main loop until FileMonitor detects running=true and exit poll sets running=false
        GLib.file_set_contents(pidPath, `${sleepPid}\n`);

        const loop = GLib.MainLoop.new(null, false);
        let timedOut = false;
        let timeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 3000, () => {
            timeoutId = null;
            timedOut = true;
            loop.quit();
            return GLib.SOURCE_REMOVE;
        });

        const offDone = monitor.on('changed', (running) => {
            if (!running && changes.includes(true))
                loop.quit();
        });
        loop.run();
        offDone();
        if (timeoutId !== null)
            GLib.source_remove(timeoutId);

        assertEqual(timedOut, false, 'SteamMonitor exit loop did not time out');
        assertDeepEqual(changes, [true, false], 'changed emitted true on start and false on exit');
        assertEqual(monitor.isRunning(), false, 'isRunning false after process exit');

        // Verify destroy() cleans up monitor and ignores later changes
        monitor.destroy();
        GLib.file_set_contents(pidPath, `${sleepPid}\n`);
        assertEqual(monitor.isRunning(), false);

        // Verify in isolated gjs subprocess that real non-child monitoring emits ZERO stderr warnings
        const moduleUrl = GLib.filename_to_uri(
            GLib.canonicalize_filename('src/input/steamMonitor.js', GLib.get_current_dir()),
            null
        );
        const childScript = `
import GLib from 'gi://GLib';
import { SteamMonitor } from ${JSON.stringify(moduleUrl)};

const [, out1] = GLib.spawn_command_line_sync(
    "bash -c 'sleep 0.15 >/dev/null 2>&1 </dev/null & p=$!; while [ \\"$(cat /proc/$p/comm 2>/dev/null)\\" != sleep ]; do :; done; echo $p'"
);
const watchedPid = Number.parseInt(new TextDecoder().decode(out1).trim(), 10);

const tmp = GLib.dir_make_tmp('osk-joy-subproc-XXXXXX');
GLib.file_set_contents(GLib.build_filenamev([tmp, 'steam.pid']), watchedPid + '\\n');
const mon = new SteamMonitor({ steamDir: tmp, expectedComm: 'sleep', pollIntervalMs: 25 });
const loop = GLib.MainLoop.new(null, false);
mon.on('changed', (running) => {
    if (!running)
        loop.quit();
});
mon.start();
if (!mon.isRunning())
    throw new Error('Expected SteamMonitor running');

let guardTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
    guardTimeoutId = null;
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();
if (guardTimeoutId !== null)
    GLib.source_remove(guardTimeoutId);
if (mon.isRunning())
    throw new Error('Expected SteamMonitor stopped after non-child exit');
mon.destroy();
GLib.unlink(GLib.build_filenamev([tmp, 'steam.pid']));
GLib.rmdir(tmp);
print('SUBPROC_OK');
`;
        const childScriptPath = GLib.build_filenamev([tmpDir, 'check_stderr.mjs']);
        GLib.file_set_contents(childScriptPath, childScript);

        const proc = Gio.Subprocess.new(
            ['gjs', '-m', childScriptPath],
            Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE
        );
        const [, stdout, stderr] = proc.communicate_utf8(null, null);
        assertEqual(proc.get_exit_status(), 0, `subprocess exited 0 (stderr=${stderr})`);
        assert(stdout.includes('SUBPROC_OK'), `subprocess completed: ${stdout}`);
        assertEqual(stderr.trim(), '', `SteamMonitor must emit zero GLib warnings on stderr: ${stderr}`);
    } finally {
        monitor?.destroy();
        for (const name of ['steam.pid', 'check_stderr.mjs']) {
            const p = GLib.build_filenamev([tmpDir, name]);
            if (GLib.file_test(p, GLib.FileTest.EXISTS))
                GLib.unlink(p);
        }
        GLib.rmdir(tmpDir);
    }
});

await runTest('SteamMonitor: ignores invalid/non-steam PIDs and polls exit, PID switch & deletion via injected timer', () => {
    const tmpDir = GLib.dir_make_tmp('osk-joy-steam-edge-XXXXXX');
    const procDir = GLib.dir_make_tmp('osk-joy-proc-edge-XXXXXX');
    const pidPath = GLib.build_filenamev([tmpDir, 'steam.pid']);
    const timer = createFakeTimer();
    let monitor = null;

    const writeFakeProc = (pid, comm, stat = null) => {
        const pDir = GLib.build_filenamev([procDir, String(pid)]);
        GLib.mkdir_with_parents(pDir, 0o755);
        GLib.file_set_contents(GLib.build_filenamev([pDir, 'comm']), `${comm}\n`);
        if (stat !== null)
            GLib.file_set_contents(GLib.build_filenamev([pDir, 'stat']), `${stat}\n`);
    };

    try {
        writeFakeProc(100, 'bash');
        writeFakeProc(
            200,
            'steam',
            '200 (steam) Z 1 200 200 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0'
        );
        writeFakeProc(
            300,
            'steam',
            '300 (steam) S 1 300 300 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0'
        );
        writeFakeProc(
            400,
            'steam',
            '400 (steam) S 1 400 400 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0'
        );

        monitor = new SteamMonitor({
            steamDir: tmpDir,
            procDir,
            pollIntervalMs: 50,
            timer,
        });
        const changes = [];
        monitor.on('changed', (r) => changes.push(r));

        // Non-numeric PID -> not running
        GLib.file_set_contents(pidPath, 'not-a-pid\n');
        monitor.start();
        assertEqual(monitor.isRunning(), false, 'invalid pid string');
        assertEqual(timer.pendingCount(), 0, 'no poll timer scheduled when not running');

        // Wrong comm ('bash' !== 'steam') -> not running
        GLib.file_set_contents(pidPath, '100\n');
        monitor._recheck();
        assertEqual(monitor.isRunning(), false, 'non-steam comm ignored');
        assertEqual(timer.pendingCount(), 0);

        // Zombie state in /proc/<pid>/stat -> not running
        GLib.file_set_contents(pidPath, '200\n');
        monitor._recheck();
        assertEqual(monitor.isRunning(), false, 'zombie steam process ignored');
        assertDeepEqual(changes, [], 'no spurious changed events');

        // Valid running Steam PID -> starts polling timer and emits true
        GLib.file_set_contents(pidPath, '300\n');
        monitor._recheck();
        assertEqual(monitor.isRunning(), true, 'valid steam PID detected');
        assertDeepEqual(changes, [true]);
        assertEqual(timer.pendingCount(), 1, 'poll timer active while Steam runs');

        // Polling while process stays alive reschedules cleanly without duplicate events
        timer.advance(150);
        assertEqual(monitor.isRunning(), true);
        assertDeepEqual(changes, [true]);
        assertEqual(timer.pendingCount(), 1);

        // Switching to a new valid PID replaces poll watch without emitting false
        GLib.file_set_contents(pidPath, '400\n');
        monitor._recheck();
        assertEqual(monitor.isRunning(), true);
        assertDeepEqual(changes, [true]);
        assertEqual(timer.pendingCount(), 1);

        // Process turns zombie (exits) -> next poll detects exit and stops polling
        GLib.file_set_contents(
            GLib.build_filenamev([procDir, '400', 'stat']),
            '400 (steam) Z 1 400 400 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0\n'
        );
        timer.advance(50);
        assertEqual(monitor.isRunning(), false, 'exit detected on poll');
        assertDeepEqual(changes, [true, false]);
        assertEqual(timer.pendingCount(), 0, 'poll timer stopped after exit');

        // Re-entering running state and deleting steam.pid clears poll timer and emits false
        GLib.file_set_contents(pidPath, '300\n');
        monitor._recheck();
        assertEqual(monitor.isRunning(), true);
        assertEqual(timer.pendingCount(), 1);
        GLib.unlink(pidPath);
        monitor._recheck();
        assertEqual(monitor.isRunning(), false, 'deleted steam.pid stops running state');
        assertEqual(timer.pendingCount(), 0, 'poll timer cancelled on steam.pid deletion');
        assertDeepEqual(changes, [true, false, true, false]);

        // destroy() cancels active poll timer cleanly
        GLib.file_set_contents(pidPath, '300\n');
        monitor._recheck();
        assertEqual(timer.pendingCount(), 1);
        monitor.destroy();
        assertEqual(timer.pendingCount(), 0, 'destroy() cancels active poll timer');
    } finally {
        monitor?.destroy();
        removeTree(procDir);
        removeTree(tmpDir);
    }
});

// ---------------------------------------------------------------------------
// Stage 3: ClutterKeyboardEmitter, ClutterPointerEmitter & GSchema checks
// ---------------------------------------------------------------------------

await runTest('GSchema: compiled schema loads with expected keys, defaults, and range', () => {
    const schemaDir = GLib.canonicalize_filename('schemas', GLib.get_current_dir());
    const source = Gio.SettingsSchemaSource.new_from_directory(schemaDir, null, false);
    const schema = source.lookup('org.gnome.shell.extensions.osk-joy', false);
    assert(schema !== null, 'compiled GSchema found');

    assertEqual(schema.get_path(), '/org/gnome/shell/extensions/osk-joy/');
    assertDeepEqual(
        schema.list_keys().sort(),
        [
            'background-transparency',
            'button-label-style',
            'desktop-keys-enabled',
            'disable-desktop-keys-on-steam',
            'global-button-bindings',
            'input-delivery-mode',
            'show-status-messages',
            'show-stick-position',
            'show-typed-output',
            'stick-action-threshold',
            'typed-output-font-size',
            'ui-font-size',
        ]
    );
    assertEqual(schema.get_key('desktop-keys-enabled').get_default_value().get_boolean(), true);
    assertEqual(
        schema.get_key('disable-desktop-keys-on-steam').get_default_value().get_boolean(),
        true
    );
    assertEqual(schema.get_key('background-transparency').get_default_value().get_int32(), 10);
    assertEqual(schema.get_key('background-transparency').range_check(GLib.Variant.new_int32(0)), true);
    assertEqual(schema.get_key('background-transparency').range_check(GLib.Variant.new_int32(100)), true);
    assertEqual(schema.get_key('background-transparency').range_check(GLib.Variant.new_int32(101)), false);

    assertEqual(schema.get_key('show-typed-output').get_default_value().get_boolean(), true);
    assertEqual(schema.get_key('show-stick-position').get_default_value().get_boolean(), false);
    const stickKey = schema.get_key('stick-action-threshold');
    assertEqual(stickKey.get_default_value().get_int32(), 50);
    assertEqual(stickKey.range_check(GLib.Variant.new_int32(24)), false);
    assertEqual(stickKey.range_check(GLib.Variant.new_int32(25)), true);
    assertEqual(stickKey.range_check(GLib.Variant.new_int32(85)), true);
    assertEqual(stickKey.range_check(GLib.Variant.new_int32(86)), false);

    const statusMessagesKey = schema.get_key('show-status-messages');
    assertEqual(statusMessagesKey.get_value_type().dup_string(), 'b');
    assertEqual(statusMessagesKey.get_default_value().get_boolean(), false);

    assertEqual(schema.get_key('ui-font-size').get_default_value().get_int32(), 12);
    assertEqual(schema.get_key('ui-font-size').range_check(GLib.Variant.new_int32(9)), false);
    assertEqual(schema.get_key('ui-font-size').range_check(GLib.Variant.new_int32(10)), true);
    assertEqual(schema.get_key('ui-font-size').range_check(GLib.Variant.new_int32(22)), true);
    assertEqual(schema.get_key('ui-font-size').range_check(GLib.Variant.new_int32(23)), false);

    assertEqual(schema.get_key('typed-output-font-size').get_default_value().get_int32(), 15);
    assertEqual(schema.get_key('typed-output-font-size').range_check(GLib.Variant.new_int32(9)), false);
    assertEqual(schema.get_key('typed-output-font-size').range_check(GLib.Variant.new_int32(10)), true);
    assertEqual(schema.get_key('typed-output-font-size').range_check(GLib.Variant.new_int32(32)), true);
    assertEqual(schema.get_key('typed-output-font-size').range_check(GLib.Variant.new_int32(33)), false);

    const bindingsKey = schema.get_key('global-button-bindings');
    assertEqual(bindingsKey.get_value_type().dup_string(), 'a{ss}');
    assertDeepEqual(
        bindingsKey.get_default_value().recursiveUnpack(),
        DEFAULT_GLOBAL_ACCELS,
        'schema global-button-bindings default matches DEFAULT_GLOBAL_ACCELS'
    );

    const styleKey = schema.get_key('button-label-style');
    assertEqual(styleKey.get_value_type().dup_string(), 's');
    assertEqual(
        styleKey.get_default_value().get_string()[0],
        normalizeButtonStyle(),
        'schema button-label-style default matches normalizeButtonStyle()'
    );
    assertDeepEqual(
        styleKey.get_range().recursiveUnpack(),
        ['enum', Object.keys(BUTTON_STYLES)],
        'schema button-label-style choices match Object.keys(BUTTON_STYLES)'
    );
    for (const style of Object.keys(BUTTON_STYLES))
        assertEqual(styleKey.range_check(GLib.Variant.new_string(style)), true, `style ${style} valid`);
    assertEqual(styleKey.range_check(GLib.Variant.new_string('nintendo')), false);
    assertEqual(styleKey.range_check(GLib.Variant.new_string('Xbox')), false);
    assertEqual(styleKey.range_check(GLib.Variant.new_string('')), false);

    const deliveryModeKey = schema.get_key('input-delivery-mode');
    assertEqual(deliveryModeKey.get_value_type().dup_string(), 's');
    assertEqual(
        deliveryModeKey.get_default_value().get_string()[0],
        'auto-steam',
        'schema input-delivery-mode default is auto-steam'
    );
    assertEqual(
        deliveryModeKey.get_default_value().get_string()[0],
        normalizeInputDeliveryMode(),
        'schema input-delivery-mode default matches normalizeInputDeliveryMode()'
    );
    assertDeepEqual(
        deliveryModeKey.get_range().recursiveUnpack(),
        ['enum', [...INPUT_DELIVERY_MODES]],
        'schema input-delivery-mode choices match INPUT_DELIVERY_MODES'
    );
    for (const mode of ['live', 'grab-and-replay', 'auto-steam']) {
        assertEqual(
            deliveryModeKey.range_check(GLib.Variant.new_string(mode)),
            true,
            `input-delivery-mode ${mode} valid`
        );
    }
    assertEqual(deliveryModeKey.range_check(GLib.Variant.new_string('invalid-mode')), false);
    assertEqual(deliveryModeKey.range_check(GLib.Variant.new_string('Live')), false);
    assertEqual(deliveryModeKey.range_check(GLib.Variant.new_string('grab')), false);
    assertEqual(deliveryModeKey.range_check(GLib.Variant.new_string('')), false);
});

await runTest('ClutterKeyboardEmitter & ClutterPointerEmitter: real Clutter-51 integration tests', async () => {
    const repo = GIRepository.Repository.dup_default
        ? GIRepository.Repository.dup_default()
        : GIRepository.Repository.get_default();
    if (GLib.file_test('/usr/lib/mutter-51', GLib.FileTest.IS_DIR)) {
        repo.prepend_search_path('/usr/lib/mutter-51');
        repo.prepend_library_path('/usr/lib/mutter-51');
    }

    const { default: Clutter } = await import('gi://Clutter');
    const {
        ClutterKeyboardEmitter,
        ClutterPointerEmitter,
        KeyboardEmitter,
        NAMED_KEYVALS,
        PointerEmitter,
    } = await import('../src/output/keyboardEmitter.js');

    assertEqual(NAMED_KEYVALS.Print, Clutter.KEY_Print, 'NAMED_KEYVALS.Print');
    assertEqual(NAMED_KEYVALS.F5, Clutter.KEY_F5, 'NAMED_KEYVALS.F5');
    assertEqual(NAMED_KEYVALS.d, Clutter.KEY_d, 'NAMED_KEYVALS.d');
    assertEqual(NAMED_KEYVALS.Super_L, Clutter.KEY_Super_L, 'NAMED_KEYVALS.Super_L');

    // Abstract methods throw
    const absKb = new KeyboardEmitter();
    assertThrows(() => absKb.keyDown('space'), 'Not implemented');
    assertThrows(() => absKb.keyUp('space'), 'Not implemented');
    assertThrows(() => absKb.releaseAllKeys(), 'Not implemented');

    const absPtr = new PointerEmitter();
    assertThrows(() => absPtr.scrollVertical('up'), 'Not implemented');
    assertThrows(() => absPtr.destroy(), 'Not implemented');

    // ClutterKeyboardEmitter keyDown / keyUp / releaseAllKeys / destroy
    const kbEvents = [];
    let unexpectedKbDispose = 0;
    let kbDeviceType = null;
    const kb = new ClutterKeyboardEmitter({
        createVirtualDevice: (deviceType) => {
            kbDeviceType = deviceType;
            return {
                notify_keyval(_timeUs, keyval, state) {
                    assertEqual(unexpectedKbDispose, 0, 'keyval emitted without dispose');
                    kbEvents.push([keyval, state]);
                },
                run_dispose() {
                    unexpectedKbDispose++;
                },
            };
        },
    });

    kb.emitNamedKey('Print');
    assertDeepEqual(kbEvents, [
        [Clutter.KEY_Print, Clutter.KeyState.PRESSED],
        [Clutter.KEY_Print, Clutter.KeyState.RELEASED],
    ], 'emitNamedKey Print events');
    kbEvents.length = 0;

    kb.keyDown('Super_L');
    kb.keyDown('Super_L'); // duplicate skipped
    kb.keyDown('d');
    kb.keyDown('F5');
    kb.keyUp('Escape'); // unheld skipped
    kb.keyUp('F5');
    assertDeepEqual(kbEvents, [
        [Clutter.KEY_Super_L, Clutter.KeyState.PRESSED],
        [Clutter.KEY_d, Clutter.KeyState.PRESSED],
        [Clutter.KEY_F5, Clutter.KeyState.PRESSED],
        [Clutter.KEY_F5, Clutter.KeyState.RELEASED],
    ], 'keyDown/keyUp events');

    kb.setModifierPressed('shift', true);
    kbEvents.length = 0;
    kb.destroy(); // releases held keys in reverse order + modifiers without calling run_dispose()
    assertEqual(kbDeviceType, Clutter.InputDeviceType.KEYBOARD_DEVICE);
    assertEqual(unexpectedKbDispose, 0, 'keyboard destroy() must not call run_dispose()');
    assertDeepEqual(kbEvents, [
        [Clutter.KEY_d, Clutter.KeyState.RELEASED],
        [Clutter.KEY_Super_L, Clutter.KeyState.RELEASED],
        [Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED],
    ], 'destroy releases keys in reverse order and modifiers');

    // Calls after destroy are safe no-ops
    kbEvents.length = 0;
    kb.emitChar('a');
    kb.emitKeyval(Clutter.KEY_a);
    kb.emitNamedKey('Return');
    kb.setModifierPressed('control', true);
    kb.releaseAllModifiers();
    kb.keyDown('F5');
    kb.keyUp('F5');
    kb.releaseAllKeys();
    kb.destroy(); // idempotent
    assertDeepEqual(kbEvents, [], 'no calls after keyboard destroy');
    assertEqual(unexpectedKbDispose, 0, 'still no run_dispose() after post-destroy calls');

    // ClutterPointerEmitter lazy POINTER_DEVICE, discrete scroll, destroy
    const scrollEvents = [];
    let unexpectedPtrDispose = 0;
    let ptrDeviceType = null;
    const ptr = new ClutterPointerEmitter({
        createVirtualDevice: (deviceType) => {
            ptrDeviceType = deviceType;
            return {
                notify_discrete_scroll(timeUs, direction, source) {
                    assertEqual(unexpectedPtrDispose, 0, 'scroll emitted without dispose');
                    assert(typeof timeUs === 'number' && timeUs > 0, 'monotonic time_us');
                    scrollEvents.push([direction, source]);
                },
                run_dispose() {
                    unexpectedPtrDispose++;
                },
            };
        },
    });

    assertEqual(ptrDeviceType, null, 'pointer device created lazily');
    ptr.scrollVertical('invalid'); // ignored before device creation
    assertEqual(ptrDeviceType, null, 'invalid direction does not create device');

    ptr.scrollVertical('up');
    ptr.scrollVertical('down');
    assertEqual(ptrDeviceType, Clutter.InputDeviceType.POINTER_DEVICE);
    assertDeepEqual(scrollEvents, [
        [Clutter.ScrollDirection.UP, Clutter.ScrollSource.WHEEL],
        [Clutter.ScrollDirection.DOWN, Clutter.ScrollSource.WHEEL],
    ], 'discrete scroll UP/DOWN with ScrollSource.WHEEL');

    ptr.destroy();
    assertEqual(unexpectedPtrDispose, 0, 'pointer destroy() must not call run_dispose()');
    scrollEvents.length = 0;
    ptr.scrollVertical('up');
    ptr.destroy(); // idempotent
    assertDeepEqual(scrollEvents, [], 'no scroll calls after pointer destroy');
    assertEqual(unexpectedPtrDispose, 0, 'still no pointer run_dispose() after idempotent destroy');
});

// ---------------------------------------------------------------------------
// Stage 4: accelerators, TypedOutputBuffer, live DesktopKeys & keyval resolution
// ---------------------------------------------------------------------------

await runTest('accelerators: parseAccelerator, formatAcceleratorHuman, and buildDesktopButtonMap', () => {
    assert(Object.isFrozen(CANONICAL_MODIFIERS), 'CANONICAL_MODIFIERS is frozen');
    for (const mod of CANONICAL_MODIFIERS)
        assert(Object.isFrozen(mod), `CANONICAL_MODIFIERS entry ${mod.keyName} is frozen`);
    assertDeepEqual(CANONICAL_MODIFIERS, [
        { keyName: 'Control_L', tag: '<Control>', label: 'Ctrl' },
        { keyName: 'Alt_L', tag: '<Alt>', label: 'Alt' },
        { keyName: 'Shift_L', tag: '<Shift>', label: 'Shift' },
        { keyName: 'Super_L', tag: '<Super>', label: 'Super' },
        { keyName: 'Hyper_L', tag: '<Hyper>', label: 'Hyper' },
        { keyName: 'Meta_L', tag: '<Meta>', label: 'Meta' },
    ], 'CANONICAL_MODIFIERS metadata');

    assertEqual(GLOBAL_CONFIGURABLE_BUTTONS.length, 8, '8 configurable buttons');
    assertDeepEqual(
        GLOBAL_CONFIGURABLE_BUTTONS.map((b) => [b.id, b.group, b.glyph, b.defaultAccel]),
        [
            ['a', 'face', '✕', 'space'],
            ['b', 'face', '○', 'Escape'],
            ['x', 'face', '□', 'Return'],
            ['y', 'face', '△', 'BackSpace'],
            ['l1', 'back', 'L1', '<Super>d'],
            ['r1', 'back', 'R1', ''],
            ['l2', 'back', 'L2', ''],
            ['r2', 'back', 'R2', 'F5'],
        ],
        'GLOBAL_CONFIGURABLE_BUTTONS metadata'
    );
    assertDeepEqual(DEFAULT_GLOBAL_ACCELS, {
        a: 'space',
        b: 'Escape',
        x: 'Return',
        y: 'BackSpace',
        l1: '<Super>d',
        r1: '',
        l2: '',
        r2: 'F5',
    });

    for (const invalid of ['', '   ', null, undefined, '<Super', '<Super>', '<Shift><Control>', '<Unknown>d', 'a<Shift>', '<Super>a b'])
        assertEqual(parseAccelerator(invalid), null, `invalid accel: ${String(invalid)}`);

    assertDeepEqual(parseAccelerator('<Primary><Shift><Ctrl>t'), {
        modifiers: ['Control_L', 'Shift_L'],
        keyToken: 't',
        keys: ['Control_L', 'Shift_L', 't'],
        normalized: '<Control><Shift>t',
    }, '<Primary><Shift><Ctrl>t canonicalized and deduplicated');

    assertDeepEqual(parseAccelerator('<Meta><Hyper><Super><Shft><Alt><Ctl>F12'), {
        modifiers: ['Control_L', 'Alt_L', 'Shift_L', 'Super_L', 'Hyper_L', 'Meta_L'],
        keyToken: 'F12',
        keys: ['Control_L', 'Alt_L', 'Shift_L', 'Super_L', 'Hyper_L', 'Meta_L', 'F12'],
        normalized: '<Control><Alt><Shift><Super><Hyper><Meta>F12',
    }, 'all 6 modifiers canonicalized');

    assertDeepEqual(parseAccelerator('<Super>d'), {
        modifiers: ['Super_L'],
        keyToken: 'd',
        keys: ['Super_L', 'd'],
        normalized: '<Super>d',
    });

    assertDeepEqual(parseAccelerator('space'), {
        modifiers: [],
        keyToken: 'space',
        keys: ['space'],
        normalized: 'space',
    });

    assertEqual(formatAcceleratorHuman(''), 'Disabled');
    assertEqual(formatAcceleratorHuman(null), 'Disabled');
    assertEqual(formatAcceleratorHuman('<Super>d'), 'Super + D');
    assertEqual(formatAcceleratorHuman('<Primary><Shift>t'), 'Ctrl + Shift + T');
    assertEqual(formatAcceleratorHuman('<Alt><Control>Delete'), 'Ctrl + Alt + Del');
    assertEqual(formatAcceleratorHuman('space'), 'Space');
    assertEqual(formatAcceleratorHuman('Return'), 'Enter');
    assertEqual(formatAcceleratorHuman('BackSpace'), 'BkSp');
    assertEqual(formatAcceleratorHuman('Escape'), 'Esc');
    assertEqual(formatAcceleratorHuman('Print'), 'PrtSc');
    assertEqual(formatAcceleratorHuman('F5'), 'F5');
    assertEqual(formatAcceleratorHuman('XF86AudioRaiseVolume'), 'AudioRaiseVolume');

    assertDeepEqual(buildDesktopButtonMap(), DEFAULT_DESKTOP_BUTTONS, 'default button map');
    assertDeepEqual(buildDesktopButtonMap({}), DEFAULT_DESKTOP_BUTTONS, 'empty overrides keep defaults');

    assertDeepEqual(
        buildDesktopButtonMap({
            a: '',
            b: '<Primary><Shift>t',
            r1: 'XF86AudioRaiseVolume',
            l2: '<Alt>Tab',
            start: 'F1',
        }),
        {
            b: ['Control_L', 'Shift_L', 't'],
            x: ['Return'],
            y: ['BackSpace'],
            l1: ['Super_L', 'd'],
            r1: ['XF86AudioRaiseVolume'],
            l2: ['Alt_L', 'Tab'],
            r2: ['F5'],
        },
        'custom overrides with disabled button and custom chords'
    );
});

await runTest('TypedOutputBuffer: chars, named keys, multi-byte BackSpace, clear, and maxLength cap', () => {
    const buf = new TypedOutputBuffer();
    assertEqual(buf.getText(), '');

    assertEqual(buf.appendChar('h'), 'h');
    assertEqual(buf.appendChar('i'), 'hi');
    assertEqual(buf.applyNamedKey('space'), 'hi ');
    assertEqual(buf.appendChar('😀'), 'hi 😀');
    assertEqual(buf.appendChar('Ạ'), 'hi 😀Ạ');
    assertEqual(buf.applyNamedKey('Return'), 'hi 😀Ạ↵');
    assertEqual(buf.applyNamedKey('Tab'), 'hi 😀Ạ↵⇥');

    // Non-printed navigation/control keys leave buffer untouched
    for (const ignored of ['Escape', 'Delete', 'Print', 'Left', 'Up', 'Down', 'Right', 'F5'])
        assertEqual(buf.applyNamedKey(ignored), 'hi 😀Ạ↵⇥', `ignored ${ignored}`);

    // BackSpace deletes one Unicode code point at a time (including astral emoji)
    assertEqual(buf.applyNamedKey('BackSpace'), 'hi 😀Ạ↵');
    assertEqual(buf.applyNamedKey('BackSpace'), 'hi 😀Ạ');
    assertEqual(buf.applyNamedKey('BackSpace'), 'hi 😀');
    assertEqual(buf.applyNamedKey('BackSpace'), 'hi ', 'astral surrogate pair deleted cleanly');
    assertEqual(buf.applyNamedKey('BackSpace'), 'hi');
    assertEqual(buf.applyNamedKey('BackSpace'), 'h');
    assertEqual(buf.applyNamedKey('BackSpace'), '');
    assertEqual(buf.applyNamedKey('BackSpace'), '', 'empty BackSpace safe');

    // clear() empties buffer
    buf.appendChar('abc');
    assertEqual(buf.clear(), '');
    assertEqual(buf.getText(), '');

    // maxLength truncates oldest Unicode code points from front without splitting emoji
    const capped = new TypedOutputBuffer({ maxLength: 4 });
    capped.appendChar('a');
    capped.appendChar('😀');
    capped.appendChar('b');
    capped.appendChar('c');
    assertEqual(capped.getText(), 'a😀bc');
    assertEqual(capped.appendChar('d'), '😀bcd', 'oldest code point truncated');
    assertEqual(capped.appendChar('e'), 'bcde', 'astral code point truncated cleanly');
    assertEqual(capped.applyNamedKey('Return'), 'cde↵');
});

await runTest('DesktopKeysController: setButtonMap releases held keys before applying new chords', () => {
    const controller = new DesktopKeysController();
    const events = [];
    controller.on('key-down', (e) => events.push(['down', e.keyName]));
    controller.on('key-up', (e) => events.push(['up', e.keyName]));

    controller.handleButton({ name: 'a', pressed: true });
    controller.handleButton({ name: 'l1', pressed: true });
    assertDeepEqual(events, [
        ['down', 'space'],
        ['down', 'Super_L'],
        ['down', 'd'],
    ]);

    events.length = 0;
    controller.setButtonMap(buildDesktopButtonMap({
        a: '',
        l1: '<Primary><Shift>t',
        r1: 'XF86AudioRaiseVolume',
    }));

    // Old held keys must be released in reverse order during setButtonMap()
    assertDeepEqual(events, [
        ['up', 'd'],
        ['up', 'Super_L'],
        ['up', 'space'],
    ], 'setButtonMap releases held keys in reverse order');

    events.length = 0;
    // Releasing previously held buttons after map swap emits nothing spurious
    assertEqual(controller.handleButton({ name: 'a', pressed: false }), false, 'disabled a ignored');
    assertEqual(controller.handleButton({ name: 'l1', pressed: false }), false, 'cleared l1 release ignored');
    assertDeepEqual(events, [], 'releasing l1 after swap does not emit unpressed keys');

    // New chord and custom key emit cleanly
    controller.handleButton({ name: 'l1', pressed: true });
    controller.handleButton({ name: 'l1', pressed: false });
    controller.handleButton({ name: 'r1', pressed: true });
    controller.handleButton({ name: 'r1', pressed: false });
    assertDeepEqual(events, [
        ['down', 'Control_L'],
        ['down', 'Shift_L'],
        ['down', 't'],
        ['up', 't'],
        ['up', 'Shift_L'],
        ['up', 'Control_L'],
        ['down', 'XF86AudioRaiseVolume'],
        ['up', 'XF86AudioRaiseVolume'],
    ], 'updated chords work in forward press / reverse release order');

    controller.handleButton({ name: 'r1', pressed: true });
    events.length = 0;
    controller.setButtonMap(null);
    assertDeepEqual(events, [['up', 'XF86AudioRaiseVolume']], 'setButtonMap(null) releases held keys');
    assertEqual(controller.handleButton({ name: 'x', pressed: true }), false, 'null map leaves empty bindings');
});

await runTest('DesktopKeysController: overlapping chords sharing a modifier reference-count held keys', () => {
    const controller = new DesktopKeysController({
        buttonMap: buildDesktopButtonMap({
            l1: '<Super>d',
            r1: '<Super>Tab',
        }),
    });
    const events = [];
    controller.on('key-down', (e) => events.push(['down', e.keyName]));
    controller.on('key-up', (e) => events.push(['up', e.keyName]));

    controller.handleButton({ name: 'l1', pressed: true });
    controller.handleButton({ name: 'r1', pressed: true });
    assertDeepEqual(events, [
        ['down', 'Super_L'],
        ['down', 'd'],
        ['down', 'Tab'],
    ], 'second overlapping chord keeps Super_L held without re-pressing');

    events.length = 0;
    controller.handleButton({ name: 'l1', pressed: false });
    assertDeepEqual(events, [
        ['up', 'd'],
    ], 'releasing first chord keeps Super_L held while second chord active');

    events.length = 0;
    controller.handleButton({ name: 'r1', pressed: false });
    assertDeepEqual(events, [
        ['up', 'Tab'],
        ['up', 'Super_L'],
    ], 'releasing second chord releases Super_L');

    // releaseAll() while both chords overlap releases each held key once in reverse order
    events.length = 0;
    controller.handleButton({ name: 'l1', pressed: true });
    controller.handleButton({ name: 'r1', pressed: true });
    controller.releaseAll();
    assertDeepEqual(events, [
        ['down', 'Super_L'],
        ['down', 'd'],
        ['down', 'Tab'],
        ['up', 'Tab'],
        ['up', 'd'],
        ['up', 'Super_L'],
    ], 'releaseAll releases overlapping chords cleanly');
});

await runTest('ClutterKeyboardEmitter: resolveClutterKeyval & arbitrary hotkeys against real Clutter-51', async () => {
    const repo = GIRepository.Repository.dup_default
        ? GIRepository.Repository.dup_default()
        : GIRepository.Repository.get_default();
    if (GLib.file_test('/usr/lib/mutter-51', GLib.FileTest.IS_DIR)) {
        repo.prepend_search_path('/usr/lib/mutter-51');
        repo.prepend_library_path('/usr/lib/mutter-51');
    }

    const { default: Clutter } = await import('gi://Clutter');
    const {
        ClutterKeyboardEmitter,
        NAMED_KEYVALS,
        resolveClutterKeyval,
    } = await import('../src/output/keyboardEmitter.js');

    assertEqual(NAMED_KEYVALS.Control_L, Clutter.KEY_Control_L, 'NAMED_KEYVALS.Control_L');
    assertEqual(NAMED_KEYVALS.Shift_L, Clutter.KEY_Shift_L, 'NAMED_KEYVALS.Shift_L');
    assertEqual(NAMED_KEYVALS.Alt_L, Clutter.KEY_Alt_L, 'NAMED_KEYVALS.Alt_L');
    assertEqual(NAMED_KEYVALS.Meta_L, Clutter.KEY_Meta_L, 'NAMED_KEYVALS.Meta_L');
    assertEqual(NAMED_KEYVALS.Hyper_L, Clutter.KEY_Hyper_L, 'NAMED_KEYVALS.Hyper_L');

    const kbEvents = [];
    let unexpectedDispose = 0;
    const kb = new ClutterKeyboardEmitter({
        createVirtualDevice: () => ({
            notify_keyval(_timeUs, keyval, state) {
                kbEvents.push([keyval, state]);
            },
            run_dispose() {
                unexpectedDispose++;
            },
        }),
    });

    const expectedU1ea0 = Clutter.unicode_to_keysym(0x1ea0);
    const expectedEmoji = Clutter.unicode_to_keysym('😀'.codePointAt(0));
    const resolvedCases = [
        ['AudioRaiseVolume', Clutter.KEY_AudioRaiseVolume],
        ['XF86AudioRaiseVolume', Clutter.KEY_AudioRaiseVolume],
        ['F12', Clutter.KEY_F12],
        ['0x100811b9', 0x100811b9],
        ['U+1ea0', expectedU1ea0],
        ['Control_L', Clutter.KEY_Control_L],
        ['Shift_L', Clutter.KEY_Shift_L],
        ['Alt_L', Clutter.KEY_Alt_L],
        ['Meta_L', Clutter.KEY_Meta_L],
        ['Hyper_L', Clutter.KEY_Hyper_L],
        ['😀', expectedEmoji],
    ];

    for (const [token, expected] of resolvedCases) {
        assert(expected > 0, `${token} expected > 0`);
        assertEqual(resolveClutterKeyval(token), expected, `resolveClutterKeyval(${token})`);
        assertEqual(kb.resolveKeyval(token), expected, `kb.resolveKeyval(${token})`);
    }

    for (const invalid of ['', null, undefined, 'NotARealKey', '0x0', 'U+0', 'U+110000', 'U+D800'])
        assertEqual(resolveClutterKeyval(invalid), 0, `invalid token ${String(invalid)} -> 0`);

    for (const [token, expected] of resolvedCases) {
        kb.keyDown(token);
        kb.keyUp(token);
        assertDeepEqual(
            kbEvents.slice(-2),
            [
                [expected, Clutter.KeyState.PRESSED],
                [expected, Clutter.KeyState.RELEASED],
            ],
            `keyDown/keyUp(${token})`
        );
    }

    kbEvents.length = 0;
    kb.keyDown('NotARealKey');
    kb.keyUp('NotARealKey');
    kb.emitNamedKey('NotARealKey');
    assertDeepEqual(kbEvents, [], 'unknown tokens safely ignored');

    // Held arbitrary keys release in reverse order on releaseAllKeys / destroy
    kb.keyDown('Control_L');
    kb.keyDown('0x100811b9');
    kb.keyDown('U+1ea0');
    kbEvents.length = 0;
    kb.destroy();
    assertDeepEqual(kbEvents, [
        [expectedU1ea0, Clutter.KeyState.RELEASED],
        [0x100811b9, Clutter.KeyState.RELEASED],
        [Clutter.KEY_Control_L, Clutter.KeyState.RELEASED],
    ], 'arbitrary held keys released in reverse order on destroy');
    assertEqual(unexpectedDispose, 0, 'destroy() must not call run_dispose()');
});

// ---------------------------------------------------------------------------
// Stage 5: buttonStyles, Keymap buttonStyle, & styled configurable buttons
// ---------------------------------------------------------------------------

await runTest('buttonStyles: PlayStation vs Xbox glyphs, names, modifierPills, toggleHint, and helpers', () => {
    assertDeepEqual(BUTTON_STYLES.playstation, {
        id: 'playstation',
        label: 'PlayStation',
        faceGlyphs: { y: '△', x: '□', a: '✕', b: '○' },
        faceNames: {
            y: 'Triangle (Top)',
            x: 'Square (Left)',
            a: 'Cross (Bottom)',
            b: 'Circle (Right)',
        },
        backGlyphs: { l1: 'L1', r1: 'R1', l2: 'L2', r2: 'R2' },
        backNames: {
            l1: 'Left Bumper (L1)',
            r1: 'Right Bumper (R1)',
            l2: 'Left Trigger (L2)',
            r2: 'Right Trigger (R2)',
        },
        modifierPills: [
            { key: 'shift', label: 'L2 Shift' },
            { key: 'control', label: 'R2 Ctrl' },
            { key: 'alt', label: 'L1 Alt' },
            { key: 'super', label: 'R1 Win' },
        ],
        toggleHint:
            'Guide+✕: Toggle  •  L-Stick: Section  •  R-Stick: Symbol  •  L1/L2/R1/R2: Mods  •  D-Pad: Arrows',
    });

    assertDeepEqual(BUTTON_STYLES.xbox, {
        id: 'xbox',
        label: 'Xbox',
        faceGlyphs: { y: 'Y', x: 'X', a: 'A', b: 'B' },
        faceNames: {
            y: 'Y (Top)',
            x: 'X (Left)',
            a: 'A (Bottom)',
            b: 'B (Right)',
        },
        backGlyphs: { l1: 'LB', r1: 'RB', l2: 'LT', r2: 'RT' },
        backNames: {
            l1: 'Left Bumper (LB)',
            r1: 'Right Bumper (RB)',
            l2: 'Left Trigger (LT)',
            r2: 'Right Trigger (RT)',
        },
        modifierPills: [
            { key: 'shift', label: 'LT Shift' },
            { key: 'control', label: 'RT Ctrl' },
            { key: 'alt', label: 'LB Alt' },
            { key: 'super', label: 'RB Win' },
        ],
        toggleHint:
            'Guide+A: Toggle  •  L-Stick: Section  •  R-Stick: Symbol  •  LT/RT/LB/RB: Mods  •  D-Pad: Arrows',
    });

    assertEqual(normalizeButtonStyle('xbox'), 'xbox');
    assertEqual(normalizeButtonStyle('playstation'), 'playstation');
    assertEqual(normalizeButtonStyle('Xbox'), 'playstation');
    assertEqual(normalizeButtonStyle('nintendo'), 'playstation');
    assertEqual(normalizeButtonStyle(null), 'playstation');
    assertEqual(normalizeButtonStyle(undefined), 'playstation');

    assertEqual(getButtonStyleSpec('playstation'), BUTTON_STYLES.playstation);
    assertEqual(getButtonStyleSpec('xbox'), BUTTON_STYLES.xbox);
    assertEqual(getButtonStyleSpec('invalid'), BUTTON_STYLES.playstation);

    assertDeepEqual(getButtonDescriptor('a', 'playstation'), {
        id: 'a',
        glyph: '✕',
        name: 'Cross (Bottom)',
    });
    assertDeepEqual(getButtonDescriptor('y', 'xbox'), {
        id: 'y',
        glyph: 'Y',
        name: 'Y (Top)',
    });
    assertDeepEqual(getButtonDescriptor('l1', 'playstation'), {
        id: 'l1',
        glyph: 'L1',
        name: 'Left Bumper (L1)',
    });
    assertDeepEqual(getButtonDescriptor('l1', 'xbox'), {
        id: 'l1',
        glyph: 'LB',
        name: 'Left Bumper (LB)',
    });
    assertDeepEqual(getButtonDescriptor('r2', 'xbox'), {
        id: 'r2',
        glyph: 'RT',
        name: 'Right Trigger (RT)',
    });
    assertEqual(getButtonDescriptor('start', 'xbox'), null);
    assertEqual(getButtonDescriptor(null, 'playstation'), null);

    assert(Object.isFrozen(BUTTON_STYLE_IDS), 'BUTTON_STYLE_IDS is frozen');
    assertDeepEqual(BUTTON_STYLE_IDS, ['playstation', 'xbox'], 'BUTTON_STYLE_IDS order');
    assertDeepEqual(BUTTON_STYLE_IDS, Object.keys(BUTTON_STYLES), 'BUTTON_STYLE_IDS matches BUTTON_STYLES keys');

    assertEqual(
        formatButtonStyleChoiceLabel('playstation'),
        'PlayStation (△ □ ✕ ○ / L1–R2)',
        'PlayStation choice label'
    );
    assertEqual(
        formatButtonStyleChoiceLabel('xbox'),
        'Xbox (Y X A B / LB–RT)',
        'Xbox choice label'
    );
    assertEqual(
        formatButtonStyleChoiceLabel('invalid'),
        'PlayStation (△ □ ✕ ○ / L1–R2)',
        'invalid style choice label falls back to PlayStation'
    );

    assertDeepEqual(getGlobalKeysGroupDescriptions('playstation'), {
        face: 'Desktop hotkeys emitted by Cross, Circle, Square, and Triangle while the OSK is hidden',
        back: 'Desktop hotkeys emitted by bumpers (L1/R1) and triggers (L2/R2) while the OSK is hidden',
    }, 'PlayStation Global Keys group descriptions');
    assertDeepEqual(getGlobalKeysGroupDescriptions('xbox'), {
        face: 'Desktop hotkeys emitted by A, B, X, and Y while the OSK is hidden',
        back: 'Desktop hotkeys emitted by bumpers (LB/RB) and triggers (LT/RT) while the OSK is hidden',
    }, 'Xbox Global Keys group descriptions');
    assertDeepEqual(
        getGlobalKeysGroupDescriptions(null),
        getGlobalKeysGroupDescriptions('playstation'),
        'invalid style descriptions fall back to PlayStation'
    );
});

await runTest('Keymap: setButtonStyle switches face-button glyphs between playstation and xbox', () => {
    const keymap = new Keymap();
    assertEqual(keymap.getButtonStyle(), 'playstation', 'default button style');
    assertDeepEqual(
        keymap.getFaceButtonBindings(null).map((b) => [b.button, b.glyph, b.label]),
        [
            ['y', '△', 'BkSp'],
            ['x', '□', 'Enter'],
            ['a', '✕', 'Space'],
            ['b', '○', 'Esc'],
        ],
        'default playstation idle glyphs'
    );

    keymap.setButtonStyle('xbox');
    assertEqual(keymap.getButtonStyle(), 'xbox', 'updated to xbox');
    assertDeepEqual(
        keymap.getFaceButtonBindings(null).map((b) => [b.button, b.glyph, b.label, b.keyName]),
        [
            ['y', 'Y', 'BkSp', 'BackSpace'],
            ['x', 'X', 'Enter', 'Return'],
            ['a', 'A', 'Space', 'space'],
            ['b', 'B', 'Esc', 'Escape'],
        ],
        'xbox idle glyphs'
    );
    assertDeepEqual(
        keymap.getFaceButtonBindings(0).map((b) => [b.button, b.glyph, b.label]),
        [
            ['y', 'Y', '!'],
            ['x', 'X', ','],
            ['a', 'A', '.'],
            ['b', 'B', '?'],
        ],
        'xbox layer 0 glyphs'
    );
    keymap.setShift(true);
    assertDeepEqual(keymap.getButtonBinding('y', 5), {
        button: 'y',
        glyph: 'Y',
        label: '~',
        emitChar: '~',
        keyName: null,
        shiftedOnly: false,
        visible: true,
        exactUnshifted: false,
    }, 'xbox layer 5 shifted y binding');
    keymap.setShift(false);

    keymap.setButtonStyle('playstation');
    assertEqual(keymap.getButtonStyle(), 'playstation', 'restored to playstation');
    assertDeepEqual(
        keymap.getFaceButtonBindings(0).map((b) => b.glyph),
        ['△', '□', '✕', '○'],
        'restored playstation glyphs'
    );

    keymap.setButtonStyle('unknown');
    assertEqual(keymap.getButtonStyle(), 'playstation', 'unknown normalizes to playstation');
});

await runTest('accelerators: getConfigurableButtonsForStyle resolves PlayStation and Xbox descriptors', () => {
    assertEqual(GLOBAL_CONFIGURABLE_BUTTONS[0].glyph, '✕');
    assertEqual(GLOBAL_CONFIGURABLE_BUTTONS[4].glyph, 'L1');
    assertDeepEqual(
        GLOBAL_CONFIGURABLE_BUTTONS,
        getConfigurableButtonsForStyle('playstation'),
        'GLOBAL_CONFIGURABLE_BUTTONS matches playstation style descriptors'
    );

    assertDeepEqual(getConfigurableButtonsForStyle('xbox'), [
        { id: 'a', group: 'face', glyph: 'A', name: 'A (Bottom)', defaultAccel: 'space' },
        { id: 'b', group: 'face', glyph: 'B', name: 'B (Right)', defaultAccel: 'Escape' },
        { id: 'x', group: 'face', glyph: 'X', name: 'X (Left)', defaultAccel: 'Return' },
        { id: 'y', group: 'face', glyph: 'Y', name: 'Y (Top)', defaultAccel: 'BackSpace' },
        { id: 'l1', group: 'back', glyph: 'LB', name: 'Left Bumper (LB)', defaultAccel: '<Super>d' },
        { id: 'r1', group: 'back', glyph: 'RB', name: 'Right Bumper (RB)', defaultAccel: '' },
        { id: 'l2', group: 'back', glyph: 'LT', name: 'Left Trigger (LT)', defaultAccel: '' },
        { id: 'r2', group: 'back', glyph: 'RT', name: 'Right Trigger (RT)', defaultAccel: 'F5' },
    ]);

    assertDeepEqual(getConfigurableButtonsForStyle('playstation'), [
        { id: 'a', group: 'face', glyph: '✕', name: 'Cross (Bottom)', defaultAccel: 'space' },
        { id: 'b', group: 'face', glyph: '○', name: 'Circle (Right)', defaultAccel: 'Escape' },
        { id: 'x', group: 'face', glyph: '□', name: 'Square (Left)', defaultAccel: 'Return' },
        { id: 'y', group: 'face', glyph: '△', name: 'Triangle (Top)', defaultAccel: 'BackSpace' },
        { id: 'l1', group: 'back', glyph: 'L1', name: 'Left Bumper (L1)', defaultAccel: '<Super>d' },
        { id: 'r1', group: 'back', glyph: 'R1', name: 'Right Bumper (R1)', defaultAccel: '' },
        { id: 'l2', group: 'back', glyph: 'L2', name: 'Left Trigger (L2)', defaultAccel: '' },
        { id: 'r2', group: 'back', glyph: 'R2', name: 'Right Trigger (R2)', defaultAccel: 'F5' },
    ]);

    assertDeepEqual(
        getConfigurableButtonsForStyle('invalid'),
        getConfigurableButtonsForStyle('playstation'),
        'invalid style falls back to playstation'
    );
});

// ---------------------------------------------------------------------------
// Stage 6: EventEmitter, Single-Source-of-Truth & InputCoordinator tests
// ---------------------------------------------------------------------------

await runTest('EventEmitter: snapshot iteration, unsubscribe, _clearListeners, and subclassing', () => {
    const emitter = new EventEmitter();
    const calls = [];

    // Safe no-op emit when no listeners are registered
    emitter._emit('missing', { ok: true });

    let offB = null;
    const offA = emitter.on('ping', (p) => {
        calls.push(['A', p]);
        offB?.();
        // Adding a listener during _emit must not execute in the same emit snapshot
        emitter.on('ping', (p2) => calls.push(['C', p2]));
    });
    offB = emitter.on('ping', (p) => calls.push(['B', p]));
    emitter.on('other', (p) => calls.push(['OTHER', p]));

    emitter._emit('ping', 1);
    assertDeepEqual(calls, [['A', 1], ['B', 1]], 'snapshot iterates pre-existing listeners');

    // Idempotent unsubscribe + newly added C fires on next emit
    offA();
    offA();
    calls.length = 0;
    emitter._emit('ping', 2);
    assertDeepEqual(calls, [['C', 2]], 'unsubscribed A skipped and C invoked');

    // _clearListeners removes all events
    calls.length = 0;
    emitter._clearListeners();
    emitter._emit('ping', 3);
    emitter._emit('other', 3);
    assertDeepEqual(calls, [], 'all listeners cleared');

    // Subclasses share EventEmitter
    assert(new ActivationController() instanceof EventEmitter, 'ActivationController extends EventEmitter');
    assert(new DesktopKeysController() instanceof EventEmitter, 'DesktopKeysController extends EventEmitter');
    assert(new GamepadBackend() instanceof EventEmitter, 'GamepadBackend extends EventEmitter');
    assert(new SteamMonitor({ steamDir: '/tmp' }) instanceof EventEmitter, 'SteamMonitor extends EventEmitter');
    assert(new InputCoordinator() instanceof EventEmitter, 'InputCoordinator extends EventEmitter');
});

await runTest('Single-source-of-truth invariants across core modules', () => {
    assertEqual(
        FACE_BUTTON_GLYPHS,
        BUTTON_STYLES.playstation.faceGlyphs,
        'FACE_BUTTON_GLYPHS references BUTTON_STYLES.playstation.faceGlyphs'
    );
    assertEqual(
        DEFAULT_DESKTOP_DPAD,
        DPAD_KEY_MAP,
        'DEFAULT_DESKTOP_DPAD references DPAD_KEY_MAP'
    );
    assertDeepEqual(
        DEFAULT_DESKTOP_BUTTONS,
        buildDesktopButtonMap(DEFAULT_GLOBAL_ACCELS),
        'DEFAULT_DESKTOP_BUTTONS derived from buildDesktopButtonMap(DEFAULT_GLOBAL_ACCELS)'
    );
    assert(Object.isFrozen(DEFAULT_DESKTOP_BUTTONS), 'DEFAULT_DESKTOP_BUTTONS is frozen');
    for (const keys of Object.values(DEFAULT_DESKTOP_BUTTONS))
        assert(Object.isFrozen(keys), 'DEFAULT_DESKTOP_BUTTONS key arrays are frozen');
    assertDeepEqual(
        GLOBAL_CONFIGURABLE_BUTTONS,
        getConfigurableButtonsForStyle('playstation'),
        'GLOBAL_CONFIGURABLE_BUTTONS matches playstation descriptors'
    );
});

function createFocusGrabMock(options = {}) {
    let acquireResult = options.acquireResult ?? true;
    let replaying = Boolean(options.replaying ?? false);
    const calls = [];

    return {
        calls,
        setAcquireResult(result) {
            acquireResult = Boolean(result);
        },
        setReplaying(value) {
            replaying = Boolean(value);
        },
        isReplaying() {
            return replaying;
        },
        acquire() {
            calls.push(['acquire']);
            return acquireResult;
        },
        releaseAndReplay(payload) {
            calls.push(['releaseAndReplay', payload]);
        },
        cancelReplay() {
            calls.push(['cancelReplay']);
        },
    };
}

function createOverlayMock(overrides = {}) {
    let visible = Boolean(overrides.initialVisible ?? false);
    return {
        isVisible: () => visible,
        show() {
            visible = true;
        },
        hide() {
            visible = false;
        },
        updateState() {},
        flashEmitted() {},
        flashButton() {},
        flashAction() {},
        setShowTypedOutput() {},
        setTypedText() {},
        setCompositionMode() {},
        setCompositionDisplay() {},
        setButtonStyle() {},
        ...overrides,
    };
}

function createCoordinatorHarness(options = {}) {
    const timer = options.timer ?? createFakeTimer();
    const emitted = [];
    const scrolls = [];
    const overlayLog = {
        visible: Boolean(options.initialVisible),
        showTypedOutput: null,
        typedTexts: [],
        compositionMode: false,
        compositionModes: [],
        compositionDisplays: [],
        buttonStyles: [],
        flashes: [],
        states: [],
    };

    const emitter = options.emitter ?? {
        emitChar(ch, opts) {
            emitted.push(['char', ch, opts ?? {}]);
        },
        emitNamedKey(keyName, opts) {
            emitted.push(['named', keyName, opts ?? {}]);
        },
        setModifierPressed(modifier, pressed) {
            emitted.push(['mod', modifier, pressed]);
        },
        releaseAllKeys() {
            emitted.push(['releaseAllKeys']);
        },
        releaseAllModifiers() {
            emitted.push(['releaseAllModifiers']);
        },
        keyDown(keyName) {
            emitted.push(['keyDown', keyName]);
        },
        keyUp(keyName) {
            emitted.push(['keyUp', keyName]);
        },
    };

    const pointerEmitter = {
        scrollVertical(direction) {
            scrolls.push(direction);
        },
    };

    const keymap = options.keymap ?? new Keymap();
    const typedBuffer = options.typedBuffer ?? new TypedOutputBuffer();
    const focusGrab = options.focusGrab ?? null;

    const overlay = createOverlayMock({
        isVisible: () => overlayLog.visible,
        show() {
            overlayLog.visible = true;
        },
        hide() {
            overlayLog.visible = false;
        },
        updateState(state) {
            overlayLog.states.push(state);
        },
        flashEmitted(layer1, layer2) {
            overlayLog.flashes.push(['symbol', layer1, layer2]);
        },
        flashButton(button, label) {
            overlayLog.flashes.push(['button', button, label]);
        },
        flashAction(keyName) {
            overlayLog.flashes.push(['action', keyName]);
        },
        setShowTypedOutput(show) {
            overlayLog.showTypedOutput = show;
        },
        setTypedText(text) {
            overlayLog.typedTexts.push(text);
        },
        setCompositionMode(active) {
            overlayLog.compositionMode = Boolean(active);
            overlayLog.compositionModes.push(Boolean(active));
        },
        setCompositionDisplay(parts) {
            overlayLog.compositionDisplays.push(parts);
        },
        setButtonStyle(style) {
            overlayLog.buttonStyles.push(style);
            if (!options.skipOverlayKeymapForward)
                keymap.setButtonStyle(style);
        },
    });

    const coordinator = new InputCoordinator({
        timer,
        keymap,
        typedBuffer,
        emitter,
        pointerEmitter,
        overlay,
        focusGrab,
        ...options.coordinatorOptions,
    });

    return {
        timer,
        emitted,
        scrolls,
        overlayLog,
        keymap,
        typedBuffer,
        overlay,
        focusGrab,
        coordinator,
    };
}

await runTest('InputCoordinator: Shift+letter, Shift+1 exactUnshifted, Ctrl rules, Layer 0 dot, Layer 5 `/~', async () => {
    const { coordinator, emitted, overlayLog, typedBuffer } = createCoordinatorHarness({
        initialVisible: true,
    });

    const sectorAngles = [-90, -30, 30, 90, 150, -150];
    const [l0x, l0y] = vectorForClockDeg(sectorAngles[0], 0.8); // Sector 0: A-F
    const [l4x, l4y] = vectorForClockDeg(sectorAngles[4], 0.8); // Sector 4: YZ 0-3
    const [l5x, l5y] = vectorForClockDeg(sectorAngles[5], 0.8); // Sector 5: 4-9
    const [r0x, r0y] = vectorForClockDeg(sectorAngles[0], 0.8); // Right sector 0
    const [r3x, r3y] = vectorForClockDeg(sectorAngles[3], 0.8); // Right sector 3 ('1' in sector 4)

    // 1. Shift + letter ('A')
    coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: true });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    assertDeepEqual(emitted, [
        ['mod', 'shift', true],
        ['char', 'A', { exactUnshifted: false }],
    ], 'Shift + letter A');
    assertEqual(typedBuffer.getText(), 'A');
    assertDeepEqual(overlayLog.flashes.slice(-1), [['symbol', 0, 0]]);

    // 2. Shift + '1' -> '\' with exactUnshifted: true
    emitted.length = 0;
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l4x, y: l4y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r3x, y: r3y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    assertDeepEqual(emitted, [
        ['char', '\\', { exactUnshifted: true }],
    ], 'Shift + 1 emits backslash with exactUnshifted');
    assertEqual(typedBuffer.getText(), 'A\\');

    // 3. Unshifted Layer 0 dot ('.') while Shift is held -> exactUnshifted: true
    emitted.length = 0;
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });
    assertDeepEqual(emitted, [
        ['char', '.', { exactUnshifted: true }],
    ], 'unshifted Layer 0 dot while Shift held uses exactUnshifted');
    assertEqual(typedBuffer.getText(), 'A\\.');
    assertDeepEqual(overlayLog.flashes.slice(-1), [['button', 'a', '.']]);

    // 4. Layer 5 Y ('`' / '~' alternation)
    emitted.length = 0;
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l5x, y: l5y });
    // Shift is still held -> '~' without exactUnshifted
    coordinator.handleButton({ deviceId: 'pad1', name: 'y', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'y', pressed: false });
    // Release Shift -> '`' with exactUnshifted: true
    coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: false });
    coordinator.handleButton({ deviceId: 'pad1', name: 'y', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'y', pressed: false });
    assertDeepEqual(emitted, [
        ['char', '~', { exactUnshifted: false }],
        ['mod', 'shift', false],
        ['char', '`', { exactUnshifted: true }],
    ], 'Layer 5 Y alternates between ~ and `');
    assertEqual(typedBuffer.getText(), 'A\\.~`');

    // 5. Ctrl modifier hides shifted punctuation and suppresses TypedOutputBuffer
    emitted.length = 0;
    overlayLog.flashes.length = 0;
    coordinator.handleButton({ deviceId: 'pad1', name: 'r2', pressed: true });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    // Shifted-only '!' on Y is ignored under Ctrl
    coordinator.handleButton({ deviceId: 'pad1', name: 'y', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'y', pressed: false });
    assertDeepEqual(overlayLog.flashes, [], 'hidden shiftedOnly button does not flash');
    // Unshifted '.' on A emits without exactUnshifted and does not append to TypedOutputBuffer
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });
    // Digit '1' under Ctrl resolves to '1' and does not append to TypedOutputBuffer
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l4x, y: l4y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r3x, y: r3y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    // Ctrl + Shift + Layer 5 Y resolves to '`' (non-shift suppresses shift variant) without buffering
    coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: true });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l5x, y: l5y });
    coordinator.handleButton({ deviceId: 'pad1', name: 'y', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'y', pressed: false });
    assertDeepEqual(emitted, [
        ['mod', 'control', true],
        ['char', '.', { exactUnshifted: false }],
        ['char', '1', { exactUnshifted: false }],
        ['mod', 'shift', true],
        ['char', '`', { exactUnshifted: false }],
    ], 'Ctrl suppresses shifted punctuation and shift variant');
    assertEqual(typedBuffer.getText(), 'A\\.~`', 'TypedOutputBuffer unchanged while Ctrl held');

    // Also verify real ClutterKeyboardEmitter lifts Shift_L around '\' and '.' when Shift held
    const repo = GIRepository.Repository.dup_default
        ? GIRepository.Repository.dup_default()
        : GIRepository.Repository.get_default();
    if (GLib.file_test('/usr/lib/mutter-51', GLib.FileTest.IS_DIR)) {
        repo.prepend_search_path('/usr/lib/mutter-51');
        repo.prepend_library_path('/usr/lib/mutter-51');
    }
    const { default: Clutter } = await import('gi://Clutter');
    const { ClutterKeyboardEmitter } = await import('../src/output/keyboardEmitter.js');
    const keyEvents = [];
    const realEmitter = new ClutterKeyboardEmitter({
        createVirtualDevice: () => ({
            notify_keyval(_timeUs, keyval, state) {
                keyEvents.push([keyval, state]);
            },
            run_dispose() {},
        }),
    });
    const realHarness = createCoordinatorHarness({
        initialVisible: true,
        emitter: realEmitter,
    });
    realHarness.coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: true });
    realHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l4x, y: l4y });
    realHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r3x, y: r3y });
    realHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    realHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    realHarness.coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    realHarness.coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });
    assertDeepEqual(keyEvents, [
        [Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED],
        [Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED],
        [Clutter.KEY_backslash, Clutter.KeyState.PRESSED],
        [Clutter.KEY_backslash, Clutter.KeyState.RELEASED],
        [Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED],
        [Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED],
        [Clutter.KEY_period, Clutter.KeyState.PRESSED],
        [Clutter.KEY_period, Clutter.KeyState.RELEASED],
        [Clutter.KEY_Shift_L, Clutter.KeyState.PRESSED],
    ], 'ClutterKeyboardEmitter lifts Shift_L around exactUnshifted \\ and .');
    realEmitter.destroy();
    coordinator.destroy();
    realHarness.coordinator.destroy();
});

await runTest('InputCoordinator: Global Keys routing when hidden & Guide+A toggle without leaking A', () => {
    const { coordinator, timer, emitted, scrolls, overlayLog, typedBuffer } =
        createCoordinatorHarness({ initialVisible: false });
    const toggledEvents = [];
    coordinator.on('overlay-toggled', (e) => toggledEvents.push(e));

    // Overlay closed -> routes buttons and right stick scroll to DesktopKeysController
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0.9 });
    timer.advance(100);
    assertDeepEqual(emitted, [
        ['keyDown', 'space'],
        ['keyUp', 'space'],
    ], 'hidden overlay routes A to DesktopKeys');
    assertDeepEqual(scrolls, ['down', 'down'], 'hidden overlay routes right stick to scroll');

    // Guide + A toggles overlay on, stops desktop scroll, and swallows A release
    emitted.length = 0;
    scrolls.length = 0;
    coordinator.handleButton({ deviceId: 'pad1', name: 'guide', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    assertEqual(overlayLog.visible, true, 'overlay opened by Guide+A');
    assertDeepEqual(toggledEvents, [{ visible: true }]);
    timer.advance(300);
    assertDeepEqual(scrolls, [], 'scroll stopped once overlay opened');

    coordinator.handleButton({ deviceId: 'pad1', name: 'guide', pressed: false });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });
    assertDeepEqual(emitted, [], 'Guide+A chord does not leak space into OSK or desktop');

    // Subsequent A press while overlay is open types Space via OSK
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });
    assertDeepEqual(emitted, [['named', 'space', { exactUnshifted: false }]]);
    assertEqual(typedBuffer.getText(), ' ');

    // Hold Shift and toggle overlay closed via Guide+A -> resets ActivationController & clears buffer
    emitted.length = 0;
    coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'guide', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'guide', pressed: false });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });
    assertEqual(overlayLog.visible, false);
    assertDeepEqual(toggledEvents, [{ visible: true }, { visible: false }]);
    assertEqual(typedBuffer.getText(), '', 'closing overlay clears TypedOutputBuffer');
    assertEqual(overlayLog.typedTexts.at(-1), '', 'closing overlay clears overlay typed text');
    assertDeepEqual(emitted, [
        ['mod', 'shift', true],
        ['mod', 'shift', false],
    ], 'closing overlay resets held modifiers');

    // DesktopKeys works again once closed
    emitted.length = 0;
    coordinator.handleButton({ deviceId: 'pad1', name: 'b', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'b', pressed: false });
    assertDeepEqual(emitted, [['keyDown', 'Escape'], ['keyUp', 'Escape']]);
    coordinator.destroy();
});

await runTest('InputCoordinator: restricted mode, Steam pause/resume, active device, and resetSessionState', () => {
    const { coordinator, emitted, scrolls, overlayLog, typedBuffer, keymap } =
        createCoordinatorHarness({ initialVisible: true });
    const toggledEvents = [];
    const deviceEvents = [];
    coordinator.on('overlay-toggled', (e) => toggledEvents.push(e));
    coordinator.on('active-device-changed', (e) => deviceEvents.push(e));

    // Type a character while unrestricted
    const [l0x, l0y] = vectorForClockDeg(-90, 0.8);
    const [r0x, r0y] = vectorForClockDeg(-90, 0.8);
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    assertEqual(typedBuffer.getText(), 'a');
    assertEqual(coordinator.getActiveDeviceId(), 'pad1');
    assertDeepEqual(deviceEvents, [{ activeDeviceId: 'pad1' }]);

    // Restricted mode hides/clears typed preview and keeps Global Keys paused even when closed
    coordinator.setRestricted(true);
    assertEqual(overlayLog.showTypedOutput, false);
    assertEqual(typedBuffer.getText(), '', 'restricted mode clears typedBuffer');
    assertEqual(overlayLog.typedTexts.at(-1), '', 'restricted mode clears overlay text');

    // Typing on open overlay still emits chars while restricted, without buffering
    emitted.length = 0;
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    assertDeepEqual(emitted, [['char', 'a', { exactUnshifted: false }]]);
    assertEqual(typedBuffer.getText(), '', 'restricted mode does not record password chars');

    // Closing overlay while restricted keeps Global Keys paused
    emitted.length = 0;
    coordinator.toggleOverlay();
    assertEqual(overlayLog.visible, false);
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0.9 });
    assertDeepEqual(emitted, [], 'Global Keys paused in restricted mode');
    assertDeepEqual(scrolls, [], 'Global Keys scroll paused in restricted mode');

    // Unrestricted resumes Global Keys and re-enables typed output preview
    coordinator.setRestricted(false);
    assertEqual(overlayLog.showTypedOutput, true);
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    assertDeepEqual(emitted, [['keyDown', 'space']], 'Global Keys active after leaving restricted mode');

    // Steam pause releases held key and pauses, then resumes when Steam exits or setting toggled
    emitted.length = 0;
    coordinator.setSteamRunning(true);
    assertDeepEqual(emitted, [['keyUp', 'space']], 'Steam running releases held desktop keys');
    emitted.length = 0;
    coordinator.handleButton({ deviceId: 'pad1', name: 'x', pressed: true });
    assertDeepEqual(emitted, [], 'buttons ignored while Steam paused');

    coordinator.setDisableDesktopKeysOnSteam(false);
    coordinator.handleButton({ deviceId: 'pad1', name: 'x', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'x', pressed: false });
    assertDeepEqual(emitted, [['keyDown', 'Return'], ['keyUp', 'Return']], 'disabling Steam check resumes');

    coordinator.setDisableDesktopKeysOnSteam(true);
    emitted.length = 0;
    coordinator.handleButton({ deviceId: 'pad1', name: 'x', pressed: true });
    assertDeepEqual(emitted, [], 're-enabling Steam check pauses again while Steam runs');

    coordinator.setSteamRunning(false);
    coordinator.handleButton({ deviceId: 'pad1', name: 'x', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'x', pressed: false });
    assertDeepEqual(emitted, [['keyDown', 'Return'], ['keyUp', 'Return']], 'Steam exit resumes Global Keys');

    coordinator.setDesktopKeysEnabled(false);
    emitted.length = 0;
    coordinator.handleButton({ deviceId: 'pad1', name: 'x', pressed: true });
    assertDeepEqual(emitted, [], 'desktopKeysEnabled=false pauses Global Keys');
    coordinator.setDesktopKeysEnabled(true);

    // Active device switching & disconnect reset
    coordinator.handleButton({ deviceId: 'pad2', name: 'a', pressed: true });
    assertEqual(coordinator.getActiveDeviceId(), 'pad2');
    assertDeepEqual(deviceEvents.slice(-1), [{ activeDeviceId: 'pad2' }]);

    // Disconnecting non-active pad1 resets held keys/modifiers while keeping pad2 active
    emitted.length = 0;
    coordinator.handleDeviceDisconnected({ id: 'pad1' }, [{ id: 'pad2', name: 'Pad 2', hasSticks: true }]);
    assertEqual(coordinator.getActiveDeviceId(), 'pad2');
    assertDeepEqual(
        emitted,
        [['keyUp', 'space'], ['releaseAllKeys'], ['releaseAllModifiers']],
        'non-active disconnect releases held desktop keys and modifiers'
    );

    // Hold a key on active pad2, then disconnect pad2 -> resets state and emits active-device-changed: null
    coordinator.handleButton({ deviceId: 'pad2', name: 'a', pressed: true });
    emitted.length = 0;
    coordinator.handleDeviceDisconnected({ id: 'pad2' }, [{ id: 'pad3', name: 'Pad 3', hasSticks: true }]);
    assertEqual(coordinator.getActiveDeviceId(), null);
    assertDeepEqual(deviceEvents.slice(-1), [{ activeDeviceId: null }]);
    assertDeepEqual(
        emitted,
        [['keyUp', 'space'], ['releaseAllKeys'], ['releaseAllModifiers']],
        'active disconnect releases held desktop keys and modifiers'
    );

    // Disconnecting again when activeDeviceId is already null does NOT emit redundant active-device-changed: null
    const countBeforeRedundantDisconnect = deviceEvents.length;
    coordinator.handleDeviceDisconnected({ id: 'pad3' }, []);
    assertEqual(coordinator.getActiveDeviceId(), null);
    assertEqual(
        deviceEvents.length,
        countBeforeRedundantDisconnect,
        'no redundant active-device-changed when activeDeviceId already null'
    );

    // Global button accel updates & button style propagation (including ordering & fallback)
    coordinator.setGlobalButtonAccels({ a: '<Primary>k' });
    emitted.length = 0;
    coordinator.handleButton({ deviceId: 'pad3', name: 'a', pressed: true });
    coordinator.handleButton({ deviceId: 'pad3', name: 'a', pressed: false });
    assertDeepEqual(emitted, [
        ['keyDown', 'Control_L'],
        ['keyDown', 'k'],
        ['keyUp', 'k'],
        ['keyUp', 'Control_L'],
    ]);

    coordinator.setButtonStyle('xbox');
    assertEqual(keymap.getButtonStyle(), 'xbox');
    assertEqual(overlayLog.buttonStyles.at(-1), 'xbox');

    // Verify keymap.getButtonStyle() is updated BEFORE overlay.setButtonStyle() is invoked
    let styleSeenByOverlay = null;
    const orderKeymap = new Keymap();
    const orderCoord = new InputCoordinator({
        keymap: orderKeymap,
        overlay: createOverlayMock({
            setButtonStyle: (style) => {
                styleSeenByOverlay = orderKeymap.getButtonStyle();
                assertEqual(styleSeenByOverlay, style, 'keymap style updated before overlay.setButtonStyle');
            },
        }),
    });
    const orderDeviceEvents = [];
    orderCoord.on('active-device-changed', (e) => orderDeviceEvents.push(e));
    orderCoord.handleDeviceDisconnected({ id: 'never-active' }, []);
    assertDeepEqual(orderDeviceEvents, [], 'disconnect with initial null activeDeviceId emits nothing');
    orderCoord.setButtonStyle('xbox');
    assertEqual(styleSeenByOverlay, 'xbox');
    orderCoord.destroy();

    const fallbackHarness = createCoordinatorHarness({ skipOverlayKeymapForward: true });
    fallbackHarness.coordinator.setButtonStyle('xbox');
    assertEqual(fallbackHarness.keymap.getButtonStyle(), 'xbox', 'sets keymap style even if overlay does not');
    fallbackHarness.coordinator.destroy();

    // resetSessionState closes open overlay, releases keys/modifiers, clears preview
    coordinator.toggleOverlay();
    assertEqual(overlayLog.visible, true);
    coordinator.handleButton({ deviceId: 'pad3', name: 'l2', pressed: true });
    coordinator.handleStick({ deviceId: 'pad3', stick: 'left', x: l0x, y: l0y });
    coordinator.handleStick({ deviceId: 'pad3', stick: 'right', x: r0x, y: r0y });
    coordinator.handleStick({ deviceId: 'pad3', stick: 'right', x: 0, y: 0 });
    assertEqual(typedBuffer.getText(), 'A');

    emitted.length = 0;
    toggledEvents.length = 0;
    coordinator.resetSessionState();
    assertEqual(overlayLog.visible, false, 'resetSessionState hides visible overlay');
    assertDeepEqual(toggledEvents, [{ visible: false }], 'resetSessionState emits overlay-toggled');
    assertEqual(typedBuffer.getText(), '', 'resetSessionState clears typedBuffer');
    assertEqual(overlayLog.typedTexts.at(-1), '', 'resetSessionState clears overlay typed text');
    assertDeepEqual(emitted, [
        ['mod', 'shift', false],
        ['releaseAllKeys'],
        ['releaseAllModifiers'],
    ], 'resetSessionState releases modifiers and keys');

    // destroy() resets and ignores subsequent operations cleanly
    coordinator.destroy();
    coordinator.destroy();
    emitted.length = 0;
    coordinator.handleButton({ deviceId: 'pad3', name: 'a', pressed: true });
    coordinator.toggleOverlay();
    coordinator.setRestricted(false);
    assertDeepEqual(emitted, [], 'post-destroy calls are safe no-ops');
});

// ---------------------------------------------------------------------------
// Stage 7: CompositionBuffer, delivery-mode metadata & Grab & Replay tests
// ---------------------------------------------------------------------------

await runTest('compositionBuffer: INPUT_DELIVERY_MODES, INPUT_DELIVERY_MODE_META, and normalizeInputDeliveryMode', () => {
    assert(Object.isFrozen(INPUT_DELIVERY_MODES), 'INPUT_DELIVERY_MODES is frozen');
    assertDeepEqual(
        INPUT_DELIVERY_MODES,
        ['live', 'grab-and-replay', 'auto-steam'],
        'INPUT_DELIVERY_MODES order and values'
    );

    assert(Object.isFrozen(INPUT_DELIVERY_MODE_META), 'INPUT_DELIVERY_MODE_META is frozen');
    assertDeepEqual(
        Object.keys(INPUT_DELIVERY_MODE_META),
        [...INPUT_DELIVERY_MODES],
        'INPUT_DELIVERY_MODE_META keys match INPUT_DELIVERY_MODES'
    );
    for (const mode of INPUT_DELIVERY_MODES) {
        const meta = INPUT_DELIVERY_MODE_META[mode];
        assert(Object.isFrozen(meta), `INPUT_DELIVERY_MODE_META[${mode}] is frozen`);
        assertEqual(meta.id, mode, `meta.id for ${mode}`);
        assert(typeof meta.description === 'string' && meta.description.length > 0, `meta.description for ${mode}`);
    }

    assertEqual(INPUT_DELIVERY_MODE_META.live.label, 'Input Live');
    assertEqual(INPUT_DELIVERY_MODE_META['grab-and-replay'].label, 'Input Grab and Replay');
    assertEqual(INPUT_DELIVERY_MODE_META['auto-steam'].label, 'Live + Grab and Replay for Steam');

    assertEqual(normalizeInputDeliveryMode('live'), 'live');
    assertEqual(normalizeInputDeliveryMode('grab-and-replay'), 'grab-and-replay');
    assertEqual(normalizeInputDeliveryMode('auto-steam'), 'auto-steam');

    for (const invalid of ['unknown', 'Live', 'grab', '', null, undefined, 42, {}, 'toString']) {
        assertEqual(
            normalizeInputDeliveryMode(invalid),
            'auto-steam',
            `normalizeInputDeliveryMode(${String(invalid)}) falls back to auto-steam`
        );
    }
});

await runTest('CompositionBuffer: Unicode editing, tabs, cursor navigation, word deletion, maxLength cap, and clear', () => {
    const buf = new CompositionBuffer();
    assertEqual(buf.getText(), '');
    assertEqual(buf.getCursor(), 0);
    assertEqual(buf.getLength(), 0);
    assertDeepEqual(buf.getDisplayParts(), { before: '', after: '' });

    // Empty / non-string insert and boundary edits/moves are clean no-ops
    assertEqual(buf.insertText(''), false);
    assertEqual(buf.insertText(null), false);
    assertEqual(buf.insertChar(''), false);
    assertEqual(buf.backspace(), false);
    assertEqual(buf.deleteForward(), false);
    assertEqual(buf.deleteWordBackward(), false);
    assertEqual(buf.moveLeft(), false);
    assertEqual(buf.moveRight(), false);
    assertEqual(buf.moveStart(), false);
    assertEqual(buf.moveEnd(), false);

    // insertText / insertChar including multi-byte Unicode and astral emoji
    assertEqual(buf.insertText('hi '), true);
    assertEqual(buf.insertChar('😀'), true);
    assertEqual(buf.insertChar('Ạ'), true);
    assertEqual(buf.insertTab(), true);
    assertEqual(buf.insertText('ok'), true);
    assertEqual(buf.getText(), 'hi 😀Ạ\tok');
    assertEqual(buf.getLength(), 8, 'Unicode code point count');
    assertEqual(buf.getCursor(), 8);
    assertDeepEqual(buf.getDisplayParts(), { before: 'hi 😀Ạ⇥ok', after: '' }, 'tab rendered as ⇥');

    // Cursor navigation + mid-string insert
    assertEqual(buf.moveEnd(), false, 'moveEnd at end is no-op');
    assertEqual(buf.moveLeft(), true);
    assertEqual(buf.moveLeft(), true);
    assertEqual(buf.getCursor(), 6);
    assertDeepEqual(buf.getDisplayParts(), { before: 'hi 😀Ạ⇥', after: 'ok' });

    assertEqual(buf.moveLeft(), true);
    assertDeepEqual(buf.getDisplayParts(), { before: 'hi 😀Ạ', after: '⇥ok' }, 'cursor before tab');

    assertEqual(buf.insertText('🚀'), true);
    assertEqual(buf.getText(), 'hi 😀Ạ🚀\tok');
    assertEqual(buf.getCursor(), 6);
    assertDeepEqual(buf.getDisplayParts(), { before: 'hi 😀Ạ🚀', after: '⇥ok' });

    // moveStart / moveRight / moveEnd
    assertEqual(buf.moveStart(), true);
    assertEqual(buf.getCursor(), 0);
    assertEqual(buf.moveStart(), false, 'moveStart at 0 is no-op');
    assertEqual(buf.moveLeft(), false, 'moveLeft at 0 is no-op');
    assertDeepEqual(buf.getDisplayParts(), { before: '', after: 'hi 😀Ạ🚀⇥ok' });

    assertEqual(buf.moveRight(), true);
    assertEqual(buf.moveRight(), true);
    assertEqual(buf.getCursor(), 2);
    assertDeepEqual(buf.getDisplayParts(), { before: 'hi', after: ' 😀Ạ🚀⇥ok' });

    // deleteForward deletes code point at cursor (space, then astral emoji)
    assertEqual(buf.deleteForward(), true);
    assertEqual(buf.getText(), 'hi😀Ạ🚀\tok');
    assertEqual(buf.deleteForward(), true);
    assertEqual(buf.getText(), 'hiẠ🚀\tok', 'astral emoji deleted cleanly by deleteForward');
    assertEqual(buf.getCursor(), 2);

    // backspace deletes code point before cursor
    assertEqual(buf.moveRight(), true); // past 'Ạ'
    assertEqual(buf.moveRight(), true); // past '🚀'
    assertEqual(buf.backspace(), true); // removes '🚀'
    assertEqual(buf.getText(), 'hiẠ\tok', 'astral emoji deleted cleanly by backspace');
    assertEqual(buf.getCursor(), 3);

    // moveEnd + deleteForward no-op at end
    assertEqual(buf.moveEnd(), true);
    assertEqual(buf.getCursor(), buf.getLength());
    assertEqual(buf.deleteForward(), false);

    // deleteWordBackward: spaces + word, mid-string, start-of-buffer no-op
    buf.clear();
    assertEqual(buf.getText(), '');
    assertEqual(buf.getCursor(), 0);
    assertEqual(buf.getLength(), 0);
    assertDeepEqual(buf.getDisplayParts(), { before: '', after: '' });

    buf.insertText('alpha beta   ');
    assertEqual(buf.deleteWordBackward(), true);
    assertEqual(buf.getText(), 'alpha ', 'trailing spaces + word removed');
    assertEqual(buf.getCursor(), 6);

    assertEqual(buf.deleteWordBackward(), true);
    assertEqual(buf.getText(), '', 'second word and trailing space removed');
    assertEqual(buf.deleteWordBackward(), false, 'start-of-buffer no-op');

    // Mid-string deleteWordBackward preserves text after cursor and treats tab as whitespace
    buf.insertText('one two\t three');
    for (let i = 0; i < 5; i++)
        buf.moveLeft(); // before 'three'
    assertDeepEqual(buf.getDisplayParts(), { before: 'one two⇥ ', after: 'three' });
    assertEqual(buf.deleteWordBackward(), true);
    assertEqual(buf.getText(), 'one three');
    assertDeepEqual(buf.getDisplayParts(), { before: 'one ', after: 'three' });

    // Whitespace-only deleteWordBackward clears spaces
    buf.clear();
    buf.insertText('   \t');
    assertEqual(buf.deleteWordBackward(), true);
    assertEqual(buf.getText(), '');
    assertEqual(buf.getCursor(), 0);

    // maxLength cap stops cleanly without dropping front characters
    const capped = new CompositionBuffer({ maxLength: 5 });
    assertEqual(capped.insertText('ab😀'), true); // 3 code points
    assertEqual(capped.getText(), 'ab😀');
    assertEqual(capped.insertText('cdef'), true); // truncates to remaining 2 ('cd')
    assertEqual(capped.getText(), 'ab😀cd', 'capped cleanly without dropping front');
    assertEqual(capped.getLength(), 5);
    assertEqual(capped.getCursor(), 5);
    assertEqual(capped.insertChar('z'), false, 'insertChar rejected at maxLength');
    assertEqual(capped.insertTab(), false, 'insertTab rejected at maxLength');
    assertEqual(capped.insertText('xyz'), false, 'insertText rejected at maxLength');
    assertEqual(capped.getText(), 'ab😀cd', 'front text intact after rejected inserts');

    // clear() empties capped buffer and allows inserting again
    capped.clear();
    assertEqual(capped.getText(), '');
    assertEqual(capped.getLength(), 0);
    assertEqual(capped.getCursor(), 0);
    assertEqual(capped.insertText('12345'), true);
    assertEqual(capped.getText(), '12345');
});

await runTest('InputCoordinator Grab & Replay: mode resolution for live, auto-steam, grab-and-replay, and restricted', () => {
    const [l0x, l0y] = vectorForClockDeg(-90, 0.8);
    const [r0x, r0y] = vectorForClockDeg(-90, 0.8);

    // 1. 'live' stays live even when steamRunning = true (never calls focusGrab.acquire())
    const liveGrab = createFocusGrabMock();
    const liveHarness = createCoordinatorHarness({
        focusGrab: liveGrab,
        coordinatorOptions: {
            inputDeliveryMode: 'live',
            steamRunning: true,
        },
    });
    assertEqual(liveHarness.coordinator.getInputDeliveryMode(), 'live');
    assertEqual(liveHarness.coordinator.getActiveDeliveryMode(), 'live');

    liveHarness.coordinator.toggleOverlay();
    assertEqual(liveHarness.overlayLog.visible, true);
    assertEqual(liveHarness.coordinator.getActiveDeliveryMode(), 'live');
    assertEqual(liveHarness.overlayLog.compositionMode, false);
    assertDeepEqual(liveGrab.calls, [['cancelReplay']], 'live mode never calls acquire()');

    liveHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    liveHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
    liveHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    assertDeepEqual(liveHarness.emitted, [['char', 'a', { exactUnshifted: false }]]);
    liveHarness.coordinator.toggleOverlay();
    assertDeepEqual(liveGrab.calls, [['cancelReplay']], 'closing live session never calls releaseAndReplay()');
    liveHarness.coordinator.destroy();

    // 2. 'auto-steam' stays live when steamRunning = false, switches to 'grab' when steamRunning = true
    const autoGrab = createFocusGrabMock();
    const autoHarness = createCoordinatorHarness({
        focusGrab: autoGrab,
        coordinatorOptions: {
            inputDeliveryMode: 'auto-steam',
            steamRunning: false,
        },
    });
    assertEqual(autoHarness.coordinator.getInputDeliveryMode(), 'auto-steam');

    autoHarness.coordinator.toggleOverlay();
    assertEqual(autoHarness.coordinator.getActiveDeliveryMode(), 'live');
    assertEqual(autoHarness.overlayLog.compositionMode, false);
    assertDeepEqual(autoGrab.calls, [['cancelReplay']], 'auto-steam without Steam does not call acquire()');
    autoHarness.coordinator.toggleOverlay();

    autoGrab.calls.length = 0;
    autoHarness.coordinator.setSteamRunning(true);
    autoHarness.coordinator.toggleOverlay();
    assertEqual(autoHarness.coordinator.getActiveDeliveryMode(), 'grab');
    assertEqual(autoHarness.overlayLog.compositionMode, true);
    assertDeepEqual(autoGrab.calls, [['acquire']], 'auto-steam with Steam acquires grab without prior cancelReplay');
    assertDeepEqual(autoHarness.overlayLog.compositionDisplays.at(-1), { before: '', after: '' });
    autoHarness.coordinator.destroy();

    // 3. 'grab-and-replay' grabs even when steamRunning = false, and falls back to 'live' when acquire() returns false
    const grabMock = createFocusGrabMock({ acquireResult: true });
    const grabHarness = createCoordinatorHarness({
        focusGrab: grabMock,
        coordinatorOptions: {
            inputDeliveryMode: 'grab-and-replay',
            steamRunning: false,
        },
    });
    assertEqual(grabHarness.coordinator.getInputDeliveryMode(), 'grab-and-replay');
    grabHarness.coordinator.toggleOverlay();
    assertEqual(grabHarness.coordinator.getActiveDeliveryMode(), 'grab');
    assertEqual(grabHarness.overlayLog.compositionMode, true);
    assertDeepEqual(grabMock.calls, [['acquire']]);
    grabHarness.coordinator.toggleOverlay({ commit: false });

    // acquire() returns false -> clean fallback to 'live' and cancels any pending replay
    grabMock.calls.length = 0;
    grabMock.setAcquireResult(false);
    grabHarness.emitted.length = 0;
    grabHarness.coordinator.toggleOverlay();
    assertEqual(grabHarness.overlayLog.visible, true);
    assertEqual(grabHarness.coordinator.getActiveDeliveryMode(), 'live', 'fallback to live on failed acquire');
    assertEqual(grabHarness.overlayLog.compositionMode, false);
    assertDeepEqual(grabMock.calls, [['acquire'], ['cancelReplay']]);

    grabHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    grabHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
    grabHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    assertDeepEqual(grabHarness.emitted, [['char', 'a', { exactUnshifted: false }]], 'fallback live emits directly');

    grabMock.calls.length = 0;
    grabHarness.coordinator.toggleOverlay();
    assertDeepEqual(grabMock.calls, [], 'closing fallback live session does not call releaseAndReplay()');

    // setInputDeliveryMode normalizes unknown values to 'auto-steam'
    grabHarness.coordinator.setInputDeliveryMode('invalid-mode');
    assertEqual(grabHarness.coordinator.getInputDeliveryMode(), 'auto-steam');
    grabHarness.coordinator.destroy();

    // 4. Restricted mode ALWAYS forces 'live' even in 'grab-and-replay' (never calls acquire())
    const restrictedGrab = createFocusGrabMock({ acquireResult: true });
    const restrictedHarness = createCoordinatorHarness({
        focusGrab: restrictedGrab,
        coordinatorOptions: {
            inputDeliveryMode: 'grab-and-replay',
            steamRunning: true,
            restricted: true,
        },
    });
    restrictedHarness.coordinator.toggleOverlay();
    assertEqual(restrictedHarness.overlayLog.visible, true);
    assertEqual(restrictedHarness.coordinator.getActiveDeliveryMode(), 'live');
    assertEqual(restrictedHarness.overlayLog.compositionMode, false);
    assertDeepEqual(
        restrictedGrab.calls,
        [['cancelReplay']],
        'restricted mode never calls focusGrab.acquire()'
    );
    restrictedHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    restrictedHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
    restrictedHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    assertDeepEqual(
        restrictedHarness.emitted,
        [['char', 'a', { exactUnshifted: false }]],
        'restricted mode types live'
    );
    restrictedHarness.coordinator.destroy();
});

await runTest('InputCoordinator Grab & Replay: local editing, Shift, modifier suppression, Ctrl+BackSpace, and emitter isolation', () => {
    const focusGrab = createFocusGrabMock({ acquireResult: true });
    const { coordinator, emitted, overlayLog } = createCoordinatorHarness({
        focusGrab,
        coordinatorOptions: {
            inputDeliveryMode: 'grab-and-replay',
        },
    });

    const sectorAngles = [-90, -30, 30, 90, 150, -150];
    const [l0x, l0y] = vectorForClockDeg(sectorAngles[0], 0.8); // A-F
    const [l4x, l4y] = vectorForClockDeg(sectorAngles[4], 0.8); // YZ 0-3
    const [l5x, l5y] = vectorForClockDeg(sectorAngles[5], 0.8); // 4-9
    const [r0x, r0y] = vectorForClockDeg(sectorAngles[0], 0.8); // index 0 ('a' in L0)
    const [r1x, r1y] = vectorForClockDeg(sectorAngles[1], 0.8); // index 1 ('b' in L0)
    const [r2x, r2y] = vectorForClockDeg(sectorAngles[2], 0.8); // index 2 ('c' in L0)
    const [r3x, r3y] = vectorForClockDeg(sectorAngles[3], 0.8); // index 3 ('d' in L0, '1' in L4)

    const pressRelease = (name) => {
        coordinator.handleButton({ deviceId: 'pad1', name, pressed: true });
        coordinator.handleButton({ deviceId: 'pad1', name, pressed: false });
    };
    const flick = (lx, ly, rx, ry) => {
        coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: lx, y: ly });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: rx, y: ry });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    };
    const releaseLeft = () => {
        coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: 0, y: 0 });
    };

    coordinator.toggleOverlay();
    assertEqual(coordinator.getActiveDeliveryMode(), 'grab');
    assertEqual(overlayLog.compositionMode, true);
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: '', after: '' });

    // 1. Shift modifies letters/numbers and Layer 5 `/~ locally WITHOUT calling emitter.setModifierPressed
    coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: true }); // Shift down
    flick(l0x, l0y, r0x, r0y); // 'A'
    flick(l4x, l4y, r3x, r3y); // Shift+1 -> '\'
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l5x, y: l5y });
    pressRelease('y'); // Layer 5 Shift+Y -> '~'
    coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: false }); // Shift up
    pressRelease('y'); // Layer 5 Y -> '`'
    assertDeepEqual(emitted, [], 'Shift and symbols produce zero emitter calls in grab mode');
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`', after: '' });

    // 2. Layered punctuation (Layer 0 '.' and '!') + Print (Layer 5 x) ignored
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    pressRelease('a'); // '.'
    pressRelease('y'); // '!'
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`.!', after: '' });

    overlayLog.flashes.length = 0;
    const displayCountBeforePrint = overlayLog.compositionDisplays.length;
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l5x, y: l5y });
    pressRelease('x'); // Print -> ignored in grab mode
    assertEqual(overlayLog.compositionDisplays.length, displayCountBeforePrint, 'Print leaves display unchanged');
    assertDeepEqual(overlayLog.flashes, [], 'Print does not flash in grab mode');

    // 3. Space (idle a), Tab (Layer 5 a), wheel word, BackSpace (idle y), Delete (Layer 5 b), D-pad navigation
    releaseLeft();
    pressRelease('a'); // space
    flick(l0x, l0y, r1x, r1y); // 'b'
    flick(l0x, l0y, r2x, r2y); // 'c'
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l5x, y: l5y });
    pressRelease('a'); // Tab
    releaseLeft();
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`.! bc⇥', after: '' });

    // D-pad Left / Right / Up / Down navigation + mid-string insert + Delete + BackSpace
    pressRelease('dpleft'); // before Tab
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`.! bc', after: '⇥' });
    assertDeepEqual(overlayLog.flashes.at(-1), ['action', 'Left']);

    pressRelease('dpleft'); // between 'b' and 'c'
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`.! b', after: 'c⇥' });

    flick(l0x, l0y, r3x, r3y); // insert 'd' -> 'A\~`.! bd|c⇥'
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`.! bd', after: 'c⇥' });

    // Delete (Layer 5 b) deletes 'c' at cursor
    coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l5x, y: l5y });
    pressRelease('b');
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`.! bd', after: '⇥' });

    // BackSpace (idle y) deletes 'd' before cursor
    releaseLeft();
    pressRelease('y');
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`.! b', after: '⇥' });

    // D-pad Right moves past Tab, Up moves to start, Down moves to end
    pressRelease('dpright');
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`.! b⇥', after: '' });
    assertDeepEqual(overlayLog.flashes.at(-1), ['action', 'Right']);

    pressRelease('dpup');
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: '', after: 'A\\~`.! b⇥' });
    assertDeepEqual(overlayLog.flashes.at(-1), ['action', 'Up']);

    pressRelease('dpdown');
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: 'A\\~`.! b⇥', after: '' });
    assertDeepEqual(overlayLog.flashes.at(-1), ['action', 'Down']);

    // 4. Non-Shift modifier shortcuts (Ctrl+c, Alt+a, Super+d) are suppressed (neither emitted nor inserted)
    const displayBeforeShortcuts = overlayLog.compositionDisplays.at(-1);
    overlayLog.flashes.length = 0;

    // Ctrl+c
    coordinator.handleButton({ deviceId: 'pad1', name: 'r2', pressed: true });
    flick(l0x, l0y, r2x, r2y);
    pressRelease('dpleft'); // D-pad under Ctrl also suppressed
    coordinator.handleButton({ deviceId: 'pad1', name: 'r2', pressed: false });

    // Alt+a
    coordinator.handleButton({ deviceId: 'pad1', name: 'l1', pressed: true });
    flick(l0x, l0y, r0x, r0y);
    releaseLeft();
    pressRelease('y'); // Alt+BackSpace suppressed
    coordinator.handleButton({ deviceId: 'pad1', name: 'l1', pressed: false });

    // Super+d
    coordinator.handleButton({ deviceId: 'pad1', name: 'r1', pressed: true });
    flick(l0x, l0y, r3x, r3y);
    releaseLeft();
    pressRelease('y'); // Super+BackSpace suppressed
    coordinator.handleButton({ deviceId: 'pad1', name: 'r1', pressed: false });

    assertDeepEqual(
        overlayLog.compositionDisplays.at(-1),
        displayBeforeShortcuts,
        'Ctrl+c, Alt+a, Super+d do not mutate buffer'
    );
    assertDeepEqual(overlayLog.flashes, [], 'suppressed shortcuts do not flash');

    // 5. Ctrl+BackSpace runs deleteWordBackward() and flashes button '⌫ word'
    coordinator.handleButton({ deviceId: 'pad1', name: 'r2', pressed: true }); // Ctrl down
    pressRelease('y'); // idle BackSpace -> deleteWordBackward() removes 'b\t'
    coordinator.handleButton({ deviceId: 'pad1', name: 'r2', pressed: false }); // Ctrl up

    assertDeepEqual(
        overlayLog.compositionDisplays.at(-1),
        { before: 'A\\~`.! ', after: '' },
        'Ctrl+BackSpace deletes trailing tab and word b'
    );
    assertDeepEqual(overlayLog.flashes.at(-1), ['button', 'y', '⌫ word']);

    // Verify ZERO emitter calls throughout the entire grabbed session
    assertDeepEqual(emitted, [], 'zero emitter calls during grabbed composition session');

    coordinator.destroy();
});

await runTest('InputCoordinator Grab & Replay: Return commit, Guide+A commit, Escape cancel, and lifecycle cleanup', () => {
    const focusGrab = createFocusGrabMock({ acquireResult: true });
    const { coordinator, emitted, overlayLog } = createCoordinatorHarness({
        focusGrab,
        coordinatorOptions: {
            inputDeliveryMode: 'grab-and-replay',
        },
    });
    const toggledEvents = [];
    coordinator.on('overlay-toggled', (e) => toggledEvents.push(e));

    const [l0x, l0y] = vectorForClockDeg(-90, 0.8);
    const [r0x, r0y] = vectorForClockDeg(-90, 0.8); // 'a'
    const [r1x, r1y] = vectorForClockDeg(-30, 0.8); // 'b'

    const flickA = () => {
        coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: 0, y: 0 });
    };
    const flickB = () => {
        coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r1x, y: r1y });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: 0, y: 0 });
    };
    const pressRelease = (name) => {
        coordinator.handleButton({ deviceId: 'pad1', name, pressed: true });
        coordinator.handleButton({ deviceId: 'pad1', name, pressed: false });
    };

    // 1. Return (idle x) closes overlay, hides composition mode, clears buffer, replays with trailingReturn: true
    coordinator.toggleOverlay();
    // Hold Shift, type 'A', keep Shift held while pressing Return -> no stray shift release emitted!
    coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: true });
    flickA();
    focusGrab.calls.length = 0;
    pressRelease('x'); // Return
    coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: false });

    assertEqual(overlayLog.visible, false, 'Return closes overlay');
    assertEqual(overlayLog.compositionMode, false, 'Return hides composition mode');
    assertEqual(coordinator.getActiveDeliveryMode(), 'live');
    assertDeepEqual(
        focusGrab.calls,
        [['releaseAndReplay', { text: 'A', trailingReturn: true }]],
        'Return calls releaseAndReplay with trailingReturn: true'
    );
    assertDeepEqual(emitted, [], 'Return emits no direct keyboard events or stray modifier releases');
    assertDeepEqual(toggledEvents.at(-1), { visible: false });

    // Re-opening starts with a cleared buffer
    coordinator.toggleOverlay();
    assertDeepEqual(overlayLog.compositionDisplays.at(-1), { before: '', after: '' }, 'buffer cleared after Return');

    // 2. Guide+A (toggleOverlay({ commit: true })) closes overlay and replays with trailingReturn: false
    flickB();
    focusGrab.calls.length = 0;
    emitted.length = 0;
    coordinator.handleButton({ deviceId: 'pad1', name: 'guide', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
    coordinator.handleButton({ deviceId: 'pad1', name: 'guide', pressed: false });
    coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });

    assertEqual(overlayLog.visible, false, 'Guide+A closes overlay');
    assertEqual(overlayLog.compositionMode, false);
    assertDeepEqual(
        focusGrab.calls,
        [['releaseAndReplay', { text: 'b', trailingReturn: false }]],
        'Guide+A calls releaseAndReplay with trailingReturn: false'
    );
    assertDeepEqual(emitted, [], 'Guide+A commit emits no direct keyboard events');

    // 3. Escape (idle b) closes overlay, discards buffer, and calls releaseAndReplay(null) without emitting Escape
    coordinator.toggleOverlay();
    flickA();
    flickB();
    focusGrab.calls.length = 0;
    emitted.length = 0;
    pressRelease('b'); // Escape

    assertEqual(overlayLog.visible, false, 'Escape closes overlay');
    assertEqual(overlayLog.compositionMode, false);
    assertDeepEqual(
        focusGrab.calls,
        [['releaseAndReplay', null]],
        'Escape calls releaseAndReplay(null)'
    );
    assertDeepEqual(emitted, [], 'Escape is not emitted to virtual keyboard');

    // Direct toggleOverlay({ commit: false }) also discards with releaseAndReplay(null)
    coordinator.toggleOverlay();
    flickA();
    focusGrab.calls.length = 0;
    coordinator.toggleOverlay({ commit: false });
    assertDeepEqual(focusGrab.calls, [['releaseAndReplay', null]]);

    // 4. setRestricted(true) cancels pending replay and discards active grab
    coordinator.toggleOverlay();
    flickA();
    focusGrab.calls.length = 0;
    coordinator.setRestricted(true);
    assertEqual(overlayLog.visible, false, 'setRestricted(true) closes grabbed overlay');
    assertEqual(overlayLog.compositionMode, false);
    assertEqual(coordinator.getActiveDeliveryMode(), 'live');
    assertDeepEqual(
        focusGrab.calls,
        [['cancelReplay'], ['releaseAndReplay', null]],
        'setRestricted(true) cancels pending replay and discards active grab'
    );

    // setRestricted(true) when already closed still calls cancelReplay()
    coordinator.setRestricted(false);
    focusGrab.calls.length = 0;
    coordinator.setRestricted(true);
    assertDeepEqual(focusGrab.calls, [['cancelReplay']], 'setRestricted(true) cancels replay even when closed');
    coordinator.setRestricted(false);

    // 5. resetSessionState() cancels pending replay and discards active grab
    coordinator.toggleOverlay();
    flickB();
    focusGrab.calls.length = 0;
    emitted.length = 0;
    coordinator.resetSessionState();
    assertEqual(overlayLog.visible, false, 'resetSessionState closes grabbed overlay');
    assertEqual(overlayLog.compositionMode, false);
    assertEqual(coordinator.getActiveDeliveryMode(), 'live');
    assertDeepEqual(
        focusGrab.calls,
        [['cancelReplay'], ['releaseAndReplay', null]],
        'resetSessionState cancels pending replay and discards active grab'
    );
    assertDeepEqual(
        emitted,
        [['releaseAllKeys'], ['releaseAllModifiers']],
        'resetSessionState releases emitter keys/modifiers without stray key emissions'
    );

    // 6. destroy() cancels pending replay and discards active grab
    coordinator.toggleOverlay();
    flickA();
    focusGrab.calls.length = 0;
    emitted.length = 0;
    coordinator.destroy();
    assertEqual(overlayLog.visible, false, 'destroy closes grabbed overlay');
    assertEqual(overlayLog.compositionMode, false);
    assertEqual(coordinator.getActiveDeliveryMode(), 'live');
    assertDeepEqual(
        focusGrab.calls,
        [['cancelReplay'], ['releaseAndReplay', null]],
        'destroy cancels pending replay and discards active grab'
    );
    assertDeepEqual(emitted, [], 'destroy emits no stray events during grab teardown');

    // Post-destroy calls are safe no-ops
    focusGrab.calls.length = 0;
    coordinator.setInputDeliveryMode('live');
    coordinator.toggleOverlay();
    assertDeepEqual(focusGrab.calls, [], 'no focusGrab calls after destroy');
});

await runTest('InputCoordinator Grab & Replay: soft-lock prevention, disconnect cancel, cancelGrabbedOverlay, and pop-before-hide order', () => {
    const [l0x, l0y] = vectorForClockDeg(-90, 0.8);
    const [r0x, r0y] = vectorForClockDeg(-90, 0.8); // 'a'

    // 1. hasConnectedDevices === false prevents modal grab even in 'grab-and-replay' mode
    const noDevGrab = createFocusGrabMock({ acquireResult: true });
    const noDevHarness = createCoordinatorHarness({
        focusGrab: noDevGrab,
        coordinatorOptions: {
            inputDeliveryMode: 'grab-and-replay',
            hasConnectedDevices: false,
        },
    });
    noDevHarness.coordinator.toggleOverlay();
    assertEqual(noDevHarness.overlayLog.visible, true, 'overlay still opens in live mode without gamepads');
    assertEqual(noDevHarness.coordinator.getActiveDeliveryMode(), 'live', 'no grab when zero gamepads connected');
    assertEqual(noDevHarness.overlayLog.compositionMode, false);
    assertDeepEqual(
        noDevGrab.calls,
        [['cancelReplay']],
        'focusGrab.acquire() must NOT be called when hasConnectedDevices === false'
    );
    noDevHarness.coordinator.toggleOverlay();

    // Once a gamepad connects via setConnectedDevices(), subsequent open acquires grab
    noDevGrab.calls.length = 0;
    noDevHarness.coordinator.setConnectedDevices([{ id: 'pad1', name: 'Pad 1', hasSticks: true }]);
    noDevHarness.coordinator.toggleOverlay();
    assertEqual(noDevHarness.coordinator.getActiveDeliveryMode(), 'grab', 'acquires grab after device connects');
    assertDeepEqual(noDevGrab.calls, [['acquire']]);
    noDevHarness.coordinator.destroy();

    // 2. Disconnecting the last gamepad during a grabbed session cancels & closes immediately
    const discGrab = createFocusGrabMock({ acquireResult: true });
    const discHarness = createCoordinatorHarness({
        focusGrab: discGrab,
        coordinatorOptions: {
            inputDeliveryMode: 'grab-and-replay',
            hasConnectedDevices: true,
        },
    });
    discHarness.coordinator.toggleOverlay();
    assertEqual(discHarness.coordinator.getActiveDeliveryMode(), 'grab');
    discHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    discHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
    discHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    discHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: 0, y: 0 });

    // Disconnecting one device while another remains keeps the grabbed overlay open
    discGrab.calls.length = 0;
    discHarness.coordinator.handleDeviceDisconnected(
        { id: 'pad1' },
        [{ id: 'pad2', name: 'Pad 2', hasSticks: true }]
    );
    assertEqual(discHarness.overlayLog.visible, true, 'stays open when another gamepad remains');
    assertEqual(discHarness.coordinator.getActiveDeliveryMode(), 'grab');
    assertDeepEqual(discGrab.calls, [], 'no releaseAndReplay while a gamepad remains connected');

    // Disconnecting the last gamepad immediately cancels & closes with releaseAndReplay(null)
    discHarness.coordinator.handleDeviceDisconnected({ id: 'pad2' }, []);
    assertEqual(discHarness.overlayLog.visible, false, 'last gamepad disconnect closes grabbed overlay');
    assertEqual(discHarness.overlayLog.compositionMode, false);
    assertEqual(discHarness.coordinator.getActiveDeliveryMode(), 'live');
    assertDeepEqual(
        discGrab.calls,
        [['releaseAndReplay', null]],
        'last gamepad disconnect cancels grab with releaseAndReplay(null)'
    );

    // Opening again while zero devices remain stays in live mode
    discGrab.calls.length = 0;
    discHarness.coordinator.toggleOverlay();
    assertEqual(discHarness.coordinator.getActiveDeliveryMode(), 'live');
    assertDeepEqual(discGrab.calls, [['cancelReplay']], 'does not re-acquire grab after last disconnect');
    discHarness.coordinator.destroy();

    // 3. cancelGrabbedOverlay() cancels a grabbed overlay and is a no-op in live mode or when closed
    const cancelGrab = createFocusGrabMock({ acquireResult: true });
    const cancelHarness = createCoordinatorHarness({
        focusGrab: cancelGrab,
        coordinatorOptions: {
            inputDeliveryMode: 'grab-and-replay',
            hasConnectedDevices: true,
        },
    });
    // Closed no-op
    cancelHarness.coordinator.cancelGrabbedOverlay();
    assertDeepEqual(cancelGrab.calls, [], 'cancelGrabbedOverlay() is a no-op when closed');

    // Open in grab mode -> cancelGrabbedOverlay() closes with releaseAndReplay(null)
    cancelHarness.coordinator.toggleOverlay();
    cancelHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    cancelHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
    cancelHarness.coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    cancelGrab.calls.length = 0;
    cancelHarness.coordinator.cancelGrabbedOverlay();
    assertEqual(cancelHarness.overlayLog.visible, false, 'cancelGrabbedOverlay() hides grabbed overlay');
    assertEqual(cancelHarness.overlayLog.compositionMode, false);
    assertEqual(cancelHarness.coordinator.getActiveDeliveryMode(), 'live');
    assertDeepEqual(
        cancelGrab.calls,
        [['releaseAndReplay', null]],
        'cancelGrabbedOverlay() releases grab with null payload'
    );

    // Open in live mode -> cancelGrabbedOverlay() is a no-op
    cancelHarness.coordinator.setInputDeliveryMode('live');
    cancelHarness.coordinator.toggleOverlay();
    cancelGrab.calls.length = 0;
    cancelHarness.coordinator.cancelGrabbedOverlay();
    assertEqual(cancelHarness.overlayLog.visible, true, 'cancelGrabbedOverlay() does not close live overlay');
    assertDeepEqual(cancelGrab.calls, [], 'cancelGrabbedOverlay() makes no focusGrab calls in live mode');
    cancelHarness.coordinator.destroy();

    // 4. On _closeOverlay, focusGrab.releaseAndReplay runs BEFORE overlay.hide()
    const orderEvents = [];
    let overlayVisible = false;
    const orderedOverlay = createOverlayMock({
        isVisible: () => overlayVisible,
        show() {
            overlayVisible = true;
            orderEvents.push('overlay.show');
        },
        hide() {
            overlayVisible = false;
            orderEvents.push('overlay.hide');
        },
    });
    const orderedFocusGrab = {
        acquire() {
            orderEvents.push('focusGrab.acquire');
            return true;
        },
        releaseAndReplay(payload) {
            assertEqual(overlayVisible, true, 'overlay must still be visible/mapped when releaseAndReplay runs');
            orderEvents.push(['focusGrab.releaseAndReplay', payload]);
        },
        cancelReplay() {
            orderEvents.push('focusGrab.cancelReplay');
        },
    };
    const orderedCoordinator = new InputCoordinator({
        overlay: orderedOverlay,
        focusGrab: orderedFocusGrab,
        inputDeliveryMode: 'grab-and-replay',
        hasConnectedDevices: true,
    });

    orderedCoordinator.toggleOverlay();
    orderedCoordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
    orderedCoordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
    orderedCoordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });
    orderEvents.length = 0;

    orderedCoordinator.toggleOverlay({ commit: true });
    assertDeepEqual(
        orderEvents,
        [
            ['focusGrab.releaseAndReplay', { text: 'a', trailingReturn: false }],
            'overlay.hide',
        ],
        'releaseAndReplay must run before overlay.hide() on close'
    );
    assertEqual(overlayVisible, false);
    orderedCoordinator.destroy();
});

// ---------------------------------------------------------------------------
// Stage 8: Regression & coverage tests (Correctness Board + new modules)
// ---------------------------------------------------------------------------

await runTest('KeystrokeReplayer: settle, paced replay, focus-wait/timeout, unmanaged, canDeliver, cancel, and destroy', () => {
    const createFakeWindow = () => createFakeSignalEmitter();
    const createFakeDisplay = (initialFocus = null) => ({
        ...createFakeSignalEmitter(),
        focus_window: initialFocus,
    });
    const createEmitterMock = () => {
        const events = [];
        return {
            events,
            emitChar(ch) {
                events.push(['char', ch]);
            },
            emitNamedKey(keyName) {
                events.push(['key', keyName]);
            },
            releaseAllModifiers() {
                events.push(['releaseAllModifiers']);
            },
            releaseAllKeys() {
                events.push(['releaseAllKeys']);
            },
        };
    };

    // 1. Empty payload fires onFinished immediately without entering replaying state
    {
        const timer = createFakeTimer();
        const emitter = createEmitterMock();
        let finishedCount = 0;
        const replayer = new KeystrokeReplayer({
            emitter,
            timer,
            onFinished: () => finishedCount++,
        });

        assertEqual(replayer.isReplaying(), false);
        assertEqual(replayer.getTargetWindow(), null);
        replayer.scheduleAfterFocus(null, null, { text: '', trailingReturn: false });
        assertEqual(replayer.isReplaying(), false, 'empty payload does not replay');
        assertEqual(finishedCount, 1, 'empty payload invokes onFinished');
        assertEqual(timer.pendingCount(), 0);
        assertDeepEqual(emitter.events, []);
        replayer.destroy();
    }

    // 2. Direct settle + paced char replay ('\t' via emitChar, astral emoji, trailing Return)
    {
        const timer = createFakeTimer();
        const emitter = createEmitterMock();
        let finishedCount = 0;
        const win = createFakeWindow();
        const display = createFakeDisplay(win);
        const replayer = new KeystrokeReplayer({
            emitter,
            timer,
            settleDelayMs: 45,
            charIntervalMs: 4,
            onFinished: () => finishedCount++,
        });

        replayer.scheduleAfterFocus(display, win, { text: 'a\t😀', trailingReturn: true });
        assertEqual(replayer.isReplaying(), true, 'replaying during settle');
        assertEqual(replayer.getTargetWindow(), win, 'target window tracked');
        assertEqual(display.signalCount(), 0, 'no focus-wait signal when focus already restored');
        assertEqual(win.signalCount(), 1, 'unmanaged signal connected on target window');

        timer.advance(44);
        assertDeepEqual(emitter.events, [], 'nothing emitted before settleDelayMs');

        timer.advance(1);
        assertDeepEqual(emitter.events, [
            ['releaseAllModifiers'],
            ['releaseAllKeys'],
            ['char', 'a'],
        ], 'first char emitted at settleDelayMs after releasing modifiers/keys');
        assertEqual(replayer.isReplaying(), true);
        assertEqual(finishedCount, 0);

        timer.advance(3);
        assertEqual(emitter.events.length, 3, 'respects charIntervalMs pacing');
        timer.advance(1);
        assertDeepEqual(emitter.events.slice(-1), [['char', '\t']], 'tab emitted via emitChar');

        timer.advance(4);
        assertDeepEqual(emitter.events.slice(-1), [['char', '😀']], 'astral emoji emitted cleanly');

        timer.advance(4);
        assertDeepEqual(emitter.events.slice(-1), [['key', 'Return']], 'trailing Return via emitNamedKey');
        assertEqual(replayer.isReplaying(), false, 'replaying cleared on completion');
        assertEqual(replayer.getTargetWindow(), null, 'target window cleared on completion');
        assertEqual(win.signalCount(), 0, 'unmanaged signal disconnected on completion');
        assertEqual(timer.pendingCount(), 0, 'no timers left after completion');
        assertEqual(finishedCount, 1, 'onFinished fired once on completion');

        // Also verify trailingReturn-only payload without text
        emitter.events.length = 0;
        replayer.scheduleAfterFocus(null, null, { text: '', trailingReturn: true });
        assertEqual(replayer.isReplaying(), true);
        timer.advance(45);
        assertDeepEqual(emitter.events, [
            ['releaseAllModifiers'],
            ['releaseAllKeys'],
            ['key', 'Return'],
        ]);
        assertEqual(replayer.isReplaying(), false);
        assertEqual(finishedCount, 2);
        replayer.destroy();
    }

    // 3. notify::focus-window wait -> focus restored before timeout
    {
        const timer = createFakeTimer();
        const emitter = createEmitterMock();
        let finishedCount = 0;
        const otherWin = createFakeWindow();
        const prevWin = createFakeWindow();
        const display = createFakeDisplay(otherWin);
        const replayer = new KeystrokeReplayer({
            emitter,
            timer,
            settleDelayMs: 45,
            focusWaitTimeoutMs: 150,
            charIntervalMs: 4,
            onFinished: () => finishedCount++,
        });

        replayer.scheduleAfterFocus(display, prevWin, { text: 'xy', trailingReturn: false });
        assertEqual(replayer.isReplaying(), true);
        assertEqual(replayer.getTargetWindow(), prevWin);
        assertEqual(display.signalCount(), 1, 'notify::focus-window connected');
        assertEqual(timer.pendingCount(), 1, 'focus-wait fallback timer pending');

        // Spurious notify::focus-window with wrong window keeps waiting
        timer.advance(50);
        display.emit('notify::focus-window');
        assertEqual(display.signalCount(), 1);
        assertDeepEqual(emitter.events, []);

        // Focus returns to prevWin -> disconnects focus signal, cancels fallback timer, starts settle
        display.focus_window = prevWin;
        display.emit('notify::focus-window');
        assertEqual(display.signalCount(), 0, 'notify::focus-window disconnected once restored');
        assertEqual(timer.pendingCount(), 1, 'only settle timer pending');

        timer.advance(45);
        assertDeepEqual(emitter.events, [
            ['releaseAllModifiers'],
            ['releaseAllKeys'],
            ['char', 'x'],
        ]);
        timer.advance(4);
        assertDeepEqual(emitter.events.slice(-1), [['char', 'y']]);
        assertEqual(replayer.isReplaying(), false);
        assertEqual(prevWin.signalCount(), 0);
        assertEqual(finishedCount, 1);
        replayer.destroy();
    }

    // 4. notify::focus-window timeout fallback when focus never changes back
    {
        const timer = createFakeTimer();
        const emitter = createEmitterMock();
        let finishedCount = 0;
        const otherWin = createFakeWindow();
        const prevWin = createFakeWindow();
        const display = createFakeDisplay(otherWin);
        const replayer = new KeystrokeReplayer({
            emitter,
            timer,
            settleDelayMs: 45,
            focusWaitTimeoutMs: 150,
            charIntervalMs: 4,
            onFinished: () => finishedCount++,
        });

        replayer.scheduleAfterFocus(display, prevWin, { text: 'z', trailingReturn: false });
        timer.advance(149);
        assertEqual(display.signalCount(), 1, 'still waiting before focusWaitTimeoutMs');
        assertDeepEqual(emitter.events, []);

        timer.advance(1);
        assertEqual(display.signalCount(), 0, 'focus-wait timeout disconnects notify::focus-window');
        assertDeepEqual(emitter.events, [], 'settle timer still pending after focus-wait timeout');

        timer.advance(45);
        assertDeepEqual(emitter.events, [
            ['releaseAllModifiers'],
            ['releaseAllKeys'],
            ['char', 'z'],
        ]);
        assertEqual(replayer.isReplaying(), false);
        assertEqual(finishedCount, 1);
        replayer.destroy();
    }

    // 5. prevWindow 'unmanaged' abort during focus-wait and mid-replay
    {
        const timer = createFakeTimer();
        const emitter = createEmitterMock();
        let finishedCount = 0;
        const otherWin = createFakeWindow();
        const prevWin = createFakeWindow();
        const display = createFakeDisplay(otherWin);
        const replayer = new KeystrokeReplayer({
            emitter,
            timer,
            settleDelayMs: 45,
            focusWaitTimeoutMs: 150,
            charIntervalMs: 4,
            onFinished: () => finishedCount++,
        });

        // Abort during focus-wait
        replayer.scheduleAfterFocus(display, prevWin, { text: 'abc', trailingReturn: true });
        prevWin.emit('unmanaged');
        assertEqual(replayer.isReplaying(), false, 'unmanaged during focus-wait cancels replay');
        assertEqual(replayer.getTargetWindow(), null);
        assertEqual(display.signalCount(), 0);
        assertEqual(prevWin.signalCount(), 0);
        assertEqual(timer.pendingCount(), 0);
        assertEqual(finishedCount, 1);
        timer.advance(500);
        assertDeepEqual(emitter.events, [], 'no emissions after focus-wait unmanaged abort');

        // Abort mid-replay after first character
        display.focus_window = prevWin;
        replayer.scheduleAfterFocus(display, prevWin, { text: 'abc', trailingReturn: true });
        timer.advance(45);
        assertDeepEqual(emitter.events, [
            ['releaseAllModifiers'],
            ['releaseAllKeys'],
            ['char', 'a'],
        ]);
        prevWin.emit('unmanaged');
        assertEqual(replayer.isReplaying(), false, 'unmanaged mid-replay stops replay');
        assertEqual(replayer.getTargetWindow(), null);
        assertEqual(prevWin.signalCount(), 0);
        assertEqual(timer.pendingCount(), 0);
        assertEqual(finishedCount, 2);
        timer.advance(500);
        assertEqual(emitter.events.length, 3, 'no remaining chars emitted after mid-replay unmanaged');
        replayer.destroy();
    }

    // 6. canDeliver returning false at settle and mid-replay aborts cleanly
    {
        const timer = createFakeTimer();
        const emitter = createEmitterMock();
        let allowDeliver = false;
        let finishedCount = 0;
        const win = createFakeWindow();
        const display = createFakeDisplay(win);
        const replayer = new KeystrokeReplayer({
            emitter,
            timer,
            canDeliver: (target) => {
                assertEqual(target, win, 'canDeliver receives targetWindow');
                return allowDeliver;
            },
            settleDelayMs: 45,
            charIntervalMs: 4,
            onFinished: () => finishedCount++,
        });

        // Blocked at settle
        replayer.scheduleAfterFocus(display, win, { text: 'ab', trailingReturn: false });
        timer.advance(45);
        assertDeepEqual(emitter.events, [], 'canDeliver=false at settle aborts without emitting');
        assertEqual(replayer.isReplaying(), false);
        assertEqual(replayer.getTargetWindow(), null);
        assertEqual(win.signalCount(), 0);
        assertEqual(finishedCount, 1);

        // Blocked mid-replay after first character
        allowDeliver = true;
        replayer.scheduleAfterFocus(display, win, { text: 'abc', trailingReturn: true });
        timer.advance(45);
        assertDeepEqual(emitter.events, [
            ['releaseAllModifiers'],
            ['releaseAllKeys'],
            ['char', 'a'],
        ]);
        allowDeliver = false;
        timer.advance(4);
        assertEqual(emitter.events.length, 3, 'canDeliver=false mid-replay stops before second char');
        assertEqual(replayer.isReplaying(), false);
        assertEqual(replayer.getTargetWindow(), null);
        assertEqual(win.signalCount(), 0);
        assertEqual(timer.pendingCount(), 0);
        assertEqual(finishedCount, 2);
        replayer.destroy();
    }

    // 7. cancel() and destroy() cleanup & onFinished semantics
    {
        const timer = createFakeTimer();
        const emitter = createEmitterMock();
        let finishedCount = 0;
        const otherWin = createFakeWindow();
        const prevWin = createFakeWindow();
        const display = createFakeDisplay(otherWin);
        const replayer = new KeystrokeReplayer({
            emitter,
            timer,
            settleDelayMs: 45,
            focusWaitTimeoutMs: 150,
            charIntervalMs: 4,
            onFinished: () => finishedCount++,
        });

        // Idle cancel() does not invoke onFinished
        replayer.cancel();
        assertEqual(finishedCount, 0, 'idle cancel does not fire onFinished');

        // Active cancel() cleans up signals/timers and fires onFinished once
        replayer.scheduleAfterFocus(display, prevWin, { text: 'hello', trailingReturn: false });
        replayer.cancel();
        assertEqual(replayer.isReplaying(), false);
        assertEqual(replayer.getTargetWindow(), null);
        assertEqual(display.signalCount(), 0);
        assertEqual(prevWin.signalCount(), 0);
        assertEqual(timer.pendingCount(), 0);
        assertEqual(finishedCount, 1, 'active cancel fires onFinished once');

        replayer.cancel();
        assertEqual(finishedCount, 1, 'second cancel is a no-op');

        // destroy() cleans up active replay without invoking onFinished and blocks future scheduling
        replayer.scheduleAfterFocus(display, prevWin, { text: 'world', trailingReturn: true });
        replayer.destroy();
        assertEqual(replayer.isReplaying(), false);
        assertEqual(replayer.getTargetWindow(), null);
        assertEqual(display.signalCount(), 0);
        assertEqual(prevWin.signalCount(), 0);
        assertEqual(timer.pendingCount(), 0);
        assertEqual(finishedCount, 1, 'destroy does not fire onFinished');

        replayer.scheduleAfterFocus(display, prevWin, { text: 'ignored', trailingReturn: true });
        assertEqual(replayer.isReplaying(), false, 'scheduleAfterFocus after destroy is ignored');
        assertEqual(timer.pendingCount(), 0);
        replayer.destroy(); // idempotent
        timer.advance(500);
        assertDeepEqual(emitter.events, []);
    }
});

await runTest('formatCompositionWindow: short, boundary, start/middle/end caret, astral emoji, and ⇥ tabs', () => {
    assertEqual(DEFAULT_MAX_COMPOSITION_VISIBLE_CHARS, 42);

    // Short strings & nullish inputs (no ellipsis)
    assertEqual(formatCompositionWindow('', '', 10), '│');
    assertEqual(formatCompositionWindow(null, undefined, 10), '│');
    assertEqual(formatCompositionWindow('hi', 'there', 10), 'hi│there');

    // Exact maxVisibleChars boundary: 10 visible chars -> no ellipsis; 11 -> ellipsis
    assertEqual(formatCompositionWindow('abcde', '12345', 10), 'abcde│12345', 'exact boundary has no ellipsis');
    assertEqual(formatCompositionWindow('abcde', '123456', 10), 'abcde│1234…', 'maxVisibleChars+1 trims right');
    assertEqual(formatCompositionWindow('abcdef', '12345', 10), '…cdef│12345', 'maxVisibleChars+1 trims left');

    // Caret near start of long string
    assertEqual(
        formatCompositionWindow('ab', '0123456789abcdef', 10),
        'ab│0123456…',
        'caret near start shows full prefix and trailing ellipsis'
    );

    // Caret near middle of long string
    assertEqual(
        formatCompositionWindow('abcdefghij', '0123456789', 10),
        '…ghij│0123…',
        'caret near middle trims both sides with ellipses'
    );

    // Caret near end of long string
    assertEqual(
        formatCompositionWindow('0123456789abcdef', 'yz', 10),
        '…9abcdef│yz',
        'caret near end shows leading ellipsis and full suffix'
    );

    // Multi-byte astral emoji slicing preserves whole code points (no broken surrogate pairs)
    const emojiWindow = formatCompositionWindow('😀😁😂😃😄😅😆😇', '🚀🛸🌍🌎🌏🌕🌖🌗', 10);
    assertEqual(emojiWindow, '…😄😅😆😇│🚀🛸🌍🌎…', 'astral emoji sliced by code point');
    const strippedPairs = emojiWindow.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, '');
    assert(!/[\uD800-\uDFFF]/.test(strippedPairs), 'no unpaired UTF-16 surrogates in emoji slice');
    assertEqual(Array.from(emojiWindow).length, 11, '10 visible code points plus caret');

    // Tab display ('⇥') directly and via CompositionBuffer.getDisplayParts()
    const buf = new CompositionBuffer();
    buf.insertText('alpha\tbeta\tgamma');
    for (let i = 0; i < 6; i++)
        buf.moveLeft(); // before '\tgamma'
    const parts = buf.getDisplayParts();
    assertDeepEqual(parts, { before: 'alpha⇥beta', after: '⇥gamma' });
    assertEqual(formatCompositionWindow(parts.before, parts.after, 20), 'alpha⇥beta│⇥gamma');
    assertEqual(formatCompositionWindow(parts.before, parts.after, 10), '…beta│⇥gam…');
});

await runTest('Keymap: explicit modifiers parameter resolves without mutating internal modifier state', () => {
    const keymap = new Keymap();
    const initialMods = keymap.getModifiers();
    assertDeepEqual(initialMods, { shift: false, control: false, alt: false, super: false });

    // getLayer2Symbols with explicit { shift: true }
    const shiftedLetters = keymap.getLayer2Symbols(0, { shift: true });
    assertDeepEqual(
        shiftedLetters.map((e) => e.emitChar),
        ['A', 'B', 'C', 'D', 'E', 'F'],
        'explicit shift resolves uppercase letters'
    );
    const shiftedDigits = keymap.getLayer2Symbols(4, { shift: true });
    assertEqual(shiftedDigits[3].emitChar, '\\', 'explicit shift resolves 1 -> \\');
    assertEqual(shiftedDigits[3].exactUnshifted, true);

    // getLayer2Symbols with explicit { control: true }
    const ctrlDigits = keymap.getLayer2Symbols(4, { control: true, shift: true });
    assertEqual(ctrlDigits[3].emitChar, '1', 'explicit control keeps digit unshifted');
    assertEqual(ctrlDigits[3].cornerDisplay, null);

    // getFaceButtonBindings with explicit { control: true } and { shift: true }
    const ctrlFace = keymap.getFaceButtonBindings(0, { control: true });
    assertDeepEqual(
        ctrlFace.map((b) => ({ button: b.button, visible: b.visible, exactUnshifted: b.exactUnshifted })),
        [
            { button: 'y', visible: false, exactUnshifted: false },
            { button: 'x', visible: true, exactUnshifted: false },
            { button: 'a', visible: true, exactUnshifted: false },
            { button: 'b', visible: false, exactUnshifted: false },
        ],
        'explicit control hides shiftedOnly face buttons'
    );
    const shiftLayer5 = keymap.getFaceButtonBindings(5, { shift: true });
    assertEqual(shiftLayer5[0].emitChar, '~', 'explicit shift resolves Layer 5 y -> ~');
    assertEqual(keymap.getButtonBinding('y', 0, { control: true }), null);
    assertEqual(keymap.getSymbol(0, 0, { shift: true }).emitChar, 'A');
    assertEqual(keymap.isNonShiftModifierActive({ alt: true }), true);

    // Internal keymap modifiers must remain completely untouched
    assertDeepEqual(
        keymap.getModifiers(),
        { shift: false, control: false, alt: false, super: false },
        'explicit modifiers queries never mutate keymap.getModifiers()'
    );
    assertEqual(keymap.resolveSymbol(0, 0).emitChar, 'a', 'default resolution still unshifted');
    assertEqual(keymap.getButtonBinding('y', 0).emitChar, '!', 'default face binding still visible');
});

await runTest('ActivationController: duplicate modifier pressed true/false emits only on state transitions', () => {
    const controller = new ActivationController();
    const modEvents = [];
    const stateEvents = [];
    controller.on('modifier-changed', (e) => modEvents.push(e));
    controller.on('state-changed', (s) => stateEvents.push(s));

    for (const [button, mod] of Object.entries(MODIFIER_BUTTON_MAP)) {
        modEvents.length = 0;
        stateEvents.length = 0;

        // Initial false when already false -> no events
        assertEqual(controller.handleButton({ name: button, pressed: false }), true);
        assertEqual(modEvents.length, 0, `${button} initial release emits no modifier-changed`);
        assertEqual(stateEvents.length, 0, `${button} initial release emits no state-changed`);

        // First press -> 1 modifier-changed + 1 state-changed
        assertEqual(controller.handleButton({ name: button, pressed: true }), true);
        assertEqual(modEvents.length, 1, `${button} press emits modifier-changed`);
        assertEqual(stateEvents.length, 1, `${button} press emits state-changed`);
        assertEqual(modEvents[0].modifier, mod);
        assertEqual(modEvents[0].pressed, true);

        // Duplicate press -> no extra events
        assertEqual(controller.handleButton({ name: button, pressed: true }), true);
        assertEqual(modEvents.length, 1, `${button} duplicate press emits no modifier-changed`);
        assertEqual(stateEvents.length, 1, `${button} duplicate press emits no state-changed`);

        // First release -> 1 modifier-changed + 1 state-changed
        assertEqual(controller.handleButton({ name: button, pressed: false }), true);
        assertEqual(modEvents.length, 2, `${button} release emits modifier-changed`);
        assertEqual(stateEvents.length, 2, `${button} release emits state-changed`);
        assertEqual(modEvents[1].modifier, mod);
        assertEqual(modEvents[1].pressed, false);

        // Duplicate release -> no extra events
        assertEqual(controller.handleButton({ name: button, pressed: false }), true);
        assertEqual(modEvents.length, 2, `${button} duplicate release emits no modifier-changed`);
        assertEqual(stateEvents.length, 2, `${button} duplicate release emits no state-changed`);
    }
});

await runTest('DesktopKeysController: paused-button release preserves shared modifiers and duplicate press does not stick keys', () => {
    const controller = new DesktopKeysController({
        buttonMap: buildDesktopButtonMap({
            l1: '<Super>d',
            r1: '<Super>Tab',
        }),
        paused: true,
    });
    const events = [];
    controller.on('key-down', (e) => events.push(['down', e.keyName]));
    controller.on('key-up', (e) => events.push(['up', e.keyName]));

    // 1. Button pressed while paused -> later release after unpause must NOT release shared Super_L
    assertEqual(controller.handleButton({ name: 'l1', pressed: true }), false);
    assertDeepEqual(events, []);

    controller.setPaused(false);
    assertEqual(controller.handleButton({ name: 'r1', pressed: true }), true);
    assertDeepEqual(events, [
        ['down', 'Super_L'],
        ['down', 'Tab'],
    ]);

    events.length = 0;
    assertEqual(controller.handleButton({ name: 'l1', pressed: false }), false, 'stale l1 release ignored');
    assertDeepEqual(events, [], 'releasing button pressed while paused does not touch active shared modifier');

    assertEqual(controller.handleButton({ name: 'r1', pressed: false }), true);
    assertDeepEqual(events, [
        ['up', 'Tab'],
        ['up', 'Super_L'],
    ], 'Super_L released only when r1 releases');

    // 2. Button pressed before pause -> pause releases -> unpause + hold r1 -> stale l1 release does not drop Super_L
    events.length = 0;
    controller.handleButton({ name: 'l1', pressed: true });
    controller.setPaused(true);
    controller.setPaused(false);
    events.length = 0;

    controller.handleButton({ name: 'r1', pressed: true });
    assertEqual(controller.handleButton({ name: 'l1', pressed: false }), false);
    assertDeepEqual(events, [
        ['down', 'Super_L'],
        ['down', 'Tab'],
    ], 'stale pre-pause l1 release leaves r1 Super_L held');

    events.length = 0;
    controller.handleButton({ name: 'r1', pressed: false });
    assertDeepEqual(events, [['up', 'Tab'], ['up', 'Super_L']]);

    // 3. Duplicate pressed: true on a mapped button must not inflate refcounts or leak stuck keys
    events.length = 0;
    assertEqual(controller.handleButton({ name: 'l1', pressed: true }), true);
    assertEqual(controller.handleButton({ name: 'l1', pressed: true }), true);
    assertEqual(controller.handleButton({ name: 'l1', pressed: true }), true);
    assertDeepEqual(events, [
        ['down', 'Super_L'],
        ['down', 'd'],
    ], 'duplicate press emits key-down once');

    events.length = 0;
    assertEqual(controller.handleButton({ name: 'l1', pressed: false }), true);
    assertDeepEqual(events, [
        ['up', 'd'],
        ['up', 'Super_L'],
    ], 'single release fully clears duplicate-pressed chord with no stuck key');

    events.length = 0;
    assertEqual(controller.handleButton({ name: 'l1', pressed: false }), false);
    assertDeepEqual(events, [], 'duplicate release is a no-op');
});

await runTest('JoydevBackend: 0-rest trigger INIT, rapid ATTRIBUTE_CHANGED, re-entrant replace in _dispatchFrame, and restart cycle', async () => {
    const tree = createFakeJoydevTree([
        {
            jsName: 'js0',
            name: 'Zero-Rest Xbox Pad',
            properties: '0',
            modalias: 'input:b0003v045Ep028Ee0110-e0,1,3,k130,131,133,134,a0,1,2,3,4,5,mlsfw',
            // axmap: [0:X, 1:Y, 2:Z(l2), 3:RX, 4:RY, 5:RZ(r2)]
        },
        {
            jsName: 'js1',
            createDevNode: false,
            name: 'Permission Retry Pad',
            properties: '0',
            ev: 'b',
            key: '7fdb000000000000 0 0 0 0',
            abs: '3',
        },
    ]);

    const timer = createFakeTimer();
    const sources = createFakeSourceRegistry();
    let monitor = createFakeFileMonitor();
    let monitorCount = 0;
    const openCounts = new Map();
    const streams = new Map();
    const denySet = new Set(['js1']);
    const fakeFile = (name) => ({ get_basename: () => name });

    const backend = new JoydevBackend({
        devDir: tree.devDir,
        sysClassDir: tree.sysClassDir,
        kernelWordBits: 64,
        timer,
        openStream: (devPath) => {
            const base = GLib.path_get_basename(devPath);
            openCounts.set(base, (openCounts.get(base) ?? 0) + 1);
            if (denySet.has(base))
                throw makePermissionDeniedError();
            const stream = createFakeFdStream(300 + streams.size + openCounts.get(base));
            streams.set(devPath, stream);
            return stream;
        },
        createMonitor: () => {
            monitorCount++;
            monitor = createFakeFileMonitor();
            return monitor;
        },
        addFdWatch: (fd, cond, cb) => sources.addFdWatch(fd, cond, cb),
        removeSource: (id) => sources.removeSource(id),
    });

    const connected = [];
    const disconnected = [];
    const buttons = [];
    backend.on('connected', (e) => connected.push(e));
    backend.on('disconnected', (e) => disconnected.push(e));
    backend.on('button', (e) => buttons.push(e));

    try {
        await backend.start();
        assertEqual(connected.length, 1);
        const js0Path = GLib.build_filenamev([tree.devDir, 'js0']);
        const js0Id = connected[0].id;
        const js0WatchId = sources.activeIds()[0];
        const js0Stream = streams.get(js0Path);

        // 1. Correctness #1: JS_EVENT_INIT resting at 0 (or near 0) sets 0 baseline without deadlocking L2/R2
        js0Stream.pushChunk(concatUint8Arrays(
            encodeJsEvent(1, 0, JS_EVENT_INIT | JS_EVENT_AXIS, 2), // ABS_Z rest = 0
            encodeJsEvent(2, 500, JS_EVENT_INIT | JS_EVENT_AXIS, 5) // ABS_RZ rest near 0 (<= 1000) -> 0 baseline
        ));
        sources.trigger(js0WatchId, GLib.IOCondition.IN);
        assertDeepEqual(buttons, [], 'INIT at 0 does not emit button');

        // Below 0.15 * 32767 (= 4915.05) stays released; > 0.15 presses; > 0.05 stays pressed; <= 0.05 releases
        js0Stream.pushChunk(concatUint8Arrays(
            encodeJsEvent(10, 4915, JS_EVENT_AXIS, 2), // 4915 / 32767 < 0.15 -> no press
            encodeJsEvent(11, 5000, JS_EVENT_AXIS, 2), // > 0.15 -> press l2
            encodeJsEvent(12, 2000, JS_EVENT_AXIS, 2), // > 0.05 -> stay pressed (hysteresis)
            encodeJsEvent(13, 1638, JS_EVENT_AXIS, 2), // 1638 / 32767 <= 0.05 -> release l2
            encodeJsEvent(14, 5000, JS_EVENT_AXIS, 5), // > 0.15 -> press r2
            encodeJsEvent(15, 1638, JS_EVENT_AXIS, 5) // <= 0.05 -> release r2
        ));
        sources.trigger(js0WatchId, GLib.IOCondition.IN);
        assertDeepEqual(buttons, [
            { deviceId: js0Id, code: 0x138, name: 'l2', pressed: true },
            { deviceId: js0Id, code: 0x138, name: 'l2', pressed: false },
            { deviceId: js0Id, code: 0x139, name: 'r2', pressed: true },
            { deviceId: js0Id, code: 0x139, name: 'r2', pressed: false },
        ], '0-rest analog triggers respond cleanly to >0.15 press and <=0.05 release');

        // 2. Correctness #2: rapid ATTRIBUTE_CHANGED while PERMISSION_DENIED must not burn retries or cancel pending timer
        monitor.emit('changed', fakeFile('js1'), null, Gio.FileMonitorEvent.CREATED);
        assertEqual(openCounts.get('js1'), 1, 'CREATED attempted open once');
        assertEqual(timer.pendingCount(), 1, '100ms retry scheduled');

        for (let i = 0; i < 5; i++)
            monitor.emit('changed', fakeFile('js1'), null, Gio.FileMonitorEvent.ATTRIBUTE_CHANGED);
        assertEqual(openCounts.get('js1'), 6, 'each ATTRIBUTE_CHANGED probed once');
        assertEqual(timer.pendingCount(), 1, 'existing pending retry timer preserved');

        // All 3 scheduled backoff retries [100, 300, 1000] must still fire in full
        timer.advance(100);
        assertEqual(openCounts.get('js1'), 7, 'retry 1 fired at 100ms');
        assertEqual(timer.pendingCount(), 1, '300ms retry scheduled');

        timer.advance(300);
        assertEqual(openCounts.get('js1'), 8, 'retry 2 fired at +300ms');
        assertEqual(timer.pendingCount(), 1, '1000ms retry scheduled');

        timer.advance(1000);
        assertEqual(openCounts.get('js1'), 9, 'retry 3 fired at +1000ms');
        assertEqual(timer.pendingCount(), 0, 'retries exhausted cleanly after all 3 delays');

        // 3. Correctness #10: re-entrant remove + replacement of same devPath inside _dispatchFrame
        buttons.length = 0;
        let replaced = false;
        const offReentrant = backend.on('button', (evt) => {
            if (!replaced && evt.deviceId === js0Id && evt.name === 'a' && evt.pressed) {
                replaced = true;
                monitor.emit('changed', fakeFile('js0'), null, Gio.FileMonitorEvent.DELETED);
                monitor.emit('changed', fakeFile('js0'), null, Gio.FileMonitorEvent.CREATED);
            }
        });

        // Queue two frames on the old stream and deliver with IN | HUP
        js0Stream.pushChunk(concatUint8Arrays(
            encodeJsEvent(20, 1, JS_EVENT_BUTTON, 0), // 'a' press -> triggers delete + recreate of js0
            encodeJsEvent(21, 1, JS_EVENT_BUTTON, 1) // 'b' press -> must NOT be dispatched after replacement
        ));
        const keepOldWatch = sources.trigger(js0WatchId, GLib.IOCondition.IN | GLib.IOCondition.HUP);
        offReentrant();

        assertEqual(replaced, true, 're-entrant replacement executed');
        assertEqual(keepOldWatch, GLib.SOURCE_REMOVE, 'old fd watch removed cleanly');
        assertEqual(js0Stream.isClosed(), true, 'old stream closed');
        assertDeepEqual(buttons, [
            { deviceId: js0Id, code: 0x130, name: 'a', pressed: true },
        ], 'trailing frame from replaced old entry was not dispatched');

        const activeDevices = backend.getDevices();
        assertEqual(activeDevices.length, 1, 'replacement device remained registered');
        const replacementId = activeDevices[0].id;
        assert(replacementId !== js0Id, 'replacement device has new deviceId');
        assertEqual(sources.count(), 1, 'replacement fd watch remained active');

        const replacementWatchId = sources.activeIds()[0];
        const replacementStream = streams.get(js0Path);
        assertEqual(replacementStream.isClosed(), false, 'replacement stream remained open');

        buttons.length = 0;
        replacementStream.pushChunk(encodeJsEvent(30, 1, JS_EVENT_BUTTON, 1)); // 'b' press on replacement
        const keepReplacement = sources.trigger(replacementWatchId, GLib.IOCondition.IN);
        assertEqual(keepReplacement, GLib.SOURCE_CONTINUE);
        assertDeepEqual(buttons, [
            { deviceId: replacementId, code: 0x131, name: 'b', pressed: true },
        ], 'replacement device continues receiving events normally');

        // 4. stop() idempotency and start() -> stop() -> start() restart cycle
        backend.stop();
        backend.stop(); // idempotent second stop()
        assertEqual(sources.count(), 0, 'all watches removed after stop()');
        assertEqual(timer.pendingCount(), 0, 'all timers cleared after stop()');
        assertDeepEqual(backend.getDevices(), [], 'devices cleared after stop()');

        const connectedBeforeRestart = connected.length;
        buttons.length = 0;
        await backend.start();
        assertEqual(monitorCount, 2, 'restart created fresh directory monitor');
        assertEqual(connected.length, connectedBeforeRestart + 1, 'restart re-discovered js0');
        assertEqual(sources.count(), 1, 'restart installed fresh fd watch');

        const restartedId = connected.at(-1).id;
        const restartedWatchId = sources.activeIds()[0];
        const restartedStream = streams.get(js0Path);
        restartedStream.pushChunk(encodeJsEvent(40, 1, JS_EVENT_BUTTON, 0));
        sources.trigger(restartedWatchId, GLib.IOCondition.IN);
        assertDeepEqual(buttons, [
            { deviceId: restartedId, code: 0x130, name: 'a', pressed: true },
        ], 'restarted backend emits input events cleanly');
    } finally {
        backend.stop();
        removeTree(tree.root);
    }
});

await runTest('InputCoordinator: grab open order, replay Global Keys pause, non-visible grab cancel, and second-pad disconnect', () => {
    const [l0x, l0y] = vectorForClockDeg(-90, 0.8);
    const [r0x, r0y] = vectorForClockDeg(-90, 0.8);

    // 1. Correctness #3: Grab open does NOT call cancelReplay() before acquire(); Live and failed acquire() DO
    {
        const focusGrab = createFocusGrabMock({ acquireResult: true });
        const { coordinator } = createCoordinatorHarness({
            focusGrab,
            coordinatorOptions: {
                inputDeliveryMode: 'grab-and-replay',
            },
        });

        // Grab mode acquire succeeds -> only ['acquire']
        coordinator.toggleOverlay();
        assertEqual(coordinator.getActiveDeliveryMode(), 'grab');
        assertDeepEqual(focusGrab.calls, [['acquire']], 'grab open skips cancelReplay before acquire');
        coordinator.toggleOverlay({ commit: false });

        // Grab mode acquire fails -> ['acquire'] followed by ['cancelReplay']
        focusGrab.calls.length = 0;
        focusGrab.setAcquireResult(false);
        coordinator.toggleOverlay();
        assertEqual(coordinator.getActiveDeliveryMode(), 'live');
        assertDeepEqual(
            focusGrab.calls,
            [['acquire'], ['cancelReplay']],
            'failed grab acquire falls back to live and calls cancelReplay'
        );
        coordinator.toggleOverlay();

        // Live mode -> calls ['cancelReplay'] without acquire
        focusGrab.calls.length = 0;
        coordinator.setInputDeliveryMode('live');
        coordinator.toggleOverlay();
        assertEqual(coordinator.getActiveDeliveryMode(), 'live');
        assertDeepEqual(focusGrab.calls, [['cancelReplay']], 'live open calls cancelReplay');
        coordinator.destroy();
    }

    // 2. Correctness #4: DesktopKeysController stays paused while focusGrab.isReplaying() is true
    {
        const focusGrab = createFocusGrabMock({ acquireResult: true, replaying: false });
        const { coordinator, emitted, scrolls, timer } = createCoordinatorHarness({
            focusGrab,
            coordinatorOptions: {
                inputDeliveryMode: 'grab-and-replay',
                steamRunning: false,
            },
        });

        coordinator.toggleOverlay();
        coordinator.handleStick({ deviceId: 'pad1', stick: 'left', x: l0x, y: l0y });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: r0x, y: r0y });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });

        // Simulate FocusGrabController setting isReplaying() = true inside releaseAndReplay()
        focusGrab.releaseAndReplay = (payload) => {
            focusGrab.calls.push(['releaseAndReplay', payload]);
            if (payload)
                focusGrab.setReplaying(true);
        };

        emitted.length = 0;
        scrolls.length = 0;
        coordinator.toggleOverlay({ commit: true });
        assertEqual(focusGrab.isReplaying(), true);

        // While replaying, Global Keys buttons & scroll MUST remain paused
        coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
        coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0.9 });
        timer.advance(200);
        assertDeepEqual(emitted, [], 'DesktopKeys paused while focusGrab.isReplaying() is true');
        assertDeepEqual(scrolls, [], 'DesktopKeys scroll paused while focusGrab.isReplaying() is true');

        // Once replay finishes and syncDesktopKeysPause() runs, DesktopKeys resumes
        focusGrab.setReplaying(false);
        coordinator.syncDesktopKeysPause();
        assertDeepEqual(scrolls, ['down'], 'held right-stick scroll resumes after replay completes');
        coordinator.handleStick({ deviceId: 'pad1', stick: 'right', x: 0, y: 0 });

        coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: true });
        coordinator.handleButton({ deviceId: 'pad1', name: 'a', pressed: false });
        assertDeepEqual(emitted, [
            ['keyDown', 'space'],
            ['keyUp', 'space'],
        ], 'DesktopKeys buttons resume after replay completes');
        coordinator.destroy();
    }

    // 3. Correctness #8: cancelGrabbedOverlay() exits grab mode even when overlay.isVisible() is already false
    {
        const focusGrab = createFocusGrabMock({ acquireResult: true });
        const { coordinator, overlayLog } = createCoordinatorHarness({
            focusGrab,
            coordinatorOptions: {
                inputDeliveryMode: 'grab-and-replay',
            },
        });

        coordinator.toggleOverlay();
        assertEqual(coordinator.getActiveDeliveryMode(), 'grab');
        assertEqual(overlayLog.visible, true);

        // Simulate C-side actor destroy / external visibility drop before cancelGrabbedOverlay()
        overlayLog.visible = false;
        focusGrab.calls.length = 0;

        coordinator.cancelGrabbedOverlay();
        assertEqual(coordinator.getActiveDeliveryMode(), 'live', 'exits grab mode despite non-visible overlay');
        assertEqual(overlayLog.compositionMode, false, 'composition mode cleared');
        assertDeepEqual(
            focusGrab.calls,
            [['releaseAndReplay', null]],
            'releases modal grab with null payload even when overlay was already non-visible'
        );
        coordinator.destroy();
    }

    // 4. Correctness #9: disconnecting a non-active second gamepad resets held modifiers/Global Keys while keeping active device
    {
        const { coordinator, emitted, overlayLog } = createCoordinatorHarness({
            initialVisible: true,
        });
        const deviceEvents = [];
        coordinator.on('active-device-changed', (e) => deviceEvents.push(e));

        // pad1 is active while overlay is open with Shift held
        coordinator.handleButton({ deviceId: 'pad1', name: 'l2', pressed: true });
        assertEqual(coordinator.getActiveDeviceId(), 'pad1');
        assertDeepEqual(deviceEvents, [{ activeDeviceId: 'pad1' }]);

        // Non-active pad2 disconnects -> held Shift modifier & emitter keys/modifiers reset, pad1 stays active
        emitted.length = 0;
        coordinator.handleDeviceDisconnected(
            { id: 'pad2' },
            [{ id: 'pad1', name: 'Pad 1', hasSticks: true }]
        );
        assertEqual(coordinator.getActiveDeviceId(), 'pad1', 'active device remains pad1');
        assertEqual(deviceEvents.length, 1, 'no active-device-changed emitted for non-active disconnect');
        assertDeepEqual(emitted, [
            ['mod', 'shift', false],
            ['releaseAllKeys'],
            ['releaseAllModifiers'],
        ], 'non-active disconnect resets held OSK modifiers and releases emitter state');

        // Close overlay, hold Global Key on pad1, disconnect non-active pad3 -> Global Key released, pad1 stays active
        coordinator.toggleOverlay();
        assertEqual(overlayLog.visible, false);
        emitted.length = 0;
        coordinator.handleButton({ deviceId: 'pad1', name: 'l1', pressed: true });
        assertDeepEqual(emitted, [['keyDown', 'Super_L'], ['keyDown', 'd']]);

        emitted.length = 0;
        coordinator.handleDeviceDisconnected(
            { id: 'pad3' },
            [{ id: 'pad1', name: 'Pad 1', hasSticks: true }]
        );
        assertEqual(coordinator.getActiveDeviceId(), 'pad1', 'pad1 remains active');
        assertEqual(deviceEvents.length, 1, 'still no active-device-changed');
        assertDeepEqual(emitted, [
            ['keyUp', 'd'],
            ['keyUp', 'Super_L'],
            ['releaseAllKeys'],
            ['releaseAllModifiers'],
        ], 'non-active disconnect resets held Global Keys in reverse order');
        coordinator.destroy();
    }
});

await runTest('Stick threshold: normalize and computeScaledThresholds keep ordering', () => {
    assertEqual(MIN_STICK_THRESHOLD_PERCENT, 25);
    assertEqual(MAX_STICK_THRESHOLD_PERCENT, 85);
    assertEqual(DEFAULT_STICK_THRESHOLD_PERCENT, 50);
    assertEqual(normalizeStickThresholdPercent(NaN), 50);
    assertEqual(normalizeStickThresholdPercent(undefined), 50);
    assertEqual(normalizeStickThresholdPercent(10), 25);
    assertEqual(normalizeStickThresholdPercent(200), 85);
    assertEqual(normalizeStickThresholdPercent(49.6), 50);
    assertDeepEqual(computeScaledThresholds(50), { ...DEFAULT_THRESHOLDS });
    const low = computeScaledThresholds(25);
    const high = computeScaledThresholds(85);
    for (const t of [low, high]) {
        assert(0 < t.leftExit && t.leftExit < t.leftEnter && t.leftEnter < 1, 'left ordering');
        assert(0 < t.rightRelease && t.rightRelease < t.rightHold && t.rightHold < t.rightEnter && t.rightEnter < 1, 'right ordering');
    }
    assertEqual(low.rightEnter, 0.25);
    assertEqual(high.rightEnter, 0.85);
});

await runTest('ActivationController: setThresholds changes required deflection', () => {
    const controller = new ActivationController();
    assertDeepEqual(controller.getThresholds(), { ...DEFAULT_THRESHOLDS });
    controller.updateStick('left', 0, -0.4);
    assertEqual(controller.getState().layer1, null, '0.4 below default leftEnter');
    controller.setThresholds(computeScaledThresholds(25));
    assertEqual(controller.getThresholds().leftEnter, 0.225);
    controller.updateStick('left', 0, -0.4);
    assert(controller.getState().layer1 !== null, '0.4 above scaled leftEnter');
});

await runTest('DesktopKeysController: setScrollThreshold clamps and changes scrolling', () => {
    const timer = createFakeTimer();
    const controller = new DesktopKeysController({ timer });
    const scrolls = [];
    controller.on('scroll', (e) => scrolls.push(e.direction));
    assertEqual(controller.getScrollThreshold(), 0.5);
    controller.setScrollThreshold(NaN);
    assertEqual(controller.getScrollThreshold(), 0.5, 'non-finite ignored');
    controller.setScrollThreshold(0.1);
    assertEqual(controller.getScrollThreshold(), 0.25);
    controller.setScrollThreshold(2);
    assertEqual(controller.getScrollThreshold(), 0.85);
    controller.setScrollThreshold(0.3);
    controller.updateStick('right', 0, 0.35);
    assertDeepEqual(scrolls, ['down']);
    controller.reset();
});

await runTest('InputCoordinator: stickActionThreshold propagates to controllers', () => {
    const coordinator = new InputCoordinator({ stickActionThreshold: 30 });
    assertEqual(coordinator.getStickActionThreshold(), 30);
    assertDeepEqual(coordinator._activation.getThresholds(), computeScaledThresholds(30));
    assertEqual(coordinator._desktopKeys.getScrollThreshold(), 0.3);
    coordinator.setStickActionThreshold(80);
    assertEqual(coordinator.getStickActionThreshold(), 80);
    assertDeepEqual(coordinator._activation.getThresholds(), computeScaledThresholds(80));
    assertEqual(coordinator._desktopKeys.getScrollThreshold(), 0.8);
    coordinator.setStickActionThreshold(NaN);
    assertEqual(coordinator.getStickActionThreshold(), 50);
    coordinator.destroy();
    coordinator.setStickActionThreshold(30);
    assertEqual(coordinator.getStickActionThreshold(), 50, 'destroyed ignores updates');
});

print(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0)
    system.exit(1);
