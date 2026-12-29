/**
 * Linux joydev sysfs/modalias capability parsing, gamepad qualification,
 * kernel-identical `axmap`/`btnmap` synthesis, and `struct js_event` decoding.
 */

import GLib from 'gi://GLib';

export const JS_EVENT_BUTTON = 0x01;
export const JS_EVENT_AXIS = 0x02;
export const JS_EVENT_INIT = 0x80;
export const JS_EVENT_SIZE = 8;

export const DISALLOWED_INPUT_PROPS = 0x47; // POINTER | DIRECT | BUTTONPAD | ACCELEROMETER
export const AXIS_MAX = 32767;
export const AXIS_SPAN = 65534;
export const ABS_CNT = 64;

const EV_KEY = 0x01;
const ABS_X = 0x00;
const ABS_Y = 0x01;
const ABS_Z = 0x02;
const ABS_RX = 0x03;
const ABS_RY = 0x04;
const ABS_RZ = 0x05;
const ABS_GAS = 0x09;
const ABS_BRAKE = 0x0a;
const ABS_HAT0X = 0x10;
const ABS_HAT0Y = 0x11;

const BTN_DIGI_MIN = 0x140;
const BTN_DIGI_MAX = 0x14f;
const BTN_GAMEPAD_MIN = 0x130;
const BTN_GAMEPAD_MAX = 0x13e;

export const BTN_TL2 = 0x138;
export const BTN_TR2 = 0x139;

export const HAT_AXIS_MAP = Object.freeze({
    [ABS_HAT0X]: Object.freeze({ stateKey: 'hatX', negativeCode: 0x222, positiveCode: 0x223 }),
    [ABS_HAT0Y]: Object.freeze({ stateKey: 'hatY', negativeCode: 0x220, positiveCode: 0x221 }),
});

const MODALIAS_TAG_ORDER = ['e', 'k', 'r', 'a', 'm', 'l', 's', 'f', 'w'];
const MODALIAS_TAG_INDEX = new Map(MODALIAS_TAG_ORDER.map((tag, idx) => [tag, idx]));
const ARCH_64_RE = /^(x86_64|aarch64|arm64|ppc64|s390x|riscv64|loongarch64|mips64|sparc64)/i;
const ARCH_32_RE = /^(i[3-6]86|x86|armv\d+|arm|riscv32|mips|ppc|s390)/i;
const TEXT_DECODER = new TextDecoder();

function readTrimmedFile(path) {
    try {
        const [ok, bytes] = GLib.file_get_contents(path);
        if (!ok)
            return null;
        return TEXT_DECODER.decode(bytes).trim();
    } catch {
        return null;
    }
}

/**
 * Detects whether sysfs capability bitmask words are 32-bit or 64-bit.
 *
 * @param {string[]} [words=[]] Hex words from sysfs capabilities files.
 * @param {number|null} [overrideBits=null] Explicit word bit-width override (32 or 64).
 * @param {string|null} [arch=null] Optional architecture string override.
 * @returns {32|64} Kernel `unsigned long` width in bits.
 */
export function detectKernelWordBits(words = [], overrideBits = null, arch = null) {
    if (overrideBits === 32 || overrideBits === 64)
        return overrideBits;

    for (const word of words) {
        if (typeof word === 'string' && word.length > 8)
            return 64;
    }

    const kernelArch = arch ?? readTrimmedFile('/proc/sys/kernel/arch');
    if (kernelArch) {
        if (ARCH_64_RE.test(kernelArch))
            return 64;
        if (ARCH_32_RE.test(kernelArch))
            return 32;
    }

    return GLib.SIZEOF_LONG * 8 === 64 ? 64 : 32;
}

/**
 * Parses a space-separated MSB-first sysfs capability hex bitmask into bit indices.
 *
 * @param {string} rawText Raw sysfs capability text.
 * @param {number|null} [wordBits=null] Optional 32 or 64 word width.
 * @returns {Set<number>} Set of enabled capability bit numbers.
 */
