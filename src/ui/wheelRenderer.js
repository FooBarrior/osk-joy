import Cairo from 'cairo';

import { NUM_SECTORS, clampStick, sectorArcAnglesRad } from '../core/geometry.js';
import { WHEEL_SECTIONS } from '../core/keymap.js';

/** Default wheel backdrop opacity matching 10% transparency. */
export const DEFAULT_WHEEL_ALPHA = 0.90;

/** Angular offset (radians) for digit corner-hint placement inside a sector. */
export const CORNER_HINT_ANGLE_OFFSET = 0.30;

/**
 * RGBA palette and backdrop RGB constants for Cairo wheel rendering.
 */
export const COLORS = Object.freeze({
    wheelBackdropRgb: Object.freeze([0.09, 0.11, 0.15]),
    wheelRingStroke: Object.freeze([1.0, 1.0, 1.0, 0.14]),
    wedgeIdle: Object.freeze([0.16, 0.19, 0.26, 0.85]),
    wedgeDimmed: Object.freeze([0.12, 0.14, 0.20, 0.70]),
    wedgePreview: Object.freeze([0.22, 0.44, 0.76, 0.55]),
    wedgeActive: Object.freeze([0.23, 0.51, 0.96, 0.82]),
    wedgeFlash: Object.freeze([0.13, 0.77, 0.42, 0.88]),
    wedgeStrokeIdle: Object.freeze([1.0, 1.0, 1.0, 0.12]),
    wedgeStrokeActive: Object.freeze([0.58, 0.79, 1.0, 0.95]),
    wedgeStrokeFlash: Object.freeze([0.53, 0.94, 0.67, 1.0]),
    hubFill: Object.freeze([0.07, 0.08, 0.12, 0.96]),
    hubStroke: Object.freeze([1.0, 1.0, 1.0, 0.16]),
    textIdle: Object.freeze([0.89, 0.92, 0.96, 0.90]),
    textDimmed: Object.freeze([0.64, 0.70, 0.78, 0.45]),
    textCorner: Object.freeze([0.76, 0.82, 0.90, 0.78]),
    textCornerActive: Object.freeze([0.96, 0.98, 1.0, 0.92]),
    textActive: Object.freeze([1.0, 1.0, 1.0, 1.0]),
    reticleActive: Object.freeze([0.38, 0.68, 1.0, 0.98]),
    reticleIdle: Object.freeze([0.82, 0.86, 0.92, 0.75]),
    reticleHalo: Object.freeze([0.05, 0.07, 0.10, 0.85]),
});

function setSourceRgba(cr, rgba) {
    cr.setSourceRGBA(rgba[0], rgba[1], rgba[2], rgba[3]);
}

function drawCenteredText(cr, text, x, y, fontSize, rgba, bold = true) {
    cr.save();
    cr.selectFontFace(
        'Sans',
        Cairo.FontSlant.NORMAL,
        bold ? Cairo.FontWeight.BOLD : Cairo.FontWeight.NORMAL
    );
    cr.setFontSize(fontSize);
    setSourceRgba(cr, rgba);

    const ext = cr.textExtents(text);
    const tx = x - (ext.xBearing + ext.width / 2);
    const ty = y - (ext.yBearing + ext.height / 2);
    cr.moveTo(tx, ty);
    cr.showText(text);
    cr.restore();
}

/**
 * Draws a filled and stroked annular wedge sector on a Cairo context.
 *
 * @param {Cairo.Context} cr Cairo drawing context.
 * @param {number} cx Wheel center X.
 * @param {number} cy Wheel center Y.
 * @param {number} innerRadius Inner hub radius.
 * @param {number} outerRadius Outer ring radius.
 * @param {number} startRad Start angle in radians.
 * @param {number} endRad End angle in radians.
 * @param {readonly number[]} fillRgba Fill `[r, g, b, a]` tuple.
 * @param {readonly number[]} strokeRgba Stroke `[r, g, b, a]` tuple.
 * @param {number} strokeWidth Line width in pixels.
 */
export function drawWedge(
    cr,
    cx,
    cy,
    innerRadius,
    outerRadius,
    startRad,
    endRad,
    fillRgba,
    strokeRgba,
    strokeWidth
) {
    cr.newPath();
    cr.arc(cx, cy, outerRadius, startRad, endRad);
    cr.arcNegative(cx, cy, innerRadius, endRad, startRad);
    cr.closePath();

    setSourceRgba(cr, fillRgba);
    cr.fillPreserve();

    cr.setLineWidth(strokeWidth);
    setSourceRgba(cr, strokeRgba);
    cr.stroke();
}

/**
 * Draws the clamped analog stick reticle dot and halo over a wheel.
 *
 * @param {Cairo.Context} cr Cairo drawing context.
 * @param {number} cx Wheel center X.
 * @param {number} cy Wheel center Y.
 * @param {number} maxRadius Maximum reticle displacement radius.
 * @param {{ x?: number, y?: number }|null|undefined} stick Normalized stick coordinates.
 */
