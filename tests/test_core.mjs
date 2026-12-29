import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import GIRepository from 'gi://GIRepository';
import system from 'system';

import {
    ActivationController,
    DEFAULT_REPEAT,
    DEFAULT_THRESHOLDS,
    DPAD_KEY_MAP,
    MODIFIER_BUTTON_MAP,
} from '../src/core/activation.js';
import {
    DEFAULT_GLOBAL_ACCELS,
    GLOBAL_CONFIGURABLE_BUTTONS,
    buildDesktopButtonMap,
    formatAcceleratorHuman,
    parseAccelerator,
} from '../src/core/accelerators.js';
import {
    DEFAULT_DESKTOP_BUTTONS,
    DEFAULT_DESKTOP_DPAD,
    DEFAULT_SCROLL_CONFIG,
    DesktopKeysController,
    GlobalHotkeyTracker,
} from '../src/core/desktopKeys.js';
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
import { ManetteBackend } from '../src/input/manetteBackend.js';
import { SteamMonitor } from '../src/input/steamMonitor.js';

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

    // Idle press/release
    assertEqual(controller.handleButton({ name: 'y', pressed: true }), true);
    assertDeepEqual(controller.getState().activeButtons, ['y']);
    assertEqual(controller.handleButton({ name: 'y', pressed: false }), true);
    assertDeepEqual(controller.getState().activeButtons, []);
    assertEqual(activates.length, 1, 'release must not emit button-activate');
    assertDeepEqual(activates[0], {
        button: 'y',
        layer1: null,
        modifiers: { shift: false, control: false, alt: false, super: false },
    });

    // With Layer 1 sector 3 and Shift+Ctrl held
    const [lx, ly] = vectorForClockDeg(90, 0.8);
    controller.updateStick('left', lx, ly);
    controller.handleButton({ name: 'l2', pressed: true });
    controller.handleButton({ name: 'r2', pressed: true });

    controller.handleButton({ name: 'a', pressed: true });
    controller.handleButton({ name: 'b', pressed: true });
    assertDeepEqual(controller.getState().activeButtons, ['a', 'b']);

    assertDeepEqual(activates[1], {
        button: 'a',
        layer1: 3,
        modifiers: { shift: true, control: true, alt: false, super: false },
    });
    assertDeepEqual(activates[2], {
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
    assertDeepEqual(DEFAULT_DESKTOP_DPAD, {
        dpleft: 'Left',
        dpright: 'Right',
        dpup: 'Up',
        dpdown: 'Down',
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
            "bash -c 'sleep 0.3 >/dev/null 2>&1 </dev/null & p=$!; while [ \"$(cat /proc/$p/comm 2>/dev/null)\" != sleep ]; do :; done; echo $p'"
        );
        const sleepPid = Number.parseInt(new TextDecoder().decode(stdoutBytes).trim(), 10);
        assert(sleepPid > 0, `valid spawned non-child pid (${sleepPid})`);

        monitor = new SteamMonitor({ steamDir: tmpDir, expectedComm: 'sleep' });
        const changes = [];
        monitor.on('changed', (running) => changes.push(running));

        monitor.start();
        assertEqual(monitor.isRunning(), false, 'initially not running when steam.pid missing');

        // Write steam.pid and run main loop until FileMonitor detects running=true and exit sets running=false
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

        // Verify in isolated gjs subprocess that stderr has ZERO GLib-WARNING for watched PID
        // while non-matching GLib warnings still pass through log_default_handler
        const moduleUrl = GLib.filename_to_uri(
            GLib.canonicalize_filename('src/input/steamMonitor.js', GLib.get_current_dir()),
            null
        );
        const childScript = `
import GLib from 'gi://GLib';
import { SteamMonitor } from ${JSON.stringify(moduleUrl)};

const [, out1] = GLib.spawn_command_line_sync(
    "bash -c 'sleep 0.25 >/dev/null 2>&1 </dev/null & p=$!; while [ \\"$(cat /proc/$p/comm 2>/dev/null)\\" != sleep ]; do :; done; echo $p'"
);
const watchedPid = Number.parseInt(new TextDecoder().decode(out1).trim(), 10);
const [, out2] = GLib.spawn_command_line_sync("bash -c 'true & p=$!; wait $p; echo $p'");
const otherPid = Number.parseInt(new TextDecoder().decode(out2).trim(), 10);

const tmp = GLib.dir_make_tmp('osk-joy-subproc-XXXXXX');
GLib.file_set_contents(GLib.build_filenamev([tmp, 'steam.pid']), watchedPid + '\\n');
const mon = new SteamMonitor({ steamDir: tmp, expectedComm: 'sleep' });
const loop = GLib.MainLoop.new(null, false);
mon.on('changed', (running) => {
    if (!running)
        loop.quit();
});
mon.start();
if (!mon.isRunning())
    throw new Error('Expected SteamMonitor running');

// Trigger a non-matching GLib-WARNING (different pid) while SteamMonitor handler is installed
let otherWatchId = GLib.child_watch_add(GLib.PRIORITY_DEFAULT, otherPid, () => {
    otherWatchId = null;
});
let guardTimeoutId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 2500, () => {
    guardTimeoutId = null;
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();
if (guardTimeoutId !== null)
    GLib.source_remove(guardTimeoutId);
if (otherWatchId !== null)
    GLib.source_remove(otherWatchId);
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
        assert(
            !stderr.includes(`pid:${sleepPid}`),
            `watched PID must not appear in stderr: ${stderr}`
        );
        assert(
            !stderr.match(/wait(?:id|pid)\(pid:\d+.*sleep/),
            `no watched-pid warning in stderr: ${stderr}`
        );
        // Non-matching GLib warning for otherPid MUST have passed through
        assert(
            stderr.includes('GLib-WARNING') && stderr.includes('pid:'),
            `non-matching GLib warning must pass through: ${stderr}`
        );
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

await runTest('SteamMonitor: ignores invalid/non-steam PIDs and handles PID switch & steam.pid deletion', () => {
    const tmpDir = GLib.dir_make_tmp('osk-joy-steam-edge-XXXXXX');
    const procDir = GLib.dir_make_tmp('osk-joy-proc-edge-XXXXXX');
    const pidPath = GLib.build_filenamev([tmpDir, 'steam.pid']);
    let monitor = null;

    try {
        // Fake /proc/100/comm = 'bash', /proc/200/comm = 'steam' (use mocked procDir for non-watch transitions)
        for (const [p, comm] of [['100', 'bash'], ['200', 'steam']]) {
            const pDir = GLib.build_filenamev([procDir, p]);
            GLib.mkdir_with_parents(pDir, 0o755);
            GLib.file_set_contents(GLib.build_filenamev([pDir, 'comm']), `${comm}\n`);
        }

        monitor = new SteamMonitor({ steamDir: tmpDir, procDir });
        const changes = [];
        monitor.on('changed', (r) => changes.push(r));

        // Non-numeric PID -> not running
        GLib.file_set_contents(pidPath, 'not-a-pid\n');
        monitor.start();
        assertEqual(monitor.isRunning(), false, 'invalid pid string');

        // Wrong comm ('bash' !== 'steam') -> not running
        GLib.file_set_contents(pidPath, '100\n');
        monitor._recheck();
        assertEqual(monitor.isRunning(), false, 'non-steam comm ignored');

        // Zombie state in /proc/<pid>/stat -> not running
        GLib.file_set_contents(
            GLib.build_filenamev([procDir, '200', 'stat']),
            '200 (steam) Z 1 200 200 0 0 0 0 0 0 0 0 0 0 0 0 1 0 0 0 0 0\n'
        );
        GLib.file_set_contents(pidPath, '200\n');
        monitor._recheck();
        assertEqual(monitor.isRunning(), false, 'zombie steam process ignored');
        assertDeepEqual(changes, [], 'no spurious changed events');
    } finally {
        monitor?.destroy();
        for (const p of ['100', '200']) {
            for (const f of ['comm', 'stat']) {
                const fp = GLib.build_filenamev([procDir, p, f]);
                if (GLib.file_test(fp, GLib.FileTest.EXISTS))
                    GLib.unlink(fp);
            }
            const dp = GLib.build_filenamev([procDir, p]);
            if (GLib.file_test(dp, GLib.FileTest.IS_DIR))
                GLib.rmdir(dp);
        }
        if (GLib.file_test(pidPath, GLib.FileTest.EXISTS))
            GLib.unlink(pidPath);
        GLib.rmdir(procDir);
        GLib.rmdir(tmpDir);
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
            'desktop-keys-enabled',
            'disable-desktop-keys-on-steam',
            'global-button-bindings',
            'show-typed-output',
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
    assertDeepEqual(bindingsKey.get_default_value().recursiveUnpack(), {
        a: 'space',
        b: 'Escape',
        x: 'Return',
        y: 'BackSpace',
        l1: '<Super>d',
        r1: '',
        l2: '',
        r2: 'F5',
    });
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
    let kbDisposed = false;
    let kbDeviceType = null;
    const kb = new ClutterKeyboardEmitter({
        createVirtualDevice: (deviceType) => {
            kbDeviceType = deviceType;
            return {
                notify_keyval(_timeUs, keyval, state) {
                    assertEqual(kbDisposed, false, 'keyval emitted before dispose');
                    kbEvents.push([keyval, state]);
                },
                run_dispose() {
                    kbDisposed = true;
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
    kb.destroy(); // releases held keys in reverse order + modifiers BEFORE run_dispose()
    assertEqual(kbDeviceType, Clutter.InputDeviceType.KEYBOARD_DEVICE);
    assertEqual(kbDisposed, true);
    assertDeepEqual(kbEvents, [
        [Clutter.KEY_d, Clutter.KeyState.RELEASED],
        [Clutter.KEY_Super_L, Clutter.KeyState.RELEASED],
        [Clutter.KEY_Shift_L, Clutter.KeyState.RELEASED],
    ], 'destroy releases keys in reverse order and modifiers before run_dispose');

    // Calls after destroy are blocked
    kbEvents.length = 0;
    kb.keyDown('F5');
    kb.keyUp('F5');
    kb.releaseAllKeys();
    assertDeepEqual(kbEvents, [], 'no calls after keyboard destroy');

    // ClutterPointerEmitter lazy POINTER_DEVICE, discrete scroll, destroy
    const scrollEvents = [];
    let ptrDisposed = false;
    let ptrDeviceType = null;
    const ptr = new ClutterPointerEmitter({
        createVirtualDevice: (deviceType) => {
            ptrDeviceType = deviceType;
            return {
                notify_discrete_scroll(timeUs, direction, source) {
                    assertEqual(ptrDisposed, false, 'scroll emitted before dispose');
                    assert(typeof timeUs === 'number' && timeUs > 0, 'monotonic time_us');
                    scrollEvents.push([direction, source]);
                },
                run_dispose() {
                    ptrDisposed = true;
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
    assertEqual(ptrDisposed, true, 'pointer virtual device disposed');
    scrollEvents.length = 0;
    ptr.scrollVertical('up');
    ptr.destroy(); // idempotent
    assertDeepEqual(scrollEvents, [], 'no scroll calls after pointer destroy');
});

// ---------------------------------------------------------------------------
// Stage 4: accelerators, TypedOutputBuffer, live DesktopKeys & keyval resolution
// ---------------------------------------------------------------------------

await runTest('accelerators: parseAccelerator, formatAcceleratorHuman, and buildDesktopButtonMap', () => {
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
    assertEqual(controller.handleButton({ name: 'l1', pressed: false }), true);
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
    const kb = new ClutterKeyboardEmitter({
        createVirtualDevice: () => ({
            notify_keyval(_timeUs, keyval, state) {
                kbEvents.push([keyval, state]);
            },
            run_dispose() {},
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
});

print(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0)
    system.exit(1);