export function parseSysfsBitmask(rawText, wordBits = null) {
    const bits = new Set();
    if (typeof rawText !== 'string')
        return bits;

    const words = rawText.trim().split(/\s+/).filter(Boolean);
    if (words.length === 0)
        return bits;

    const width = detectKernelWordBits(words, wordBits);
    for (let i = 0; i < words.length; i++) {
        const word = words[words.length - 1 - i];
        if (!/^[0-9a-fA-F]+$/.test(word))
            continue;

        let val = BigInt(`0x${word}`);
        const base = i * width;
        let bit = 0;
        while (val !== 0n) {
            if ((val & 1n) !== 0n)
                bits.add(base + bit);
            val >>= 1n;
            bit++;
        }
    }

    return bits;
}

/**
 * Parses a Linux input `modalias` string into `ev`, `key`, and `abs` capability sets.
 *
 * @param {string} modalias Sysfs `device/modalias` string.
 * @returns {{ ev: Set<number>, key: Set<number>, abs: Set<number> }|null} Parsed capability sets or `null`.
 */
export function parseModaliasCapabilities(modalias) {
    if (typeof modalias !== 'string')
        return null;

    const trimmed = modalias.trim();
    const dashIdx = trimmed.indexOf('-');
    if (!trimmed.startsWith('input:') || dashIdx === -1)
        return null;

    const caps = trimmed.slice(dashIdx + 1);
    if (caps.length === 0 || caps[0] !== 'e')
        return null;

    const sections = {
        e: new Set(),
        k: new Set(),
        a: new Set(),
    };

    const hasRelTag = caps.indexOf('r', 1) !== -1;
    let currentTag = null;
    let minNextIdx = 0;
    let atBoundary = true;
    let i = 0;

    while (i < caps.length) {
        const ch = caps[i];

        if (atBoundary) {
            const tagIdx = MODALIAS_TAG_INDEX.get(ch);
            if (tagIdx !== undefined && tagIdx >= minNextIdx) {
                const isNonHexTag = ch !== 'e' && ch !== 'a' && ch !== 'f';
                const isStartE = ch === 'e' && i === 0;
                const isAbsTag =
                    ch === 'a' &&
                    caps[i + 1] !== ',' &&
                    (currentTag === 'r' || (currentTag === 'k' && !hasRelTag));
                const isFfTag = ch === 'f' && currentTag === 's';

                if (isNonHexTag || isStartE || isAbsTag || isFfTag) {
                    currentTag = ch;
                    minNextIdx = tagIdx + 1;
                    i++;
                    continue;
                }
            }
        }

        if (currentTag === null)
            return null;

        let end = i;
        while (end < caps.length && /[0-9a-fA-F]/.test(caps[end]))
            end++;

        if (end === i)
            return null;

        const targetSet = sections[currentTag];
        if (targetSet) {
            const code = Number.parseInt(caps.slice(i, end), 16);
            if (Number.isInteger(code))
                targetSet.add(code);
        }

        if (end < caps.length && caps[end] === ',') {
            i = end + 1;
            atBoundary = true;
        } else {
            i = end;
            atBoundary = false;
        }
    }

    return {
        ev: sections.e,
        key: sections.k,
        abs: sections.a,
    };
}

/**
 * Evaluates whether an input device qualifies as a gamepad for `JoydevBackend`.
 *
 * @param {{ properties?: number, ev: Set<number>, key: Set<number>, abs: Set<number> }} caps Device capabilities.
 * @returns {{ qualified: boolean, hasSticks: boolean, reason: string|null }} Qualification outcome.
 */
