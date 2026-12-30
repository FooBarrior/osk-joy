import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    CANONICAL_MODIFIERS,
    DEFAULT_GLOBAL_ACCELS,
    GLOBAL_CONFIGURABLE_BUTTONS,
    formatAcceleratorHuman,
    getConfigurableButtonsForStyle,
    parseAccelerator,
} from './src/core/accelerators.js';
import {
    BUTTON_STYLE_IDS,
    formatButtonStyleChoiceLabel,
    getGlobalKeysGroupDescriptions,
    normalizeButtonStyle,
} from './src/core/buttonStyles.js';
import { MAX_STICK_THRESHOLD_PERCENT, MIN_STICK_THRESHOLD_PERCENT } from './src/core/activation.js';
import {
    INPUT_DELIVERY_MODES,
    INPUT_DELIVERY_MODE_META,
    normalizeInputDeliveryMode,
} from './src/core/compositionBuffer.js';

const GLOBAL_KEYS_SWITCHES = [
    {
        key: 'desktop-keys-enabled',
        title: 'Enable Global Keys actions',
        subtitle: 'Map configurable face buttons, back buttons, D-pad, and right stick scroll when the keyboard overlay is hidden',
    },
    {
        key: 'disable-desktop-keys-on-steam',
        title: 'Disable Global Keys actions when Steam is running',
        subtitle: 'Pause global desktop controller actions automatically while Steam is active',
    },
];

const GDK_MODIFIER_MASKS = Object.freeze({
    Control_L: Gdk.ModifierType.CONTROL_MASK,
    Alt_L: Gdk.ModifierType.ALT_MASK,
    Shift_L: Gdk.ModifierType.SHIFT_MASK,
    Super_L: Gdk.ModifierType.SUPER_MASK,
    Hyper_L: Gdk.ModifierType.HYPER_MASK,
    Meta_L: Gdk.ModifierType.META_MASK,
});

const CAPTURE_MODIFIER_MASK = Object.values(GDK_MODIFIER_MASKS)
    .reduce((acc, mask) => acc | mask, 0);

const MODIFIER_FLAG_ENTRIES = Object.freeze(
    CANONICAL_MODIFIERS.map((entry) => ({
        ...entry,
        mask: GDK_MODIFIER_MASKS[entry.keyName],
    }))
);

const KEYVAL_MODIFIER_MASK = new Map([
    [Gdk.KEY_Control_L, Gdk.ModifierType.CONTROL_MASK],
    [Gdk.KEY_Control_R, Gdk.ModifierType.CONTROL_MASK],
    [Gdk.KEY_Shift_L, Gdk.ModifierType.SHIFT_MASK],
    [Gdk.KEY_Shift_R, Gdk.ModifierType.SHIFT_MASK],
    [Gdk.KEY_Alt_L, Gdk.ModifierType.ALT_MASK],
    [Gdk.KEY_Alt_R, Gdk.ModifierType.ALT_MASK],
    [Gdk.KEY_Super_L, Gdk.ModifierType.SUPER_MASK],
    [Gdk.KEY_Super_R, Gdk.ModifierType.SUPER_MASK],
    [Gdk.KEY_Hyper_L, Gdk.ModifierType.HYPER_MASK],
    [Gdk.KEY_Hyper_R, Gdk.ModifierType.HYPER_MASK],
    [Gdk.KEY_Meta_L, Gdk.ModifierType.META_MASK],
    [Gdk.KEY_Meta_R, Gdk.ModifierType.META_MASK],
]);

const PURE_MODIFIER_KEYVALS = new Set([
    ...KEYVAL_MODIFIER_MASK.keys(),
    Gdk.KEY_ISO_Level3_Shift,
    Gdk.KEY_Caps_Lock,
    Gdk.KEY_Num_Lock,
]);

