import Cairo from 'cairo';
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { NUM_SECTORS, clampStick, sectorArcAnglesRad } from '../core/geometry.js';
import { DPAD_KEY_MAP } from '../core/activation.js';
import { FACE_BUTTON_GLYPHS, FACE_BUTTON_ORDER, WHEEL_SECTIONS } from '../core/keymap.js';

const WHEEL_SIZE_PX = 260;
const BOTTOM_MARGIN_PX = 28;
const FLASH_DURATION_MS = 180;

const DPAD_KEY_TO_DIR = Object.freeze(
    Object.fromEntries(
        Object.entries(DPAD_KEY_MAP).map(([dir, keyName]) => [keyName, dir])
    )
);

const MODIFIER_PILLS = Object.freeze([
    Object.freeze({ key: 'shift', label: 'LT Shift' }),
    Object.freeze({ key: 'control', label: 'RT Ctrl' }),
    Object.freeze({ key: 'alt', label: 'LB Alt' }),
    Object.freeze({ key: 'super', label: 'RB Win' }),
]);

const MODIFIER_DISPLAY_ORDER = Object.freeze([
    Object.freeze({ key: 'control', label: 'Ctrl' }),
    Object.freeze({ key: 'alt', label: 'Alt' }),
    Object.freeze({ key: 'super', label: 'Win' }),
    Object.freeze({ key: 'shift', label: 'Shift' }),
]);