export function qualifyDeviceCapabilities({ properties = 0, ev, key, abs }) {
    if ((properties & DISALLOWED_INPUT_PROPS) !== 0)
        return { qualified: false, hasSticks: false, reason: 'disallowed input properties' };

    if (!ev || !ev.has(EV_KEY))
        return { qualified: false, hasSticks: false, reason: 'missing EV_KEY capability' };

    if (!key)
        return { qualified: false, hasSticks: false, reason: 'missing key capabilities' };

    for (let code = BTN_DIGI_MIN; code <= BTN_DIGI_MAX; code++) {
        if (key.has(code))
            return { qualified: false, hasSticks: false, reason: 'touch or digitizer device' };
    }

    let hasGamepadButton = false;
    for (let code = BTN_GAMEPAD_MIN; code <= BTN_GAMEPAD_MAX; code++) {
        if (key.has(code)) {
            hasGamepadButton = true;
            break;
        }
    }
    if (!hasGamepadButton)
        return { qualified: false, hasSticks: false, reason: 'no gamepad buttons' };

    const hasSticks = Boolean(abs && abs.has(ABS_X) && abs.has(ABS_Y));
    return { qualified: true, hasSticks, reason: null };
}

/**
 * Builds kernel-identical joydev `axmap` and `btnmap` tables plus stick and
 * trigger classification from evdev capability sets.
 *
 * @param {Set<number>} keySet Supported `EV_KEY` codes.
 * @param {Set<number>} absSet Supported `EV_ABS` codes.
 * @returns {{
 *   axmap: number[],
 *   btnmap: number[],
 *   stickAxes: Map<number, { stick: 'left'|'right', key: 'leftx'|'lefty'|'rightx'|'righty' }>,
 *   triggerAxes: Map<number, number>,
 *   hasSticks: boolean
 * }} Axis/button mapping tables.
 */
export function buildJoydevMaps(keySet, absSet) {
    const axmap = [];
    for (let code = 0; code < ABS_CNT; code++) {
        if (absSet.has(code))
            axmap.push(code);
    }

    const btnmap = [];
    for (let code = 0x120; code <= 0x2ff; code++) {
        if (keySet.has(code))
            btnmap.push(code);
    }
    for (let code = 0x100; code <= 0x11f; code++) {
        if (keySet.has(code))
            btnmap.push(code);
    }

    const stickAxes = new Map([
        [ABS_X, { stick: 'left', key: 'leftx' }],
        [ABS_Y, { stick: 'left', key: 'lefty' }],
        [ABS_RX, { stick: 'right', key: 'rightx' }],
        [ABS_RY, { stick: 'right', key: 'righty' }],
    ]);

    const useRightStickFallback =
        !absSet.has(ABS_RX) &&
        !absSet.has(ABS_RY) &&
        absSet.has(ABS_Z) &&
        absSet.has(ABS_RZ);

    if (useRightStickFallback) {
        stickAxes.set(ABS_Z, { stick: 'right', key: 'rightx' });
        stickAxes.set(ABS_RZ, { stick: 'right', key: 'righty' });
    }

    const triggerAxes = new Map();
    if (!btnmap.includes(BTN_TL2)) {
        if (!useRightStickFallback)
            triggerAxes.set(ABS_Z, BTN_TL2);
        triggerAxes.set(ABS_BRAKE, BTN_TL2);
    }
    if (!btnmap.includes(BTN_TR2)) {
        if (!useRightStickFallback)
            triggerAxes.set(ABS_RZ, BTN_TR2);
        triggerAxes.set(ABS_GAS, BTN_TR2);
    }

    return {
        axmap,
        btnmap,
        stickAxes,
        triggerAxes,
        hasSticks: absSet.has(ABS_X) && absSet.has(ABS_Y),
    };
}