export function drawStickReticle(cr, cx, cy, maxRadius, stick) {
    const clamped = clampStick(stick?.x ?? 0, stick?.y ?? 0);
    const rx = cx + clamped.x * maxRadius;
    const ry = cy + clamped.y * maxRadius;
    const dotRadius = Math.max(4, maxRadius * 0.075);
    const active = clamped.r >= 0.25;

    cr.save();
    cr.newPath();
    cr.arc(rx, ry, dotRadius + 2.5, 0, Math.PI * 2);
    setSourceRgba(cr, COLORS.reticleHalo);
    cr.fill();

    cr.newPath();
    cr.arc(rx, ry, dotRadius, 0, Math.PI * 2);
    setSourceRgba(cr, active ? COLORS.reticleActive : COLORS.reticleIdle);
    cr.fill();
    cr.restore();
}

function paintLeftSectors(cr, cx, cy, innerRadius, outerRadius, labelRadius, state, uiFontSize) {
    const scale = uiFontSize / 12;
    const fontSize = Math.max(11, outerRadius * 0.145) * scale;

    for (let i = 0; i < NUM_SECTORS; i++) {
        const { startRad, endRad, centerRad } = sectorArcAnglesRad(i);
        const active = state.layer1 === i;

        drawWedge(
            cr,
            cx,
            cy,
            innerRadius,
            outerRadius,
            startRad,
            endRad,
            active ? COLORS.wedgeActive : COLORS.wedgeIdle,
            active ? COLORS.wedgeStrokeActive : COLORS.wedgeStrokeIdle,
            active ? 2.2 : 1.2
        );

        const lx = cx + Math.cos(centerRad) * labelRadius;
        const ly = cy + Math.sin(centerRad) * labelRadius;
        const label = WHEEL_SECTIONS[i]?.label ?? '';
        drawCenteredText(
            cr,
            label,
            lx,
            ly,
            fontSize,
            active ? COLORS.textActive : COLORS.textIdle,
            true
        );
    }
}

function paintRightSectors(
    cr,
    cx,
    cy,
    innerRadius,
    outerRadius,
    labelRadius,
    state,
    flashState,
    keymap,
    uiFontSize
) {
    const { layer1, layer2Preview, armedLayer2, modifiers } = state;
    const symbols = layer1 !== null ? keymap.getLayer2Symbols(layer1, modifiers) : null;
    const activeLayer2 = armedLayer2 ?? layer2Preview;
    const scale = uiFontSize / 12;
    const symbolFontSize = Math.max(14, outerRadius * 0.21) * scale;
    const splitMainFontSize = Math.max(14, outerRadius * 0.215) * scale;
    const cornerFontSize = Math.max(10, outerRadius * 0.115) * scale;
    const placeholderFontSize = Math.max(16, outerRadius * 0.22) * scale;
    const splitMainRadius = innerRadius + (outerRadius - innerRadius) * 0.44;
    const cornerRadius = innerRadius + (outerRadius - innerRadius) * 0.78;

    for (let i = 0; i < NUM_SECTORS; i++) {
        const { startRad, endRad, centerRad } = sectorArcAnglesRad(i);
        const isFlashing =
            flashState?.type === 'symbol' &&
            flashState.layer2 === i &&
            (layer1 === null || layer1 === flashState.layer1);
        const isArmed = symbols !== null && armedLayer2 === i;
        const isPreview = symbols !== null && !isArmed && layer2Preview === i;

        let fillRgba = symbols ? COLORS.wedgeIdle : COLORS.wedgeDimmed;
        let strokeRgba = COLORS.wedgeStrokeIdle;
        let strokeWidth = 1.2;

        if (isFlashing) {
            fillRgba = COLORS.wedgeFlash;
            strokeRgba = COLORS.wedgeStrokeFlash;
            strokeWidth = 2.4;
        } else if (isArmed) {
            fillRgba = COLORS.wedgeActive;
            strokeRgba = COLORS.wedgeStrokeActive;
            strokeWidth = 2.2;
        } else if (isPreview) {
            fillRgba = COLORS.wedgePreview;
            strokeRgba = COLORS.wedgeStrokeActive;
            strokeWidth = 1.8;
        }

        drawWedge(
            cr,
            cx,
            cy,
            innerRadius,
            outerRadius,
            startRad,
            endRad,
            fillRgba,
            strokeRgba,
            strokeWidth
        );

        if (!symbols) {
            const lx = cx + Math.cos(centerRad) * labelRadius;
            const ly = cy + Math.sin(centerRad) * labelRadius;
            drawCenteredText(
                cr,
                '·',
                lx,
                ly,
                placeholderFontSize,
                COLORS.textDimmed,
                true
            );
            continue;
        }

        const entry = symbols[i];
        const display = entry?.display ?? '';
        const cornerDisplay = entry?.cornerDisplay ?? null;
        const highlighted = isFlashing || isArmed || activeLayer2 === i;
        const textColor = highlighted ? COLORS.textActive : COLORS.textIdle;

        if (cornerDisplay !== null) {
            const mx = cx + Math.cos(centerRad) * splitMainRadius;
            const my = cy + Math.sin(centerRad) * splitMainRadius;
            drawCenteredText(cr, display, mx, my, splitMainFontSize, textColor, true);

            const cornerAngle = centerRad + CORNER_HINT_ANGLE_OFFSET;
            const kx = cx + Math.cos(cornerAngle) * cornerRadius;
            const ky = cy + Math.sin(cornerAngle) * cornerRadius;
            drawCenteredText(
                cr,
                cornerDisplay,
                kx,
                ky,
                cornerFontSize,
                highlighted ? COLORS.textCornerActive : COLORS.textCorner,
                false
            );
        } else {
            const lx = cx + Math.cos(centerRad) * labelRadius;
            const ly = cy + Math.sin(centerRad) * labelRadius;
            drawCenteredText(cr, display, lx, ly, symbolFontSize, textColor, true);
        }
    }
}

