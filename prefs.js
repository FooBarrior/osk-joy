import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk';
import { ExtensionPreferences } from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {
    DEFAULT_GLOBAL_ACCELS,
    GLOBAL_CONFIGURABLE_BUTTONS,
    formatAcceleratorHuman,
    parseAccelerator,
} from './src/core/accelerators.js';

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

const CAPTURE_MODIFIER_MASK =
    Gdk.ModifierType.CONTROL_MASK |
    Gdk.ModifierType.SHIFT_MASK |
    Gdk.ModifierType.ALT_MASK |
    Gdk.ModifierType.SUPER_MASK |
    Gdk.ModifierType.HYPER_MASK |
    Gdk.ModifierType.META_MASK;

const MODIFIER_FLAG_ENTRIES = [
    { mask: Gdk.ModifierType.CONTROL_MASK, tag: '<Control>', label: 'Ctrl' },
    { mask: Gdk.ModifierType.ALT_MASK, tag: '<Alt>', label: 'Alt' },
    { mask: Gdk.ModifierType.SHIFT_MASK, tag: '<Shift>', label: 'Shift' },
    { mask: Gdk.ModifierType.SUPER_MASK, tag: '<Super>', label: 'Super' },
    { mask: Gdk.ModifierType.HYPER_MASK, tag: '<Hyper>', label: 'Hyper' },
    { mask: Gdk.ModifierType.META_MASK, tag: '<Meta>', label: 'Meta' },
];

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
    background-color: rgba(34, 36, 42, 0.94);
    color: #ffffff;
}