const LOOKING_GLASS_CSS = `
.osk-lg-window {
    --window-bg-color: #22242a;
    --window-fg-color: #ffffff;
    --view-bg-color: #22242a;
    --view-fg-color: #ffffff;
    --headerbar-bg-color: #2e2e33;
    --headerbar-fg-color: #ffffff;
    --headerbar-border-color: rgba(255, 255, 255, 0.12);
    --card-bg-color: rgba(255, 255, 255, 0.07);
    --card-fg-color: #ffffff;
    --dialog-bg-color: #22242a;
    --dialog-fg-color: #ffffff;
    --popover-bg-color: #2b2d35;
    --popover-fg-color: #ffffff;
    --shade-color: rgba(0, 0, 0, 0.36);
    background-color: rgba(34, 36, 42, 0.94);
    color: #ffffff;
}

.osk-lg-window headerbar {
    background-color: rgba(46, 46, 51, 0.96);
    border-bottom: 1px solid rgba(255, 255, 255, 0.12);
    color: #ffffff;
}

.osk-lg-window headerbar .title,
.osk-lg-window preferencesgroup .heading {
    color: #ffffff;
}

.osk-lg-window .boxed-list,
.osk-lg-window list.boxed-list {
    background-color: rgba(255, 255, 255, 0.07);
    border: 1px solid rgba(255, 255, 255, 0.12);
    border-radius: 12px;
}

.osk-lg-window .boxed-list > row {
    background-color: transparent;
    color: #ffffff;
}

.osk-lg-window .boxed-list > row:hover {
    background-color: rgba(255, 255, 255, 0.05);
}

.osk-lg-window .subtitle,
.osk-lg-window .dim-label,
.osk-lg-window preferencesgroup .description {
    color: rgba(255, 255, 255, 0.72);
}

.osk-lg-window scale trough {
    background-color: rgba(255, 255, 255, 0.16);
}

.osk-lg-window scale value {
    color: #ffffff;
}

.osk-lg-window popover > contents {
    background-color: #2b2d35;
    color: #ffffff;
    border: 1px solid rgba(255, 255, 255, 0.14);
}

.osk-lg-keycap {
    font-family: monospace;
    font-weight: 700;
    color: #ffffff;
    background-color: rgba(255, 255, 255, 0.10);
    border: 1px solid rgba(255, 255, 255, 0.16);
    border-radius: 8px;
    padding: 4px 10px;
}

.osk-lg-keycap-disabled {
    color: rgba(255, 255, 255, 0.50);
    background-color: rgba(255, 255, 255, 0.04);
    border-color: rgba(255, 255, 255, 0.10);
}

.osk-lg-glyph-badge {
    min-width: 38px;
    min-height: 26px;
    padding: 3px 8px;
}

.osk-lg-button {
    border-radius: 8px;
    background-color: rgba(255, 255, 255, 0.10);
    border: 1px solid rgba(255, 255, 255, 0.16);
    color: #ffffff;
}

.osk-lg-button:hover {
    background-color: rgba(255, 255, 255, 0.16);
}

.osk-lg-capture-box {
    background-color: rgba(255, 255, 255, 0.07);
    border: 1px solid rgba(255, 255, 255, 0.14);
    border-radius: 12px;
    padding: 18px 20px;
}

.osk-lg-capture-prompt {
    font-family: monospace;
    font-size: 15px;
    font-weight: 700;
    color: #93c5fd;
}

.osk-lg-capture-holding {
    font-family: monospace;
    font-size: 13px;
    color: rgba(255, 255, 255, 0.72);
}
`;

const _displayCssProviders = new Map();

/**
 * Applies scoped Looking Glass dark CSS (`.osk-lg-window`) to an `osk-joy`
 * preferences or dialog window without mutating global application styling,
 * refcounting the per-display `Gtk.CssProvider` until the last window destroys.
 *
 * @param {Gtk.Window} window Window instance to style and track.
 */