const COLORS = Object.freeze({
    wheelRingStroke: [1.0, 1.0, 1.0, 0.14],
    wedgeIdle: [0.16, 0.19, 0.26, 0.85],
    wedgeDimmed: [0.12, 0.14, 0.20, 0.70],
    wedgePreview: [0.22, 0.44, 0.76, 0.55],
    wedgeActive: [0.23, 0.51, 0.96, 0.82],
    wedgeFlash: [0.13, 0.77, 0.42, 0.88],
    wedgeStrokeIdle: [1.0, 1.0, 1.0, 0.12],
    wedgeStrokeActive: [0.58, 0.79, 1.0, 0.95],
    wedgeStrokeFlash: [0.53, 0.94, 0.67, 1.0],
    hubFill: [0.07, 0.08, 0.12, 0.96],
    hubStroke: [1.0, 1.0, 1.0, 0.16],
    textIdle: [0.89, 0.92, 0.96, 0.90],
    textDimmed: [0.64, 0.70, 0.78, 0.45],
    textCorner: [0.76, 0.82, 0.90, 0.78],
    textCornerActive: [0.96, 0.98, 1.0, 0.92],
    textActive: [1.0, 1.0, 1.0, 1.0],
    reticleActive: [0.38, 0.68, 1.0, 0.98],
    reticleIdle: [0.82, 0.86, 0.92, 0.75],
    reticleHalo: [0.05, 0.07, 0.10, 0.85],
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

function drawWedge(cr, cx, cy, innerRadius, outerRadius, startRad, endRad, fillRgba, strokeRgba, strokeWidth) {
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

function drawStickReticle(cr, cx, cy, maxRadius, stick) {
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

function cloneDefaultState() {
    return {
        leftStick: { x: 0, y: 0, r: 0, angleDeg: 0 },
        rightStick: { x: 0, y: 0, r: 0, angleDeg: 0 },
        layer1: null,
        layer2Preview: null,
        armedLayer2: null,
        modifiers: {
            shift: false,
            control: false,
            alt: false,
            super: false,
        },
        nonShiftModifierActive: false,
        activeButtons: [],
        activeDpad: null,
    };
}

/**
 * Non-focus-stealing, click-through two-wheel radial keyboard overlay.
 */
export class WheelOverlay {
    /**
     * @param {import('../core/keymap.js').Keymap} keymap Keymap instance used to resolve Layer 2 symbols.
     */
    constructor(keymap) {
        this._keymap = keymap;
        this._destroyed = false;
        this._unredirectDisabled = false;
        this._bgTransparency = 10;
        this._wheelBgAlpha = 0.90;
        this._showTypedOutput = true;
        this._uiFontSize = 12;
        this._typedOutputFontSize = 15;
        this._typedText = '';
        this._typedBox = null;
        this._typedLabel = null;
        this._controlsDeck = null;
        this._state = cloneDefaultState();
        this._connectionStatus = {
            connected: false,
            deviceName: null,
            available: true,
            errorReason: null,
        };
        this._flashState = null;
        this._flashTimeoutId = 0;

        this.actor = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            reactive: false,
            can_focus: false,
            visible: false,
            style_class: 'osk-joy-overlay',
        });

        this._buildUi();
        Main.uiGroup.add_child(this.actor);

        const onSizeChanged = () => {
            if (this.actor.visible)
                this._updatePosition();
        };
        this._widthSignalId = this.actor.connect('notify::width', onSizeChanged);
        this._heightSignalId = this.actor.connect('notify::height', onSizeChanged);
        this._monitorsSignalId = Main.layoutManager.connect('monitors-changed', onSizeChanged);

        this._renderStatus();
        this._renderPreview();
        this._renderControls();
    }

    /**
     * Shows the overlay at the primary monitor bottom-center and raises it above siblings.
     */
    show() {
        if (this._destroyed)
            return;

        this._disableUnredirect();
        this.actor.visible = true;
        this._updatePosition();
        Main.uiGroup.set_child_above_sibling(this.actor, null);
        this._queueRepaint();
    }

    /**
     * Hides the overlay without stealing focus.
     */
    hide() {
        if (this._destroyed)
            return;

        this._clearFlashTimeout();
        this._flashState = null;
        this.actor.visible = false;
        this._restoreUnredirect();
        this._renderPreview();
        this._renderControls();
    }

    /**
     * Toggles overlay visibility and returns the new visibility state.
     *
     * @returns {boolean} True if now visible.
     */
    toggle() {
        if (this._destroyed)
            return false;

        if (this.isVisible())
            this.hide();
        else
            this.show();

        return this.isVisible();
    }

    /**
     * Returns whether the overlay is currently visible.
     *
     * @returns {boolean} Visibility state.
     */
    isVisible() {
        return !this._destroyed && this.actor.visible;
    }

    /**
     * Updates stick coordinates, layer selection, modifiers, D-pad, and face buttons.
     *
     * @param {{
     *   leftStick: { x: number, y: number, r?: number, angleDeg?: number },
     *   rightStick: { x: number, y: number, r?: number, angleDeg?: number },
     *   layer1: number|null,
     *   layer2Preview: number|null,
     *   armedLayer2: number|null,
     *   modifiers?: { shift?: boolean, control?: boolean, alt?: boolean, super?: boolean },
     *   nonShiftModifierActive?: boolean,
     *   activeButtons?: string[],
     *   activeDpad?: string|null
     * }} state Activation state snapshot.
     */
    updateState(state) {
        if (this._destroyed || !state)
            return;

        const modifiers = {
            shift: Boolean(state.modifiers?.shift),
            control: Boolean(state.modifiers?.control),
            alt: Boolean(state.modifiers?.alt),
            super: Boolean(state.modifiers?.super),
        };
        this._state = {
            leftStick: { ...(state.leftStick ?? { x: 0, y: 0, r: 0, angleDeg: 0 }) },
            rightStick: { ...(state.rightStick ?? { x: 0, y: 0, r: 0, angleDeg: 0 }) },
            layer1: state.layer1 ?? null,
            layer2Preview: state.layer2Preview ?? null,
            armedLayer2: state.armedLayer2 ?? null,
            modifiers,
            nonShiftModifierActive: Boolean(
                state.nonShiftModifierActive ??
                    (modifiers.control || modifiers.alt || modifiers.super)
            ),
            activeButtons: Array.isArray(state.activeButtons) ? [...state.activeButtons] : [],
            activeDpad: state.activeDpad ?? null,
        };

        this._renderPreview();
        this._renderControls();
        this._queueRepaint();
    }

    /**
     * Updates the header gamepad connection / backend availability badge.
     *
     * @param {{
     *   connected?: boolean,
     *   deviceName?: string|null,
     *   available?: boolean,
     *   errorReason?: string|null
     * }} status Connection status descriptor.
     */
    setConnectionStatus(status) {
        if (this._destroyed || !status)
            return;

        this._connectionStatus = {
            connected: Boolean(status.connected),
            deviceName: status.deviceName ?? null,
            available: status.available !== false,
            errorReason: status.errorReason ?? null,
        };
        this._renderStatus();
    }

    /**
     * Shows or hides the Looking Glass typed-output preview bar.
     *
     * @param {boolean} enabled Whether the typed-output bar should be visible.
     */
    setShowTypedOutput(enabled) {
        if (this._destroyed)
            return;

        this._showTypedOutput = Boolean(enabled);
        if (this._typedBox)
            this._typedBox.visible = this._showTypedOutput;

        if (this.actor.visible)
            this._updatePosition();
    }

    /**
     * Updates the typed-output preview text with a prompt prefix and cursor.
     *
     * @param {string} text Current typed buffer contents.
     */
    setTypedText(text) {
        if (this._destroyed)
            return;

        const next = typeof text === 'string' ? text : '';
        this._typedText = next;
        if (this._typedLabel)
            this._typedLabel.text = next.length > 0 ? `▸ ${next}_` : '▸ _';
    }

    /**
     * Scales overlay UI text and Cairo wheel labels proportionally (`10..22 px`).
     *
     * @param {number} px Base UI font size in pixels.
     */
    setUiFontSize(px) {
        if (this._destroyed)
            return;

        const raw = typeof px === 'number' && Number.isFinite(px) ? px : 12;
        const clamped = Math.max(10, Math.min(22, Math.round(raw)));
        this._uiFontSize = clamped;
        this._applyUiFontSize();
        this._queueRepaint();

        if (this.actor.visible)
            this._updatePosition();
    }

    /**
     * Updates the typed-output preview font size (`10..32 px`).
     *
     * @param {number} px Font size in pixels.
     */
    setTypedOutputFontSize(px) {
        if (this._destroyed)
            return;

        const raw = typeof px === 'number' && Number.isFinite(px) ? px : 15;
        const clamped = Math.max(10, Math.min(32, Math.round(raw)));
        this._typedOutputFontSize = clamped;

        if (this._typedLabel)
            this._typedLabel.style = `font-size: ${clamped}px;`;

        if (this.actor.visible)
            this._updatePosition();
    }

    /**
     * Updates the backdrop transparency for the overlay, typed box, controls deck, and wheel backgrounds.
     *
     * @param {number} percent Transparency percentage (`0..100`).
     */
    setTransparency(percent) {
        if (this._destroyed)
            return;

        const raw = typeof percent === 'number' && Number.isFinite(percent) ? percent : 10;
        const clamped = Math.max(0, Math.min(100, raw));
        const alpha = Math.max(0, Math.min(1, 1 - clamped / 100));
        const controlsAlpha = alpha * 0.80;
        const typedAlpha = alpha * 0.86;

        this._bgTransparency = clamped;
        this._wheelBgAlpha = alpha;
        this.actor.style =
            `background-color: rgba(18, 20, 26, ${alpha.toFixed(2)}); ` +
            `border-color: rgba(255, 255, 255, ${(0.14 * alpha).toFixed(2)}); ` +
            `box-shadow: 0 14px 36px rgba(0, 0, 0, ${(0.55 * alpha).toFixed(2)});`;
        if (this._typedBox) {
            this._typedBox.style =
                `background-color: rgba(34, 38, 48, ${typedAlpha.toFixed(2)}); ` +
                `border-color: rgba(255, 255, 255, ${(0.14 * alpha).toFixed(2)});`;
        }
        if (this._controlsDeck) {
            this._controlsDeck.style =
                `background-color: rgba(12, 15, 22, ${controlsAlpha.toFixed(2)}); ` +
                `border-color: rgba(255, 255, 255, ${(0.09 * alpha).toFixed(2)});`;
        }
        this._queueRepaint();
    }

    /**
     * Briefly highlights the emitted wedge on the right wheel and updates preview.
     *
     * @param {number} layer1 Emitted Layer 1 section index.
     * @param {number} layer2 Emitted Layer 2 symbol index.
     */
    flashEmitted(layer1, layer2) {
        this._startFlash({ type: 'symbol', layer1, layer2 });
    }

    /**
     * Briefly highlights an activated face button and displays its emitted label.
     *
     * @param {string} button Logical face button name (`'y'|'x'|'a'|'b'`).
     * @param {string} label Display label of the emitted binding.
     */
    flashButton(button, label) {
        this._startFlash({ type: 'button', button, label });
    }

    /**
     * Briefly displays an emitted action (such as D-pad navigation) in the preview badge.
     *
     * @param {string} label Action key name or label.
     */
    flashAction(label) {
        this._startFlash({ type: 'action', label });
    }

    _startFlash(flashState) {
        if (this._destroyed)
            return;

        this._clearFlashTimeout();
        this._flashState = flashState;
        this._renderPreview();
        this._renderControls();
        this._queueRepaint();

        this._flashTimeoutId = GLib.timeout_add(
            GLib.PRIORITY_DEFAULT,
            FLASH_DURATION_MS,
            () => {
                this._flashTimeoutId = 0;
                this._flashState = null;
                if (!this._destroyed) {
                    this._renderPreview();
                    this._renderControls();
                    this._queueRepaint();
                }
                return GLib.SOURCE_REMOVE;
            }
        );
    }

    /**
     * Synchronously cleans up timers, signals, and actor hierarchy.
     */
    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._clearFlashTimeout();
        this._flashState = null;
        this._restoreUnredirect();

        if (this._leftRepaintId) {
            this._leftWheel.disconnect(this._leftRepaintId);
            this._leftRepaintId = 0;
        }
        if (this._rightRepaintId) {
            this._rightWheel.disconnect(this._rightRepaintId);
            this._rightRepaintId = 0;
        }
        if (this._widthSignalId) {
            this.actor.disconnect(this._widthSignalId);
            this._widthSignalId = 0;
        }
        if (this._heightSignalId) {
            this.actor.disconnect(this._heightSignalId);
            this._heightSignalId = 0;
        }
        if (this._monitorsSignalId) {
            Main.layoutManager.disconnect(this._monitorsSignalId);
            this._monitorsSignalId = 0;
        }

        const parent = this.actor.get_parent();
        if (parent)
            parent.remove_child(this.actor);

        this._dpadLabels?.clear();
        this._modPills?.clear();
        this._faceButtons?.clear();
        this._typedBox = null;
        this._typedLabel = null;
        this._statusLabel = null;
        this._previewLabel = null;
        this._hintLabel = null;
        this._controlsDeck = null;
        this.actor.destroy();
    }

    _buildUi() {
        const header = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: false,
            can_focus: false,
            style_class: 'osk-joy-header',
            x_expand: true,
        });

        this._statusLabel = new St.Label({
            text: '',
            reactive: false,
            can_focus: false,
            style_class: 'osk-joy-status',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._previewLabel = new St.Label({
            text: '',
            reactive: false,
            can_focus: false,
            style_class: 'osk-joy-preview',
            y_align: Clutter.ActorAlign.CENTER,
        });

        header.add_child(this._statusLabel);
        header.add_child(this._previewLabel);
        this.actor.add_child(header);

        this._typedBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: false,
            can_focus: false,
            visible: this._showTypedOutput,
            style_class: 'osk-joy-typed-box',
            x_expand: true,
        });

        this._typedLabel = new St.Label({
            text: '▸ _',
            reactive: false,
            can_focus: false,
            style_class: 'osk-joy-typed-text',
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._typedLabel.clutter_text.set_single_line_mode(true);
        this._typedLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.START);
        this._typedBox.add_child(this._typedLabel);
        this.actor.add_child(this._typedBox);

        const wheelsBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: false,
            can_focus: false,
            x_align: Clutter.ActorAlign.CENTER,
            style_class: 'osk-joy-wheels',
        });

        this._leftWheel = new St.DrawingArea({
            width: WHEEL_SIZE_PX,
            height: WHEEL_SIZE_PX,
            reactive: false,
            can_focus: false,
            style_class: 'osk-joy-wheel',
        });
        this._rightWheel = new St.DrawingArea({
            width: WHEEL_SIZE_PX,
            height: WHEEL_SIZE_PX,
            reactive: false,
            can_focus: false,
            style_class: 'osk-joy-wheel',
        });

        this._leftRepaintId = this._leftWheel.connect('repaint', (area) => {
            this._paintWheel(area, 'left');
        });
        this._rightRepaintId = this._rightWheel.connect('repaint', (area) => {
            this._paintWheel(area, 'right');
        });

        wheelsBox.add_child(this._leftWheel);
        wheelsBox.add_child(this._rightWheel);
        this.actor.add_child(wheelsBox);

        this._controlsDeck = this._buildControlsDeck();
        this.actor.add_child(this._controlsDeck);

        this._hintLabel = new St.Label({
            text: 'Guide+✕: Toggle  •  L-Stick: Section  •  R-Stick: Symbol  •  LT/RT/LB/RB: Mods  •  D-Pad: Arrows',
            reactive: false,
            can_focus: false,
            style_class: 'osk-joy-hint',
            x_expand: true,
        });
        this.actor.add_child(this._hintLabel);

        this._applyUiFontSize();
        this.setTypedOutputFontSize(this._typedOutputFontSize);
    }

    _applyUiFontSize() {
        const basePx = this._uiFontSize;
        const subPx = Math.max(9, Math.round(11 * (basePx / 12)));
        const baseStyle = `font-size: ${basePx}px;`;
        const subStyle = `font-size: ${subPx}px;`;

        if (this._statusLabel)
            this._statusLabel.style = baseStyle;
        if (this._previewLabel)
            this._previewLabel.style = baseStyle;
        if (this._hintLabel)
            this._hintLabel.style = subStyle;

        if (this._dpadLabels) {
            for (const label of this._dpadLabels.values())
                label.style = subStyle;
        }
        if (this._modPills) {
            for (const pill of this._modPills.values())
                pill.style = subStyle;
        }
        if (this._faceButtons) {
            for (const { glyph, label } of this._faceButtons.values()) {
                glyph.style = subStyle;
                label.style = subStyle;
            }
        }
    }

    _buildControlsDeck() {
        const deck = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: false,
            can_focus: false,
            x_align: Clutter.ActorAlign.CENTER,
            style_class: 'osk-joy-controls',
        });

        deck.add_child(this._buildDpadSection());
        deck.add_child(this._buildModifierStrip());
        deck.add_child(this._buildFaceDiamond());

        return deck;
    }

    _buildDpadSection() {
        const dpad = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            reactive: false,
            can_focus: false,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'osk-joy-dpad',
        });

        this._dpadLabels = new Map();

        const makeDpadKey = (dir, glyph) => {
            const label = new St.Label({
                text: glyph,
                reactive: false,
                can_focus: false,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'osk-joy-dpad-key',
            });
            this._dpadLabels.set(dir, label);
            return label;
        };

        const makeRow = (children) => {
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                reactive: false,
                can_focus: false,
                x_align: Clutter.ActorAlign.CENTER,
                style_class: 'osk-joy-dpad-row',
            });
            for (const child of children)
                row.add_child(child);
            return row;
        };

        const centerSpacer = new St.Widget({
            reactive: false,
            can_focus: false,
            style_class: 'osk-joy-dpad-center',
        });

        dpad.add_child(makeRow([makeDpadKey('dpup', '▲')]));
        dpad.add_child(makeRow([makeDpadKey('dpleft', '◀'), centerSpacer, makeDpadKey('dpright', '▶')]));
        dpad.add_child(makeRow([makeDpadKey('dpdown', '▼')]));

        return dpad;
    }

    _buildModifierStrip() {
        const strip = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: false,
            can_focus: false,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'osk-joy-modifiers',
        });

        this._modPills = new Map();
        for (const { key, label } of MODIFIER_PILLS) {
            const pill = new St.Label({
                text: label,
                reactive: false,
                can_focus: false,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'osk-joy-mod-pill',
            });
            this._modPills.set(key, pill);
            strip.add_child(pill);
        }

        return strip;
    }

    _buildFaceDiamond() {
        const diamond = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            reactive: false,
            can_focus: false,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'osk-joy-diamond',
        });

        this._faceButtons = new Map();

        const makeFaceButton = (button) => {
            const box = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                reactive: false,
                can_focus: false,
                x_align: Clutter.ActorAlign.CENTER,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'osk-joy-face-btn',
            });
            const glyph = new St.Label({
                text: FACE_BUTTON_GLYPHS[button],
                reactive: false,
                can_focus: false,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'osk-joy-face-glyph',
            });
            const label = new St.Label({
                text: '',
                reactive: false,
                can_focus: false,
                y_align: Clutter.ActorAlign.CENTER,
                style_class: 'osk-joy-face-label',
            });
            box.add_child(glyph);
            box.add_child(label);
            this._faceButtons.set(button, { box, glyph, label });
            return box;
        };

        const makeRow = (buttons, extraClass = '') => {
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                reactive: false,
                can_focus: false,
                x_align: Clutter.ActorAlign.CENTER,
                style_class: extraClass ? `osk-joy-diamond-row ${extraClass}` : 'osk-joy-diamond-row',
            });
            for (const button of buttons)
                row.add_child(makeFaceButton(button));
            return row;
        };

        diamond.add_child(makeRow(['y']));
        diamond.add_child(makeRow(['x', 'b'], 'osk-joy-diamond-mid'));
        diamond.add_child(makeRow(['a']));

        return diamond;
    }

    _updatePosition() {
        const workArea = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const [, natWidth] = this.actor.get_preferred_width(-1);
        const [, natHeight] = this.actor.get_preferred_height(-1);
        const width = Math.max(this.actor.width, natWidth);
        const height = Math.max(this.actor.height, natHeight);

        const x = Math.max(
            workArea.x,
            Math.round(workArea.x + (workArea.width - width) / 2)
        );
        const y = Math.max(
            workArea.y,
            Math.round(workArea.y + workArea.height - height - BOTTOM_MARGIN_PX)
        );

        if (this.actor.x !== x || this.actor.y !== y)
            this.actor.set_position(x, y);
    }

    _renderStatus() {
        const { connected, deviceName, available, errorReason } = this._connectionStatus;

        this._statusLabel.remove_style_class_name('osk-joy-status-connected');
        this._statusLabel.remove_style_class_name('osk-joy-status-disconnected');
        this._statusLabel.remove_style_class_name('osk-joy-status-unavailable');

        if (!available) {
            this._statusLabel.text = errorReason || 'Gamepad backend unavailable';
            this._statusLabel.add_style_class_name('osk-joy-status-unavailable');
            return;
        }

        if (connected) {
            this._statusLabel.text = `Connected: ${deviceName || 'Gamepad'}`;
            this._statusLabel.add_style_class_name('osk-joy-status-connected');
            return;
        }

        this._statusLabel.text = 'No gamepad connected';
        this._statusLabel.add_style_class_name('osk-joy-status-disconnected');
    }

    _formatActiveModifiers() {
        const mods = this._state.modifiers ?? {};
        const active = [];
        for (const { key, label } of MODIFIER_DISPLAY_ORDER) {
            if (mods[key])
                active.push(label);
        }
        return active.join('+');
    }

    _resolveFlashLabel() {
        if (!this._flashState)
            return '';

        if (this._flashState.type === 'symbol') {
            const emitted = this._keymap?.resolveSymbol(
                this._flashState.layer1,
                this._flashState.layer2
            );
            return emitted ? emitted.display : '';
        }

        return this._flashState.label ?? '';
    }

    _renderPreview() {
        const { layer1, layer2Preview, armedLayer2 } = this._state;
        const activeLayer2 = armedLayer2 ?? layer2Preview;
        const modText = this._formatActiveModifiers();

        if (this._flashState) {
            const emittedText = this._resolveFlashLabel();
            this._previewLabel.add_style_class_name('osk-joy-preview-flashing');
            if (emittedText)
                this._previewLabel.text = modText ? `Emitted: ${modText}+${emittedText}` : `Emitted: ${emittedText}`;
            else
                this._previewLabel.text = 'Emitted';
            return;
        }

        this._previewLabel.remove_style_class_name('osk-joy-preview-flashing');

        if (layer1 === null) {
            this._previewLabel.text = modText || 'Idle';
            return;
        }

        const sectionLabel = WHEEL_SECTIONS[layer1]?.label ?? `L1:${layer1}`;
        if (activeLayer2 === null) {
            this._previewLabel.text = modText
                ? `${modText} · ${sectionLabel}`
                : `Section: ${sectionLabel}`;
            return;
        }

        const entry = this._keymap?.resolveSymbol(layer1, activeLayer2);
        const detail = entry ? `${sectionLabel} → ${entry.display}` : sectionLabel;
        this._previewLabel.text = modText ? `${modText} · ${detail}` : detail;
    }

    _renderControls() {
        const { layer1, modifiers, activeButtons, activeDpad } = this._state;
        const flashedDpad =
            this._flashState?.type === 'action'
                ? DPAD_KEY_TO_DIR[this._flashState.label] ?? null
                : null;

        for (const [dir, pill] of this._dpadLabels) {
            const active = activeDpad === dir || flashedDpad === dir;
            if (active)
                pill.add_style_class_name('osk-joy-dpad-active');
            else
                pill.remove_style_class_name('osk-joy-dpad-active');
        }

        for (const [mod, pill] of this._modPills) {
            if (modifiers[mod])
                pill.add_style_class_name('osk-joy-mod-active');
            else
                pill.remove_style_class_name('osk-joy-mod-active');
        }

        const bindings = this._keymap?.getFaceButtonBindings(layer1) ?? [];
        const bindingMap = new Map(bindings.map((b) => [b.button, b]));
        const flashedButton =
            this._flashState?.type === 'button' ? this._flashState.button : null;

        for (const button of FACE_BUTTON_ORDER) {
            const ui = this._faceButtons.get(button);
            if (!ui)
                continue;

            const binding = bindingMap.get(button);
            const visible = binding ? binding.visible !== false : false;
            ui.label.text = visible ? binding.label : '';

            if (visible)
                ui.box.remove_style_class_name('osk-joy-face-hidden');
            else
                ui.box.add_style_class_name('osk-joy-face-hidden');

            const active =
                visible && (activeButtons.includes(button) || flashedButton === button);
            if (active)
                ui.box.add_style_class_name('osk-joy-face-active');
            else
                ui.box.remove_style_class_name('osk-joy-face-active');
        }
    }

    _queueRepaint() {
        if (this._destroyed)
            return;

        this._leftWheel.queue_repaint();
        this._rightWheel.queue_repaint();
    }

    _clearFlashTimeout() {
        if (!this._flashTimeoutId)
            return;

        GLib.source_remove(this._flashTimeoutId);
        this._flashTimeoutId = 0;
    }

    /**
     * Disables Mutter fullscreen unredirection while the overlay is visible.
     */
    _disableUnredirect() {
        if (this._unredirectDisabled)
            return;
        global.compositor?.disable_unredirect?.();
        this._unredirectDisabled = true;
    }

    /**
     * Restores Mutter fullscreen unredirection when the overlay is hidden or destroyed.
     */
    _restoreUnredirect() {
        if (!this._unredirectDisabled)
            return;
        this._unredirectDisabled = false;
        global.compositor?.enable_unredirect?.();
    }

    _paintWheel(area, side) {
        if (this._destroyed)
            return;

        const [width, height] = area.get_surface_size();
        const cr = area.get_context();

        try {
            const cx = width / 2;
            const cy = height / 2;
            const outerRadius = Math.min(width, height) * 0.44;
            const innerRadius = outerRadius * 0.30;
            const labelRadius = (innerRadius + outerRadius) * 0.54;

            const ringAlpha = COLORS.wheelRingStroke[3] * Math.min(1, this._wheelBgAlpha / 0.90);
            cr.newPath();
            cr.arc(cx, cy, outerRadius + 4, 0, Math.PI * 2);
            setSourceRgba(cr, [0.09, 0.11, 0.15, this._wheelBgAlpha]);
            cr.fillPreserve();
            cr.setLineWidth(1.5);
            setSourceRgba(cr, [
                COLORS.wheelRingStroke[0],
                COLORS.wheelRingStroke[1],
                COLORS.wheelRingStroke[2],
                ringAlpha,
            ]);
            cr.stroke();

            if (side === 'left')
                this._paintLeftSectors(cr, cx, cy, innerRadius, outerRadius, labelRadius);
            else
                this._paintRightSectors(cr, cx, cy, innerRadius, outerRadius, labelRadius);

            cr.newPath();
            cr.arc(cx, cy, innerRadius - 2, 0, Math.PI * 2);
            setSourceRgba(cr, COLORS.hubFill);
            cr.fillPreserve();
            cr.setLineWidth(1.2);
            setSourceRgba(cr, COLORS.hubStroke);
            cr.stroke();

            const hubText = side === 'left' ? 'L1' : 'L2';
            const scale = this._uiFontSize / 12;
            drawCenteredText(
                cr,
                hubText,
                cx,
                cy,
                Math.max(10, outerRadius * 0.13) * scale,
                COLORS.textDimmed,
                true
            );

            const stick = side === 'left' ? this._state.leftStick : this._state.rightStick;
            drawStickReticle(cr, cx, cy, outerRadius * 0.90, stick);
        } finally {
            cr.$dispose();
        }
    }

    _paintLeftSectors(cr, cx, cy, innerRadius, outerRadius, labelRadius) {
        const scale = this._uiFontSize / 12;
        const fontSize = Math.max(11, outerRadius * 0.145) * scale;

        for (let i = 0; i < NUM_SECTORS; i++) {
            const { startRad, endRad, centerRad } = sectorArcAnglesRad(i);
            const active = this._state.layer1 === i;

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

    _paintRightSectors(cr, cx, cy, innerRadius, outerRadius, labelRadius) {
        const { layer1, layer2Preview, armedLayer2 } = this._state;
        const symbols = layer1 !== null ? this._keymap?.getLayer2Symbols(layer1) : null;
        const activeLayer2 = armedLayer2 ?? layer2Preview;
        const scale = this._uiFontSize / 12;
        const symbolFontSize = Math.max(14, outerRadius * 0.21) * scale;
        const splitMainFontSize = Math.max(14, outerRadius * 0.215) * scale;
        const cornerFontSize = Math.max(10, outerRadius * 0.115) * scale;
        const placeholderFontSize = Math.max(16, outerRadius * 0.22) * scale;
        const splitMainRadius = innerRadius + (outerRadius - innerRadius) * 0.44;
        const cornerRadius = innerRadius + (outerRadius - innerRadius) * 0.78;

        for (let i = 0; i < NUM_SECTORS; i++) {
            const { startRad, endRad, centerRad } = sectorArcAnglesRad(i);
            const isFlashing =
                this._flashState?.type === 'symbol' &&
                this._flashState.layer2 === i &&
                (layer1 === null || layer1 === this._flashState.layer1);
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

                const cornerAngle = centerRad + 0.30;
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
}
