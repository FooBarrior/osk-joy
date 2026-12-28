/**
 * Analog stick clamping and radial sector geometry helpers.
 *
 * Screen/Cairo coordinates place +X right, +Y down, and -90 deg at 12 o'clock,
 * increasing clockwise.
 */

export const NUM_SECTORS = 6;
export const START_OFFSET_DEG = -90;

const DEG_TO_RAD = Math.PI / 180;
const RAD_TO_DEG = 180 / Math.PI;

/**
 * Clamps an analog stick vector inside the unit circle and computes polar data.
 *
 * @param {number} x Raw horizontal axis value (-1..1, +right).
 * @param {number} y Raw vertical axis value (-1..1, +down).
 * @returns {{ x: number, y: number, r: number, angleDeg: number }} Clamped stick coordinates and polar values.
 */
export function clampStick(x, y) {
    const safeX = Number.isFinite(x) ? x : 0;
    const safeY = Number.isFinite(y) ? y : 0;
    const rawR = Math.hypot(safeX, safeY);
    const scale = rawR > 1 ? 1 / rawR : 1;

    const cx = safeX * scale;
    const cy = safeY * scale;
    const r = Math.min(1, rawR);
    const rawAngleDeg = Math.atan2(cy, cx) * RAD_TO_DEG;

    return {
        x: cx === 0 ? 0 : cx,
        y: cy === 0 ? 0 : cy,
        r,
        angleDeg: rawAngleDeg === 0 ? 0 : rawAngleDeg,
    };
}

/**
 * Maps a polar angle in degrees to a sector index [0, numSectors - 1].
 *
 * Sector 0 is centered at `startOffsetDeg`, advancing clockwise.
 *
 * @param {number} angleDeg Angle in degrees (screen/Cairo convention).
 * @param {number} [numSectors=NUM_SECTORS] Number of equal sectors.
 * @param {number} [startOffsetDeg=START_OFFSET_DEG] Center angle of sector 0 in degrees.
 * @returns {number} Sector index in [0, numSectors - 1].
 */
export function angleToSector(angleDeg, numSectors = NUM_SECTORS, startOffsetDeg = START_OFFSET_DEG) {
    if (!Number.isInteger(numSectors) || numSectors <= 0)
        throw new RangeError(`numSectors must be a positive integer, got ${numSectors}`);

    const sectorDeg = 360 / numSectors;
    const startDeg = startOffsetDeg - sectorDeg / 2;
    const wrappedDeg = (((angleDeg - startDeg) % 360) + 360) % 360;

    return Math.floor(wrappedDeg / sectorDeg) % numSectors;
}

/**
 * Computes Cairo/screen arc angles in radians for a given sector index.
 *
 * @param {number} index Sector index (0..numSectors - 1).
 * @param {number} [numSectors=NUM_SECTORS] Number of equal sectors.
 * @param {number} [startOffsetDeg=START_OFFSET_DEG] Center angle of sector 0 in degrees.
 * @returns {{ startRad: number, endRad: number, centerRad: number }} Sector arc bounds and center in radians.
 */
export function sectorArcAnglesRad(index, numSectors = NUM_SECTORS, startOffsetDeg = START_OFFSET_DEG) {
    if (!Number.isInteger(numSectors) || numSectors <= 0)
        throw new RangeError(`numSectors must be a positive integer, got ${numSectors}`);

    const sectorDeg = 360 / numSectors;
    const halfSectorDeg = sectorDeg / 2;
    const centerDeg = startOffsetDeg + index * sectorDeg;

    return {
        startRad: (centerDeg - halfSectorDeg) * DEG_TO_RAD,
        endRad: (centerDeg + halfSectorDeg) * DEG_TO_RAD,
        centerRad: centerDeg * DEG_TO_RAD,
    };
}