function acquireLookingGlassTheme(window) {
    window.add_css_class('osk-lg-window');

    const display = window.get_display() ?? Gdk.Display.get_default();
    if (display) {
        let entry = _displayCssProviders.get(display);
        if (!entry) {
            const provider = new Gtk.CssProvider();
            provider.load_from_string(LOOKING_GLASS_CSS);
            Gtk.StyleContext.add_provider_for_display(
                display,
                provider,
                Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
            );
            entry = { count: 0, provider };
            _displayCssProviders.set(display, entry);
        }
        entry.count++;
    }

    let released = false;
    window.connect('destroy', () => {
        if (released)
            return;
        released = true;

        if (!display)
            return;

        const entry = _displayCssProviders.get(display);
        if (!entry)
            return;

        entry.count--;
        if (entry.count <= 0) {
            _displayCssProviders.delete(display);
            Gtk.StyleContext.remove_provider_for_display(display, entry.provider);
        }
    });
}

function readGlobalBindings(settings) {
    const raw = settings.get_value('global-button-bindings').deepUnpack();
    const resolved = { ...DEFAULT_GLOBAL_ACCELS };

    for (const { id } of GLOBAL_CONFIGURABLE_BUTTONS) {
        if (Object.hasOwn(raw, id) && typeof raw[id] === 'string')
            resolved[id] = raw[id];
    }

    return resolved;
}

function writeGlobalBindings(settings, bindings) {
    const payload = {};
    for (const { id } of GLOBAL_CONFIGURABLE_BUTTONS)
        payload[id] = typeof bindings?.[id] === 'string' ? bindings[id] : DEFAULT_GLOBAL_ACCELS[id];

    settings.set_value('global-button-bindings', new GLib.Variant('a{ss}', payload));
}

function createScaleRow(settings, { key, title, subtitle, lower, upper, step = 1, page = 4, formatValue }) {
    const row = new Adw.ActionRow({
        title,
        subtitle,
        activatable: false,
    });

    const adjustment = new Gtk.Adjustment({
        lower,
        upper,
        step_increment: step,
        page_increment: page,
    });
    const scale = new Gtk.Scale({
        orientation: Gtk.Orientation.HORIZONTAL,
        adjustment,
        width_request: 220,
        valign: Gtk.Align.CENTER,
        draw_value: true,
        digits: 0,
    });
    scale.set_format_value_func((_s, v) => formatValue(v));

    settings.bind(
        key,
        scale.get_adjustment(),
        'value',
        Gio.SettingsBindFlags.DEFAULT
    );

    row.add_suffix(scale);
    return row;
}

/**
 * Creates a bidirectional GSettings-backed `Adw.ComboRow` for an enum string key,
 * disconnecting its signals when the owning preferences window is destroyed.
 *
 * @param {Gtk.Window} window Owning preferences window.
 * @param {Gio.Settings} settings Extension GSettings instance.
 * @param {{
 *   key: string,
 *   title: string,
 *   subtitle?: string|null,
 *   values: readonly string[],
 *   getLabel: (value: string) => string,
 *   getSubtitle?: ((value: string) => string)|null,
 *   normalize: (raw: string) => string,
 * }} options ComboRow configuration and callbacks.
 * @returns {Adw.ComboRow} Bound combo row widget.
 */
