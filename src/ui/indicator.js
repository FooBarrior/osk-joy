import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

/**
 * Top-bar panel indicator for toggling the Controller Ring OSK overlay and
 * accessing quick Global Keys settings via a right-click menu.
 */
export const OskJoyIndicator = GObject.registerClass(
class OskJoyIndicator extends PanelMenu.Button {
    /**
     * @param {{
     *   onToggle?: (() => void)|null,
     *   onOpenPreferences?: (() => void)|null,
     *   settings?: Gio.Settings|null
     * }|(() => void)|null} [options={}] Indicator callbacks and GSettings instance.
     */
    _init(options = {}) {
        super._init(0.5, 'Controller Ring OSK', false);
        this._clickGesture?.set_enabled(false);

        const normalized = typeof options === 'function'
            ? { onToggle: options }
            : (options ?? {});
        const {
            onToggle = null,
            onOpenPreferences = null,
            settings = null,
        } = normalized;

        this._onToggle = onToggle;
        this._onOpenPreferences = onOpenPreferences;
        this._settings = settings;
        this._signalCleanups = [];

        this._icon = new St.Icon({
            gicon: Gio.ThemedIcon.new_from_names([
                'input-gaming-symbolic',
                'input-gamepad-symbolic',
                'input-keyboard-symbolic',
            ]),
            style_class: 'system-status-icon',
        });
        this.add_child(this._icon);

        this._toggleClickGesture = new Clutter.ClickGesture();
        this._toggleClickGesture.set_recognize_on_press(true);
        this._toggleClickGesture.set_required_button(0);
        this._toggleClickGestureId = this._toggleClickGesture.connect('recognize', () => {
            if (this._toggleClickGesture.get_button() === 3) {
                this.menu?.toggle();
                return;
            }

            this.menu?.close(true);
            this._onToggle?.();
        });
        this.add_action(this._toggleClickGesture);

        this._buildMenu();
        this.setOverlayActive(false);
        this.setControllerConnected(false);
    }

    /**
     * Updates the indicator highlight state when the overlay opens or closes.
     *
     * @param {boolean} active Whether the overlay is currently visible.
     */
    setOverlayActive(active) {
        if (active)
            this.add_style_class_name('osk-joy-indicator-active');
        else
            this.remove_style_class_name('osk-joy-indicator-active');
    }

    /**
     * Updates the indicator visual state based on gamepad connection status.
     *
     * @param {boolean} connected Whether at least one gamepad is connected.
     */
    setControllerConnected(connected) {
        if (connected)
            this.remove_style_class_name('osk-joy-indicator-disconnected');
        else
            this.add_style_class_name('osk-joy-indicator-disconnected');
    }

    _buildMenu() {
        const toggleItem = new PopupMenu.PopupMenuItem('Toggle Keyboard');
        this._connectSignal(toggleItem, 'activate', () => {
            this._onToggle?.();
        });
        this.menu.addMenuItem(toggleItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        this._addSettingsSwitchItem('Global Keys actions', 'desktop-keys-enabled');
        this._addSettingsSwitchItem('Disable Global Keys on Steam', 'disable-desktop-keys-on-steam');
        this._addSettingsSwitchItem('Show typed text on screen', 'show-typed-output');

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const settingsItem = new PopupMenu.PopupMenuItem('Settings');
        this._connectSignal(settingsItem, 'activate', () => {
            this._onOpenPreferences?.();
        });
        this.menu.addMenuItem(settingsItem);
    }

    _addSettingsSwitchItem(label, key) {
        const initialValue = this._settings ? this._settings.get_boolean(key) : false;
        const item = new PopupMenu.PopupSwitchMenuItem(label, initialValue);
        this.menu.addMenuItem(item);

        if (!this._settings)
            return;

        this._connectSignal(item, 'toggled', (_menuItem, state) => {
            const next = Boolean(state);
            if (this._settings && this._settings.get_boolean(key) !== next)
                this._settings.set_boolean(key, next);
        });

        this._connectSignal(this._settings, `changed::${key}`, () => {
            if (!this._settings)
                return;
            const value = this._settings.get_boolean(key);
            if (item.state !== value)
                item.setToggleState(value);
        });
    }

    _connectSignal(target, signalName, handler) {
        const signalId = target.connect(signalName, handler);
        this._signalCleanups.push(() => target.disconnect(signalId));
    }

    _onDestroy() {
        for (const cleanup of this._signalCleanups ?? [])
            cleanup();
        this._signalCleanups = [];

        if (this._toggleClickGesture && this._toggleClickGestureId) {
            this._toggleClickGesture.disconnect(this._toggleClickGestureId);
            this._toggleClickGestureId = 0;
        }
        this._toggleClickGesture = null;
        this._onToggle = null;
        this._onOpenPreferences = null;
        this._settings = null;
        super._onDestroy();
    }
});
