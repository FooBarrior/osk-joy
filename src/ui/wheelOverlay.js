import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { DPAD_KEY_MAP } from '../core/activation.js';
import { getButtonStyleSpec } from '../core/buttonStyles.js';
import { formatCompositionWindow } from '../core/compositionBuffer.js';
import { FACE_BUTTON_ORDER, WHEEL_SECTIONS } from '../core/keymap.js';
import { DEFAULT_WHEEL_ALPHA, paintWheel } from './wheelRenderer.js';

const WHEEL_SIZE_PX = 260;
const BOTTOM_MARGIN_PX = 28;
const FLASH_DURATION_MS = 180;

const DPAD_KEY_TO_DIR = Object.freeze(
    Object.fromEntries(
        Object.entries(DPAD_KEY_MAP).map(([dir, keyName]) => [keyName, dir])
    )
);

const MODIFIER_DISPLAY_ORDER = Object.freeze([
    Object.freeze({ key: 'control', label: 'Ctrl' }),
    Object.freeze({ key: 'alt', label: 'Alt' }),
    Object.freeze({ key: 'super', label: 'Win' }),
    Object.freeze({ key: 'shift', label: 'Shift' }),
]);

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
        this._buttonStyle = getButtonStyleSpec(
            this._keymap.getButtonStyle()
        ).id;
        this._destroyed = false;
        this._unredirectDisabled = false;
        this._bgTransparency = 10;
        this._wheelBgAlpha = DEFAULT_WHEEL_ALPHA;
        this._showStatusMessages = false;
        this._showTypedOutput = true;
        this._showStickPosition = false;
        this._compositionMode = false;
        this._compositionDisplay = { before: '', after: '' };
        this._uiFontSize = 12;
        this._typedOutputFontSize = 15;
        this._typedText = '';
        this._headerBox = null;
        this._typedBox = null;
        this._typedLabel = null;
        this._statusLabel = null;
        this._previewLabel = null;
        this._hintLabel = null;
        this._controlsDeck = null;
        this._leftWheel = null;
        this._rightWheel = null;
        this._dpadLabels = null;
        this._modPills = null;
        this._faceButtons = null;
        this._actorDestroyId = 0;
        this._widthSignalId = 0;
        this._heightSignalId = 0;
        this._monitorsSignalId = 0;
        this._leftRepaintId = 0;
        this._rightRepaintId = 0;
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
        this._actorDestroyId = this.actor.connect('destroy', () => this._onActorDestroy());

        const onSizeChanged = () => {
            if (this._destroyed || !this.actor || !this.actor.visible)
                return;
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
        if (this._destroyed || !this.actor)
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
        if (this._destroyed || !this.actor)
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
        if (this._destroyed || !this.actor)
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
        return !this._destroyed && Boolean(this.actor?.visible);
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
        if (this._destroyed || !this.actor || !state)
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
        if (this._destroyed || !this.actor || !status)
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
     * Switches controller glyphs, modifier pills, and toggle hint text between
     * PlayStation and Xbox label styles.
     *
     * @param {string|null|undefined} style Button label style identifier (`'playstation'|'xbox'`).
     */
    setButtonStyle(style) {
        if (this._destroyed || !this.actor)
            return;

        const spec = getButtonStyleSpec(style);
        this._buttonStyle = spec.id;

        for (const { key, label } of spec.modifierPills) {
            const pill = this._modPills.get(key);
            if (pill)
                pill.text = label;
        }

        for (const [button, ui] of this._faceButtons) {
            if (Object.hasOwn(spec.faceGlyphs, button))
                ui.glyph.text = spec.faceGlyphs[button];
        }

        this._renderHint();

        this._renderControls();
        if (this.actor.visible)
            this._updatePosition();
    }

    /**
     * Enables or disables Grab & Replay composition display mode on the overlay.
     *
     * @param {boolean} active Whether composition mode is active.
     */
    setCompositionMode(active) {
        if (this._destroyed || !this.actor)
            return;

        this._compositionMode = Boolean(active);
        this._typedBox.visible = this._compositionMode || this._showTypedOutput;
        if (!this._compositionMode)
            this._compositionDisplay = { before: '', after: '' };

        this._renderTypedDisplay();
        this._renderHint();

        if (this.actor.visible)
            this._updatePosition();
    }

    /**
     * Updates the Grab & Replay composition text and caret position.
     *
     * @param {{ before?: string, after?: string }|null|undefined} parts Text slices before and after the caret.
     */
    setCompositionDisplay(parts) {
        if (this._destroyed || !this.actor)
            return;

        this._compositionDisplay = {
            before: typeof parts?.before === 'string' ? parts.before : '',
            after: typeof parts?.after === 'string' ? parts.after : '',
        };

        if (this._compositionMode)
            this._renderTypedDisplay();
    }

    /**
     * Enables or disables modal grab target reactivity on the overlay root actor
     * so `FocusGrabController` can acquire or release a Shell modal grab without
     * mutating actor properties externally.
     *
     * @param {boolean} enabled Whether the overlay should accept modal focus grabs.
     */
    setModalGrabTarget(enabled) {
        if (this._destroyed || !this.actor)
            return;

        const active = Boolean(enabled);
        this.actor.reactive = active;
        this.actor.can_focus = active;
    }

    /**
     * Shows or hides the overlay header containing connection and section/button status messages.
     *
     * @param {boolean} enabled Whether status messages should be visible.
     */
    setShowStatusMessages(enabled) {
        if (this._destroyed || !this.actor)
            return;

        this._showStatusMessages = Boolean(enabled);
        this._headerBox.visible = this._showStatusMessages;
        if (this._showStatusMessages) {
            this._renderStatus();
            this._renderPreview();
        }

        if (this.actor.visible)
            this._updatePosition();
    }

    /**
     * Shows or hides the analog stick position dot on both wheels.
     *
     * @param {boolean} enabled Whether the reticle should be drawn.
     */
    setShowStickPosition(enabled) {
        if (this._destroyed || !this.actor)
            return;

        this._showStickPosition = Boolean(enabled);
        this._queueRepaint();
    }

    /**
     * Shows or hides the Looking Glass typed-output preview bar.
     *
     * @param {boolean} enabled Whether the typed-output bar should be visible.
     */
    setShowTypedOutput(enabled) {
        if (this._destroyed || !this.actor)
            return;

        this._showTypedOutput = Boolean(enabled);
        this._typedBox.visible = this._compositionMode || this._showTypedOutput;

        if (this.actor.visible)
            this._updatePosition();
    }

    /**
     * Updates the typed-output preview text with a prompt prefix and cursor.
     *
     * @param {string} text Current typed buffer contents.
     */
    setTypedText(text) {
        if (this._destroyed || !this.actor)
            return;

        this._typedText = typeof text === 'string' ? text : '';
        if (!this._compositionMode)
            this._renderTypedDisplay();
    }

    /**
     * Scales overlay UI text and Cairo wheel labels proportionally (`10..22 px`).
     *
     * @param {number} px Base UI font size in pixels.
     */
    setUiFontSize(px) {
        if (this._destroyed || !this.actor)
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
        if (this._destroyed || !this.actor)
            return;

        const raw = typeof px === 'number' && Number.isFinite(px) ? px : 15;
        const clamped = Math.max(10, Math.min(32, Math.round(raw)));
        this._typedOutputFontSize = clamped;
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
        if (this._destroyed || !this.actor)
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
        this._typedBox.style =
            `background-color: rgba(34, 38, 48, ${typedAlpha.toFixed(2)}); ` +
            `border-color: rgba(255, 255, 255, ${(0.14 * alpha).toFixed(2)});`;
        this._controlsDeck.style =
            `background-color: rgba(12, 15, 22, ${controlsAlpha.toFixed(2)}); ` +
            `border-color: rgba(255, 255, 255, ${(0.09 * alpha).toFixed(2)});`;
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
        if (this._destroyed || !this.actor)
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
                if (!this._destroyed && this.actor) {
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
        this._cleanupTeardownState(false);
    }

    /**
     * Handles C-side `St.BoxLayout` actor disposal without touching disposed GObjects.
     */
    _onActorDestroy() {
        this._cleanupTeardownState(true);
    }

    /**
     * Idempotent teardown helper shared by `destroy()` and C-side `destroy` signal.
     *
     * @param {boolean} [fromActorDestroy=false] Whether invoked from `this.actor`'s `destroy` signal.
     */
    _cleanupTeardownState(fromActorDestroy = false) {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._compositionMode = false;
        this._compositionDisplay = { before: '', after: '' };
        this._clearFlashTimeout();
        this._flashState = null;
        this._restoreUnredirect();

        if (this._monitorsSignalId) {
            Main.layoutManager.disconnect(this._monitorsSignalId);
            this._monitorsSignalId = 0;
        }

        const actor = this.actor;
        if (!fromActorDestroy) {
            if (this._leftWheel && this._leftRepaintId)
                this._leftWheel.disconnect(this._leftRepaintId);
            if (this._rightWheel && this._rightRepaintId)
                this._rightWheel.disconnect(this._rightRepaintId);
            if (actor) {
                if (this._actorDestroyId)
                    actor.disconnect(this._actorDestroyId);
                if (this._widthSignalId)
                    actor.disconnect(this._widthSignalId);
                if (this._heightSignalId)
                    actor.disconnect(this._heightSignalId);
            }
        }

        this._monitorsSignalId = 0;
        this._actorDestroyId = 0;
        this._widthSignalId = 0;
        this._heightSignalId = 0;
        this._leftRepaintId = 0;
        this._rightRepaintId = 0;

        this._dpadLabels.clear();
        this._modPills.clear();
        this._faceButtons.clear();
        this._dpadLabels = null;
        this._modPills = null;
        this._faceButtons = null;

        this._keymap = null;
        this._headerBox = null;
        this._typedBox = null;
        this._typedLabel = null;
        this._statusLabel = null;
        this._previewLabel = null;
        this._hintLabel = null;
        this._controlsDeck = null;
        this._leftWheel = null;
        this._rightWheel = null;
        this.actor = null;

        if (!fromActorDestroy && actor) {
            actor.get_parent()?.remove_child(actor);
            actor.destroy();
        }
    }

    _buildUi() {
        const header = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            reactive: false,
            can_focus: false,
            visible: this._showStatusMessages,
            style_class: 'osk-joy-header',
            x_expand: true,
        });
        this._headerBox = header;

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
            text: '',
            reactive: false,
            can_focus: false,
            style_class: 'osk-joy-hint',
            x_expand: true,
        });
        this.actor.add_child(this._hintLabel);

        this._renderTypedDisplay();
        this._renderHint();
        this._applyUiFontSize();
        this.setTypedOutputFontSize(this._typedOutputFontSize);
    }

    _applyUiFontSize() {
        if (this._destroyed || !this.actor)
            return;

        const basePx = this._uiFontSize;
        const subPx = Math.max(9, Math.round(11 * (basePx / 12)));
        const baseStyle = `font-size: ${basePx}px;`;
        const subStyle = `font-size: ${subPx}px;`;

        this._statusLabel.style = baseStyle;
        this._previewLabel.style = baseStyle;
        this._hintLabel.style = subStyle;

        for (const label of this._dpadLabels.values())
            label.style = subStyle;
        for (const pill of this._modPills.values())
            pill.style = subStyle;
        for (const { glyph, label } of this._faceButtons.values()) {
            glyph.style = subStyle;
            label.style = subStyle;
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
        const { modifierPills } = getButtonStyleSpec(this._buttonStyle);
        for (const { key, label } of modifierPills) {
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
        const { faceGlyphs } = getButtonStyleSpec(this._buttonStyle);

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
                text: faceGlyphs[button],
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
        if (this._destroyed || !this.actor)
            return;

        const monitorIndex = Main.layoutManager.primaryIndex;
        if (monitorIndex < 0)
            return;

        const workArea = Main.layoutManager.getWorkAreaForMonitor(monitorIndex);
        if (!workArea)
            return;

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

    _renderTypedDisplay() {
        if (this._destroyed || !this.actor)
            return;

        if (this._compositionMode) {
            const { before, after } = this._compositionDisplay;
            this._typedLabel.clutter_text.set_ellipsize(
                after.length > 0 ? Pango.EllipsizeMode.NONE : Pango.EllipsizeMode.START
            );
            this._typedLabel.text = `▸ ${formatCompositionWindow(before, after)}`;
            return;
        }

        this._typedLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.START);
        this._typedLabel.text = this._typedText.length > 0 ? `▸ ${this._typedText}_` : '▸ _';
    }

    _renderHint() {
        if (this._destroyed || !this.actor)
            return;

        const spec = getButtonStyleSpec(this._buttonStyle);
        if (this._compositionMode) {
            const { x, b, a } = spec.faceGlyphs;
            this._hintLabel.text =
                `Grab & Replay · ${x} Send+Enter · ${b} Cancel · Guide+${a} Send`;
            return;
        }

        this._hintLabel.text = spec.toggleHint;
    }

    _renderStatus() {
        if (this._destroyed || !this.actor)
            return;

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
            const emitted = this._keymap.resolveSymbol(
                this._flashState.layer1,
                this._flashState.layer2,
                this._state.modifiers
            );
            return emitted ? emitted.display : '';
        }

        return this._flashState.label ?? '';
    }

    _renderPreview() {
        if (this._destroyed || !this.actor)
            return;

        const { layer1, layer2Preview, armedLayer2, modifiers } = this._state;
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

        const entry = this._keymap.resolveSymbol(layer1, activeLayer2, modifiers);
        const detail = entry ? `${sectionLabel} → ${entry.display}` : sectionLabel;
        this._previewLabel.text = modText ? `${modText} · ${detail}` : detail;
    }

    _renderControls() {
        if (this._destroyed || !this.actor)
            return;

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

        const bindings = this._keymap.getFaceButtonBindings(layer1, modifiers) ?? [];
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
        if (this._destroyed || !this.actor)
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
        global.compositor.disable_unredirect();
        this._unredirectDisabled = true;
    }

    /**
     * Restores Mutter fullscreen unredirection when the overlay is hidden or destroyed.
     */
    _restoreUnredirect() {
        if (!this._unredirectDisabled)
            return;
        this._unredirectDisabled = false;
        global.compositor.enable_unredirect();
    }

    _paintWheel(area, side) {
        if (this._destroyed || !this.actor || !area)
            return;

        paintWheel(area, side, {
            state: this._state,
            flashState: this._flashState,
            keymap: this._keymap,
            wheelBgAlpha: this._wheelBgAlpha,
            uiFontSize: this._uiFontSize,
            showStickPosition: this._showStickPosition,
        });
    }
}