function createEnumComboRow(window, settings, {
    key,
    title,
    subtitle = null,
    values,
    getLabel,
    getSubtitle = null,
    normalize,
}) {
    const row = new Adw.ComboRow({
        title,
        model: Gtk.StringList.new(values.map((id) => getLabel(id))),
    });
    if (subtitle !== null)
        row.subtitle = subtitle;

    const syncFromSettings = () => {
        const value = normalize(settings.get_string(key));
        const selected = Math.max(0, values.indexOf(value));
        if (row.selected !== selected)
            row.selected = selected;
        if (getSubtitle)
            row.subtitle = getSubtitle(value);
    };
    syncFromSettings();

    let rowSignalId = row.connect('notify::selected', () => {
        const nextValue = values[row.selected];
        if (nextValue === undefined)
            return;
        if (getSubtitle)
            row.subtitle = getSubtitle(nextValue);
        if (settings.get_string(key) !== nextValue)
            settings.set_string(key, nextValue);
    });
    let settingsSignalId = settings.connect(`changed::${key}`, syncFromSettings);

    window.connect('destroy', () => {
        if (rowSignalId) {
            row.disconnect(rowSignalId);
            rowSignalId = 0;
        }
        if (settingsSignalId) {
            settings.disconnect(settingsSignalId);
            settingsSignalId = 0;
        }
    });

    return row;
}

function formatHoldingLabel(modsMask) {
    const active = MODIFIER_FLAG_ENTRIES
        .filter(({ mask }) => (modsMask & mask) !== 0)
        .map(({ label }) => label);

    return active.length > 0 ? `Holding: ${active.join(' + ')}` : 'Holding: (none)';
}

function buildFallbackAccelerator(keyval, modsMask) {
    const keyName = Gdk.keyval_name(keyval);
    if (!keyName)
        return null;

    const tags = MODIFIER_FLAG_ENTRIES
        .filter(({ mask }) => (modsMask & mask) !== 0)
        .map(({ tag }) => tag)
        .join('');

    return parseAccelerator(`${tags}${keyName}`);
}

function createNonFocusableButton(label) {
    const button = new Gtk.Button({
        label,
        can_focus: false,
        focusable: false,
        focus_on_click: false,
    });
    button.add_css_class('osk-lg-button');
    return button;
}

/**
 * Creates a styled controller button glyph badge label.
 *
 * @param {string} glyph Button symbol or short label.
 * @returns {Gtk.Label} Styled glyph badge widget.
 */
function createGlyphBadge(glyph) {
    const badge = new Gtk.Label({
        label: glyph,
        valign: Gtk.Align.CENTER,
        halign: Gtk.Align.CENTER,
        xalign: 0.5,
        justify: Gtk.Justification.CENTER,
    });
    badge.add_css_class('osk-lg-keycap');
    badge.add_css_class('osk-lg-glyph-badge');
    return badge;
}

function createCaptureTargetRow(buttonMeta, currentAccel) {
    const targetRow = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 10,
    });
    const glyphBadge = createGlyphBadge(buttonMeta.glyph);

    const targetInfo = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 2,
        hexpand: true,
    });
    const nameLabel = new Gtk.Label({
        label: buttonMeta.name,
        xalign: 0,
    });
    const currentLabel = new Gtk.Label({
        label: `Current: ${formatAcceleratorHuman(currentAccel)}  •  Default: ${formatAcceleratorHuman(buttonMeta.defaultAccel)}`,
        xalign: 0,
    });
    currentLabel.add_css_class('dim-label');
    targetInfo.append(nameLabel);
    targetInfo.append(currentLabel);
    targetRow.append(glyphBadge);
    targetRow.append(targetInfo);
    return targetRow;
}

function createCapturePromptBox() {
    const captureBox = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 8,
    });
    captureBox.add_css_class('osk-lg-capture-box');

    const promptLabel = new Gtk.Label({
        label: '▸ Press any key or chord (Escape, Space, Enter, Tab, Super+Key, F1–F24)…',
        wrap: true,
        xalign: 0,
    });
    promptLabel.add_css_class('osk-lg-capture-prompt');

    const holdingLabel = new Gtk.Label({
        label: 'Holding: (none)',
        xalign: 0,
    });
    holdingLabel.add_css_class('osk-lg-capture-holding');

    captureBox.append(promptLabel);
    captureBox.append(holdingLabel);
    return { captureBox, holdingLabel };
}