/**
 * Paints either the left (Layer 1) or right (Layer 2) radial wheel onto an
 * `St.DrawingArea`, always disposing its Cairo context in a `finally` block.
 *
 * @param {import('gi://St').default.DrawingArea} area Drawing area being repainted.
 * @param {'left'|'right'} which Which wheel to render.
 * @param {{
 *   state: {
 *     leftStick: { x: number, y: number },
 *     rightStick: { x: number, y: number },
 *     layer1: number|null,
 *     layer2Preview: number|null,
 *     armedLayer2: number|null,
 *     modifiers: { shift: boolean, control: boolean, alt: boolean, super: boolean }
 *   },
 *   flashState: { type: string, layer1?: number, layer2?: number }|null,
 *   keymap: import('../core/keymap.js').Keymap,
 *   wheelBgAlpha?: number,
 *   uiFontSize?: number,
 *   showStickPosition?: boolean
 * }} context Wheel render state and visual parameters.
 */
export function paintWheel(area, which, context) {
    if (!area || !context)
        return;

    const [width, height] = area.get_surface_size();
    const cr = area.get_context();
    if (!cr)
        return;

    const {
        state,
        flashState = null,
        keymap,
        wheelBgAlpha = DEFAULT_WHEEL_ALPHA,
        uiFontSize = 12,
        showStickPosition = false,
    } = context;

    try {
        const cx = width / 2;
        const cy = height / 2;
        const outerRadius = Math.min(width, height) * 0.44;
        const innerRadius = outerRadius * 0.30;
        const labelRadius = (innerRadius + outerRadius) * 0.54;

        const ringAlpha = COLORS.wheelRingStroke[3] * Math.min(1, wheelBgAlpha / DEFAULT_WHEEL_ALPHA);
        cr.newPath();
        cr.arc(cx, cy, outerRadius + 4, 0, Math.PI * 2);
        setSourceRgba(cr, [...COLORS.wheelBackdropRgb, wheelBgAlpha]);
        cr.fillPreserve();
        cr.setLineWidth(1.5);
        setSourceRgba(cr, [
            COLORS.wheelRingStroke[0],
            COLORS.wheelRingStroke[1],
            COLORS.wheelRingStroke[2],
            ringAlpha,
        ]);
        cr.stroke();

        if (which === 'left') {
            paintLeftSectors(cr, cx, cy, innerRadius, outerRadius, labelRadius, state, uiFontSize);
        } else {
            paintRightSectors(
                cr,
                cx,
                cy,
                innerRadius,
                outerRadius,
                labelRadius,
                state,
                flashState,
                keymap,
                uiFontSize
            );
        }

        cr.newPath();
        cr.arc(cx, cy, innerRadius - 2, 0, Math.PI * 2);
        setSourceRgba(cr, COLORS.hubFill);
        cr.fillPreserve();
        cr.setLineWidth(1.2);
        setSourceRgba(cr, COLORS.hubStroke);
        cr.stroke();

        const hubText = which === 'left' ? 'L1' : 'L2';
        const scale = uiFontSize / 12;
        drawCenteredText(
            cr,
            hubText,
            cx,
            cy,
            Math.max(10, outerRadius * 0.13) * scale,
            COLORS.textDimmed,
            true
        );

        if (showStickPosition) {
            const stick = which === 'left' ? state.leftStick : state.rightStick;
            drawStickReticle(cr, cx, cy, outerRadius * 0.90, stick);
        }
    } finally {
        cr.$dispose();
    }
}