.osk-lg-window headerbar {
    background-color: rgba(46, 46, 51, 0.96);
    border-bottom: 1px solid rgba(255, 255, 255, 0.12);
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
.osk-lg-window .dim-label {
    color: rgba(255, 255, 255, 0.72);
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
 * Opens a modal Looking Glass-styled hotkey capture dialog intercepting all key presses.
 *
 * @param {Gtk.Window} parentWindow Parent configuration window.
 * @param {{ id: string, glyph: string, name: string, defaultAccel: string }} buttonMeta Target button metadata.
 * @param {string} currentAccel Currently configured accelerator string.
 * @param {(nextAccel: string) => void} onCommit Callback invoked with the committed accelerator string.
 */
function _openHotkeyCaptureDialog(parentWindow, buttonMeta, currentAccel, onCommit) {
    const captureWin = new Adw.Window({
        title: `Set Hotkey — ${buttonMeta.name}`,
        transient_for: parentWindow,
        modal: true,
        default_width: 480,
        default_height: 310,
        resizable: false,
    });
    captureWin.add_css_class('osk-lg-window');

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

    const targetRow = new Gtk.Box({
        orientation: Gtk.Orientation.HORIZONTAL,
        spacing: 10,
    });
    const glyphBadge = new Gtk.Label({
        label: buttonMeta.glyph,
        valign: Gtk.Align.CENTER,
    });
    glyphBadge.add_css_class('osk-lg-keycap');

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

    content.append(targetRow);
    content.append(captureBox);
    content.append(footer);
    toolbarView.set_content(content);
    captureWin.set_content(toolbarView);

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

        commitAndClose(parsed.normalized);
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
    const cleanupController = () => {
        if (cleanedUp)
            return;
        cleanedUp = true;
        keyController.disconnect(keyPressedId);
        keyController.disconnect(keyReleasedId);
        keyController.disconnect(modifiersId);
    };
    captureWin.connect('destroy', cleanupController);

    captureWin.present();
}

/**
 * Opens the modal Looking Glass-styled Global Keys configuration window.
 *
 * @param {Gtk.Window} parentWindow Parent preferences window.
 * @param {Gio.Settings} settings Extension GSettings instance.
 */
function _openGlobalKeysWindow(parentWindow, settings) {
    const configWin = new Adw.Window({
        title: 'Configure Global Keys',
        transient_for: parentWindow,
        modal: true,
        default_width: 580,
        default_height: 640,
    });
    configWin.add_css_class('osk-lg-window');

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
    const faceGroup = new Adw.PreferencesGroup({
        title: 'Face Buttons',
        description: 'Desktop hotkeys emitted by Cross, Circle, Square, and Triangle while the OSK is hidden',
    });
    const backGroup = new Adw.PreferencesGroup({
        title: 'Back Buttons',
        description: 'Desktop hotkeys emitted by bumpers (L1/R1) and triggers (L2/R2) while the OSK is hidden',
    });

    const keycapLabels = new Map();
    const glyphSizeGroup = new Gtk.SizeGroup({ mode: Gtk.SizeGroupMode.HORIZONTAL });

    const updateKeycapLabel = (labelWidget, accelStr) => {
        labelWidget.set_label(formatAcceleratorHuman(accelStr));
        if (parseAccelerator(accelStr))
            labelWidget.remove_css_class('osk-lg-keycap-disabled');
        else
            labelWidget.add_css_class('osk-lg-keycap-disabled');
    };

    const syncRows = () => {
        const bindings = readGlobalBindings(settings);
        for (const { id } of GLOBAL_CONFIGURABLE_BUTTONS) {
            const labelWidget = keycapLabels.get(id);
            if (labelWidget)
                updateKeycapLabel(labelWidget, bindings[id]);
        }
    };

    for (const buttonMeta of GLOBAL_CONFIGURABLE_BUTTONS) {
        const row = new Adw.ActionRow({
            title: buttonMeta.name,
            subtitle: `Default: ${formatAcceleratorHuman(buttonMeta.defaultAccel)}`,
            activatable: true,
        });

        const glyphBadge = new Gtk.Label({
            label: buttonMeta.glyph,
            valign: Gtk.Align.CENTER,
            halign: Gtk.Align.CENTER,
            xalign: 0.5,
            justify: Gtk.Justification.CENTER,
        });
        glyphBadge.add_css_class('osk-lg-keycap');
        glyphBadge.add_css_class('osk-lg-glyph-badge');
        glyphSizeGroup.add_widget(glyphBadge);
        row.add_prefix(glyphBadge);

        const bindingLabel = new Gtk.Label({
            label: '',
            valign: Gtk.Align.CENTER,
        });
        bindingLabel.add_css_class('osk-lg-keycap');
        keycapLabels.set(buttonMeta.id, bindingLabel);
        row.add_suffix(bindingLabel);
        row.add_suffix(new Gtk.Image({
            icon_name: 'go-next-symbolic',
            valign: Gtk.Align.CENTER,
        }));

        row.connect('activated', () => {
            const currentBindings = readGlobalBindings(settings);
            _openHotkeyCaptureDialog(
                configWin,
                buttonMeta,
                currentBindings[buttonMeta.id],
                (nextAccel) => {
                    const updated = readGlobalBindings(settings);
                    updated[buttonMeta.id] = nextAccel;
                    writeGlobalBindings(settings, updated);
                }
            );
        });

        if (buttonMeta.group === 'face')
            faceGroup.add(row);
        else
            backGroup.add(row);
    }

    syncRows();

    let signalId = settings.connect('changed::global-button-bindings', syncRows);
    const disconnectSettings = () => {
        if (!signalId)
            return;
        settings.disconnect(signalId);
        signalId = 0;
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

        Adw.StyleManager.get_default().set_color_scheme(Adw.ColorScheme.FORCE_DARK);
        this._attachLookingGlassCss(window);

        window.add_css_class('osk-lg-window');
        window.set_default_size(640, 680);

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'input-gaming-symbolic',
        });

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
            _openGlobalKeysWindow(window, settings);
        });
        globalKeysGroup.add(configureGlobalRow);

        const typedOutputGroup = new Adw.PreferencesGroup({
            title: 'Typed Output Display',
            description: 'Floating Looking Glass typed-text preview shown while the overlay is open',
        });

        const showTypedRow = new Adw.SwitchRow({
            title: 'Show typed text on screen',
            subtitle: 'Display typed characters and editing keys on the keyboard overlay',
        });
        settings.bind('show-typed-output', showTypedRow, 'active', Gio.SettingsBindFlags.DEFAULT);
        typedOutputGroup.add(showTypedRow);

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
        typedOutputGroup.add(typedFontRow);

        const appearanceGroup = new Adw.PreferencesGroup({
            title: 'Appearance',
        });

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

        page.add(globalKeysGroup);
        page.add(typedOutputGroup);
        page.add(appearanceGroup);
        window.add(page);
    }

    _attachLookingGlassCss(window) {
        const display = window.get_display() ?? Gdk.Display.get_default();
        if (!display)
            return;

        const provider = new Gtk.CssProvider();
        provider.load_from_string(LOOKING_GLASS_CSS);
        Gtk.StyleContext.add_provider_for_display(
            display,
            provider,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        );

        let removed = false;
        window.connect('destroy', () => {
            if (removed)
                return;
            removed = true;
            Gtk.StyleContext.remove_provider_for_display(display, provider);
        });
    }
}