function attachCaptureKeyController(captureWin, holdingLabel, onCommit) {
    const keyController = new Gtk.EventControllerKey({
        propagation_phase: Gtk.PropagationPhase.CAPTURE,
    });

    const keyPressedId = keyController.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
        if (PURE_MODIFIER_KEYVALS.has(keyval)) {
            const heldMask = (state | (KEYVAL_MODIFIER_MASK.get(keyval) ?? 0)) & CAPTURE_MODIFIER_MASK;
            holdingLabel.set_label(formatHoldingLabel(heldMask));
            return Gdk.EVENT_STOP;
        }

        const mods = state & CAPTURE_MODIFIER_MASK;
        const accel = Gtk.accelerator_name(keyval, mods);
        const parsed = parseAccelerator(accel) ?? buildFallbackAccelerator(keyval, mods);
        if (!parsed)
            return Gdk.EVENT_STOP;

        onCommit(parsed.normalized);
        return Gdk.EVENT_STOP;
    });

    const keyReleasedId = keyController.connect('key-released', (_ctrl, keyval, _keycode, state) => {
        if (PURE_MODIFIER_KEYVALS.has(keyval)) {
            const heldMask = (state & ~(KEYVAL_MODIFIER_MASK.get(keyval) ?? 0)) & CAPTURE_MODIFIER_MASK;
            holdingLabel.set_label(formatHoldingLabel(heldMask));
        }
    });

    const modifiersId = keyController.connect('modifiers', (_ctrl, state) => {
        holdingLabel.set_label(formatHoldingLabel(state & CAPTURE_MODIFIER_MASK));
        return Gdk.EVENT_PROPAGATE;
    });

    captureWin.add_controller(keyController);

    let cleanedUp = false;
    captureWin.connect('destroy', () => {
        if (cleanedUp)
            return;
        cleanedUp = true;
        keyController.disconnect(keyPressedId);
        keyController.disconnect(keyReleasedId);
        keyController.disconnect(modifiersId);
    });
}

/**
 * Opens a modal Looking Glass-styled hotkey capture dialog intercepting all key presses.
 *
 * @param {Gtk.Window} parentWindow Parent configuration window.
 * @param {{ id: string, glyph: string, name: string, defaultAccel: string }} buttonMeta Target button metadata.
 * @param {string} currentAccel Currently configured accelerator string.
 * @param {(nextAccel: string) => void} onCommit Callback invoked with the committed accelerator string.
 */
function openHotkeyCaptureDialog(parentWindow, buttonMeta, currentAccel, onCommit) {
    const captureWin = new Adw.Window({
        title: `Set Hotkey — ${buttonMeta.name}`,
        transient_for: parentWindow,
        destroy_with_parent: true,
        modal: true,
        default_width: 480,
        default_height: 310,
        resizable: false,
    });
    acquireLookingGlassTheme(captureWin);

    const toolbarView = new Adw.ToolbarView();
    toolbarView.add_top_bar(new Adw.HeaderBar());

    const content = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 16,
        margin_top: 20,
        margin_bottom: 20,
        margin_start: 20,
        margin_end: 20,
    });

    const { captureBox, holdingLabel } = createCapturePromptBox();

    const footer = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 10,
        halign: Gtk.Align.END,
        vexpand: true,
        valign: Gtk.Align.END,
    });

    let committed = false;
    const commitAndClose = (nextAccel) => {
        if (committed)
            return;
        committed = true;
        onCommit(nextAccel);
        captureWin.close();
    };

    const clearBtn = createNonFocusableButton('Clear (Disable)');
    clearBtn.connect('clicked', () => commitAndClose(''));

    const resetBtn = createNonFocusableButton('Reset Default');
    resetBtn.connect('clicked', () => commitAndClose(buttonMeta.defaultAccel));

    const cancelBtn = createNonFocusableButton('Cancel');
    cancelBtn.connect('clicked', () => captureWin.close());

    footer.append(clearBtn);
    footer.append(resetBtn);
    footer.append(cancelBtn);

    content.append(createCaptureTargetRow(buttonMeta, currentAccel));
    content.append(captureBox);
    content.append(footer);
    toolbarView.set_content(content);
    captureWin.set_content(toolbarView);

    attachCaptureKeyController(captureWin, holdingLabel, commitAndClose);
    captureWin.present();
}