/**
 * Inspects `/sys/class/input/<jsName>/device/` and returns qualified metadata
 * and joydev mapping tables, or `null` when rejected/unreadable.
 *
 * @param {string} sysDeviceDir Path to `/sys/class/input/<jsName>/device`.
 * @param {{ kernelWordBits?: number|null, arch?: string|null }} [options] Optional bitmask parsing overrides.
 * @returns {{
 *   name: string,
 *   properties: number,
 *   ev: Set<number>,
 *   key: Set<number>,
 *   abs: Set<number>,
 *   hasSticks: boolean,
 *   axmap: number[],
 *   btnmap: number[],
 *   stickAxes: Map<number, { stick: 'left'|'right', key: 'leftx'|'lefty'|'rightx'|'righty' }>,
 *   triggerAxes: Map<number, number>
 * }|null} Qualified device metadata or `null`.
 */
export function inspectSysfsDevice(sysDeviceDir, options = {}) {
    if (!GLib.file_test(sysDeviceDir, GLib.FileTest.IS_DIR))
        return null;

    const propsRaw = readTrimmedFile(GLib.build_filenamev([sysDeviceDir, 'properties']));
    let properties = 0;
    if (propsRaw) {
        const lastWord = propsRaw.split(/\s+/).filter(Boolean).pop();
        if (!lastWord || !/^[0-9a-fA-F]+$/.test(lastWord))
            return null;
        properties = Number.parseInt(lastWord, 16);
    }

    const modaliasRaw = readTrimmedFile(GLib.build_filenamev([sysDeviceDir, 'modalias']));
    let caps = modaliasRaw ? parseModaliasCapabilities(modaliasRaw) : null;

    if (!caps) {
        const evRaw = readTrimmedFile(GLib.build_filenamev([sysDeviceDir, 'capabilities', 'ev']));
        const keyRaw = readTrimmedFile(GLib.build_filenamev([sysDeviceDir, 'capabilities', 'key']));
        const absRaw = readTrimmedFile(GLib.build_filenamev([sysDeviceDir, 'capabilities', 'abs']));

        if (evRaw === null && keyRaw === null && absRaw === null)
            return null;

        const allWords = [evRaw ?? '', keyRaw ?? '', absRaw ?? '']
            .join(' ')
            .trim()
            .split(/\s+/)
            .filter(Boolean);
        const wordBits = detectKernelWordBits(
            allWords,
            options.kernelWordBits ?? null,
            options.arch ?? null
        );

        caps = {
            ev: parseSysfsBitmask(evRaw ?? '', wordBits),
            key: parseSysfsBitmask(keyRaw ?? '', wordBits),
            abs: parseSysfsBitmask(absRaw ?? '', wordBits),
        };
    }

    const qualification = qualifyDeviceCapabilities({
        properties,
        ev: caps.ev,
        key: caps.key,
        abs: caps.abs,
    });
    if (!qualification.qualified)
        return null;

    const name = readTrimmedFile(GLib.build_filenamev([sysDeviceDir, 'name'])) || 'Gamepad';
    const maps = buildJoydevMaps(caps.key, caps.abs);

    return {
        name,
        properties,
        ev: caps.ev,
        key: caps.key,
        abs: caps.abs,
        hasSticks: qualification.hasSticks,
        axmap: maps.axmap,
        btnmap: maps.btnmap,
        stickAxes: maps.stickAxes,
        triggerAxes: maps.triggerAxes,
    };
}

/**
 * Decodes a single 8-byte little-endian `struct js_event` frame.
 *
 * @param {DataView} view DataView backing the read buffer.
 * @param {number} [byteOffset=0] Byte offset of the 8-byte frame.
 * @returns {{ time: number, value: number, type: number, number: number, isInit: boolean }} Decoded frame.
 */
export function parseJsEventFrame(view, byteOffset = 0) {
    const time = view.getUint32(byteOffset, true);
    const value = view.getInt16(byteOffset + 4, true);
    const rawType = view.getUint8(byteOffset + 6);
    const number = view.getUint8(byteOffset + 7);
    const isInit = (rawType & JS_EVENT_INIT) !== 0;

    return {
        time,
        value,
        type: rawType & ~JS_EVENT_INIT,
        number,
        isInit,
    };
}