function updateKeycapLabel(labelWidget, accelStr) {
    labelWidget.set_label(formatAcceleratorHuman(accelStr));
    if (parseAccelerator(accelStr))
        labelWidget.remove_css_class('osk-lg-keycap-disabled');
    else
        labelWidget.add_css_class('osk-lg-keycap-disabled');
}

function syncGlobalKeysRows(settings, faceGroup, backGroup, rowControls, keycapLabels) {
    const style = settings.get_string('button-label-style');
    const descriptions = getGlobalKeysGroupDescriptions(style);
    faceGroup.set_description(descriptions.face);
    backGroup.set_description(descriptions.back);

    const bindings = readGlobalBindings(settings);
    for (const buttonMeta of getConfigurableButtonsForStyle(style)) {
        const controls = rowControls.get(buttonMeta.id);
        if (controls) {
            controls.row.set_title(buttonMeta.name);
            controls.glyphBadge.set_label(buttonMeta.glyph);
        }
        const labelWidget = keycapLabels.get(buttonMeta.id);
        if (labelWidget)
            updateKeycapLabel(labelWidget, bindings[buttonMeta.id]);
    }
}

function createGlobalKeyRow(buttonMeta, glyphSizeGroup, onActivate) {
    const row = new Adw.ActionRow({
        title: buttonMeta.name,
        subtitle: `Default: ${formatAcceleratorHuman(buttonMeta.defaultAccel)}`,
        activatable: true,
    });

    const glyphBadge = createGlyphBadge(buttonMeta.glyph);
    glyphSizeGroup.add_widget(glyphBadge);
    row.add_prefix(glyphBadge);

    const bindingLabel = new Gtk.Label({
        label: '',
        valign: Gtk.Align.CENTER,
    });
    bindingLabel.add_css_class('osk-lg-keycap');
    row.add_suffix(bindingLabel);
    row.add_suffix(new Gtk.Image({
        icon_name: 'go-next-symbolic',
        valign: Gtk.Align.CENTER,
    }));

    row.connect('activated', onActivate);
    return { row, glyphBadge, bindingLabel };
}

/**
 * Opens the modal Looking Glass-styled Global Keys configuration window.
 *
 * @param {Gtk.Window} parentWindow Parent preferences window.
 * @param {Gio.Settings} settings Extension GSettings instance.
 */
function openGlobalKeysWindow(parentWindow, settings) {
    const configWin = new Adw.Window({
        title: 'Configure Global Keys',
        transient_for: parentWindow,
        destroy_with_parent: true,
        modal: true,
        default_width: 580,
        default_height: 640,
    });
    acquireLookingGlassTheme(configWin);

    const toolbarView = new Adw.ToolbarView();
    const headerBar = new Adw.HeaderBar();

    const resetDefaultsBtn = new Gtk.Button({
        label: 'Reset Defaults',
        valign: Gtk.Align.CENTER,
    });
    resetDefaultsBtn.add_css_class('osk-lg-button');
    resetDefaultsBtn.connect('clicked', () => {
        writeGlobalBindings(settings, { ...DEFAULT_GLOBAL_ACCELS });
    });
    headerBar.pack_end(resetDefaultsBtn);
    toolbarView.add_top_bar(headerBar);

    const page = new Adw.PreferencesPage();
    const faceGroup = new Adw.PreferencesGroup({ title: 'Face Buttons' });
    const backGroup = new Adw.PreferencesGroup({ title: 'Back Buttons' });

    const keycapLabels = new Map();
    const rowControls = new Map();
    const glyphSizeGroup = new Gtk.SizeGroup({ mode: Gtk.SizeGroupMode.HORIZONTAL });

    const styledButtons = getConfigurableButtonsForStyle(settings.get_string('button-label-style'));
    for (const buttonMeta of styledButtons) {
        const buttonId = buttonMeta.id;
        const { row, glyphBadge, bindingLabel } = createGlobalKeyRow(
            buttonMeta,
            glyphSizeGroup,
            () => {
                const currentBindings = readGlobalBindings(settings);
                const currentStyle = settings.get_string('button-label-style');
                const latestMeta =
                    getConfigurableButtonsForStyle(currentStyle).find((item) => item.id === buttonId) ??
                    buttonMeta;
                openHotkeyCaptureDialog(
                    configWin,
                    latestMeta,
                    currentBindings[buttonId],
                    (nextAccel) => {
                        const updated = readGlobalBindings(settings);
                        updated[buttonId] = nextAccel;
                        writeGlobalBindings(settings, updated);
                    }
                );
            }
        );

        rowControls.set(buttonId, { row, glyphBadge });
        keycapLabels.set(buttonId, bindingLabel);
        if (buttonMeta.group === 'face')
            faceGroup.add(row);
        else
            backGroup.add(row);
    }

    const syncRows = () => syncGlobalKeysRows(settings, faceGroup, backGroup, rowControls, keycapLabels);
    syncRows();

    const signalIds = [
        settings.connect('changed::global-button-bindings', syncRows),
        settings.connect('changed::button-label-style', syncRows),
    ];
    const disconnectSettings = () => {
        while (signalIds.length > 0)
            settings.disconnect(signalIds.pop());
    };
    configWin.connect('close-request', () => {
        disconnectSettings();
        return false;
    });
    configWin.connect('destroy', disconnectSettings);

    page.add(faceGroup);
    page.add(backGroup);
    toolbarView.set_content(page);
    configWin.set_content(toolbarView);
    configWin.present();
}

/**
 * GNOME Shell 51 preferences window for Controller Ring OSK.
 */
export default class OskJoyPreferences extends ExtensionPreferences {
    /**
     * Populates the Adwaita preferences window with Looking Glass dark styling
     * and extension settings controls.
     *
     * @param {Adw.PreferencesWindow} window Preferences window instance.
     */
    fillPreferencesWindow(window) {
        const settings = this.getSettings();

        acquireLookingGlassTheme(window);
        window.set_default_size(640, 680);

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'input-gaming-symbolic',
        });

        page.add(this._buildInputDeliveryGroup(window, settings));
        page.add(this._buildGlobalKeysGroup(window, settings));
        page.add(this._buildOverlayDisplayGroup(settings));
        page.add(this._buildAppearanceGroup(window, settings));
        window.add(page);
    }

    _buildInputDeliveryGroup(window, settings) {
        const inputDeliveryGroup = new Adw.PreferencesGroup({
            title: 'Input',
            description: 'Control how typed text is delivered (live or buffered in a modal grab and replayed on close) and how far sticks must deflect to act',
        });

        inputDeliveryGroup.add(createEnumComboRow(window, settings, {
            key: 'input-delivery-mode',
            title: 'Input delivery',
            values: INPUT_DELIVERY_MODES,
            getLabel: (id) => INPUT_DELIVERY_MODE_META[id].label,
            getSubtitle: (id) => INPUT_DELIVERY_MODE_META[id].description,
            normalize: normalizeInputDeliveryMode,
        }));

        inputDeliveryGroup.add(createScaleRow(settings, {
            key: 'stick-action-threshold',
            title: 'Stick action threshold',
            subtitle: 'How far analog sticks must deflect to select wheel sectors, activate keys, and scroll',
            lower: MIN_STICK_THRESHOLD_PERCENT,
            upper: MAX_STICK_THRESHOLD_PERCENT,
            step: 1,
            page: 5,
            formatValue: (v) => `${Math.round(v)}%`,
        }));

        return inputDeliveryGroup;
    }

    _buildGlobalKeysGroup(window, settings) {
        const globalKeysGroup = new Adw.PreferencesGroup({
            title: 'Global Keys',
            description: 'Desktop controller actions while the on-screen keyboard overlay is closed',
        });

        for (const { key, title, subtitle } of GLOBAL_KEYS_SWITCHES) {
            const row = new Adw.SwitchRow({ title, subtitle });
            settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            globalKeysGroup.add(row);
        }

        const configureGlobalRow = new Adw.ActionRow({
            title: 'Configure Global Keys',
            subtitle: 'Customize hotkeys for face buttons and back buttons',
            activatable: true,
        });
        configureGlobalRow.add_suffix(new Gtk.Image({
            icon_name: 'go-next-symbolic',
            valign: Gtk.Align.CENTER,
        }));
        configureGlobalRow.connect('activated', () => {
            openGlobalKeysWindow(window, settings);
        });
        globalKeysGroup.add(configureGlobalRow);

        return globalKeysGroup;
    }

    _buildOverlayDisplayGroup(settings) {
        const displayGroup = new Adw.PreferencesGroup({
            title: 'Overlay Display',
            description: 'On-screen typed text preview and header status messages shown while the overlay is open',
        });

        const showTypedRow = new Adw.SwitchRow({
            title: 'Show typed text on screen',
            subtitle: 'Display typed characters and editing keys on the keyboard overlay',
        });
        settings.bind('show-typed-output', showTypedRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(showTypedRow);

        const typedFontRow = createScaleRow(settings, {
            key: 'typed-output-font-size',
            title: 'Display text font size',
            subtitle: 'Font size of the typed text preview shown on the overlay',
            lower: 10,
            upper: 32,
            step: 1,
            page: 4,
            formatValue: (v) => `${Math.round(v)} px`,
        });
        settings.bind('show-typed-output', typedFontRow, 'sensitive', Gio.SettingsBindFlags.GET);
        displayGroup.add(typedFontRow);

        const showStatusRow = new Adw.SwitchRow({
            title: 'Show status messages',
            subtitle: 'Display controller connection status and pressed section or button messages in the overlay header',
        });
        settings.bind('show-status-messages', showStatusRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(showStatusRow);

        const showStickRow = new Adw.SwitchRow({
            title: 'Show joystick position',
            subtitle: 'Draw a dot on each wheel showing where the analog stick is pointing',
        });
        settings.bind('show-stick-position', showStickRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        displayGroup.add(showStickRow);

        return displayGroup;
    }

    _buildAppearanceGroup(window, settings) {
        const appearanceGroup = new Adw.PreferencesGroup({
            title: 'Appearance',
        });

        appearanceGroup.add(createEnumComboRow(window, settings, {
            key: 'button-label-style',
            title: 'Controller button labels',
            subtitle: 'Button symbols and shoulder/trigger labels in the overlay and preferences',
            values: BUTTON_STYLE_IDS,
            getLabel: (id) => formatButtonStyleChoiceLabel(id),
            normalize: normalizeButtonStyle,
        }));

        appearanceGroup.add(createScaleRow(settings, {
            key: 'ui-font-size',
            title: 'UI font size',
            subtitle: 'Font size of overlay labels, controls, and wheel text',
            lower: 10,
            upper: 22,
            step: 1,
            page: 2,
            formatValue: (v) => `${Math.round(v)} px`,
        }));

        appearanceGroup.add(createScaleRow(settings, {
            key: 'background-transparency',
            title: 'Background transparency',
            subtitle: 'Transparency of the keyboard overlay and wheel backdrop',
            lower: 0,
            upper: 100,
            step: 1,
            page: 10,
            formatValue: (v) => `${Math.round(v)}%`,
        }));

        return appearanceGroup;
    }
}
