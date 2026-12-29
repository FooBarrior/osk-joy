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
     *   settings?: Gio.Settings|null,
     *   restricted?: boolean
     * }|(() => void)|null} [options={}] Indicator callbacks, GSettings instance, and session restriction flag.
     */
    _init(options = {}) {
        super._init(0.5, 'Controller Ring OSK', false);
        // GNOME Shell 51 PanelMenu.Button owns `_clickGesture`; disable it so
        // `_toggleClickGesture` handles left-click toggle vs right-click menu.
        this._clickGesture.set_enabled(false);

        const normalized = typeof options === 'function'
            ? { onToggle: options }
            : (options ?? {});
        const {
            onToggle = null,
            onOpenPreferences = null,
            settings = null,
            restricted = false,
        } = normalized;

        this._onToggle = onToggle;
        this._onOpenPreferences = onOpenPreferences;
        this._settings = settings;
        this._restricted = Boolean(restricted);
        this._restrictedItems = [];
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
                this.menu.toggle();
                return;
            }

            this.menu.close(true);
            this._onToggle?.();
        });
        this.add_action(this._toggleClickGesture);

        this._buildMenu();
        this.setRestrictedMode(this._restricted);
        this.setOverlayActive(false);
        this.setControllerConnected(false);
    }

    /**
     * Shows or hides settings and Global Keys menu items for restricted session
     * modes (`unlock-dialog` / `gdm`), closing the popup menu when restricted.
     *
     * @param {boolean} restricted Whether the current session mode is restricted.
     */
    setRestrictedMode(restricted) {
        this._restricted = Boolean(restricted);

        for (const item of this._restrictedItems)
            item.visible = !this._restricted;

        if (this._restricted)
            this.menu.close(false);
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

        const topSep = new PopupMenu.PopupSeparatorMenuItem();
        this.menu.addMenuItem(topSep);

        const desktopKeysItem = this._addSettingsSwitchItem(
            'Global Keys actions',
            'desktop-keys-enabled'
        );
        const steamItem = this._addSettingsSwitchItem(
            'Disable Global Keys on Steam',
            'disable-desktop-keys-on-steam'
        );
        const typedOutputItem = this._addSettingsSwitchItem(
            'Show typed text on screen',
            'show-typed-output'
        );

        const bottomSep = new PopupMenu.PopupSeparatorMenuItem();
        this.menu.addMenuItem(bottomSep);

        const settingsItem = new PopupMenu.PopupMenuItem('Settings');
        this._connectSignal(settingsItem, 'activate', () => {
            if (!this._restricted)
                this._onOpenPreferences?.();
        });
        this.menu.addMenuItem(settingsItem);

        this._restrictedItems.push(
            topSep,
            desktopKeysItem,
            steamItem,
            typedOutputItem,
            bottomSep,
            settingsItem
        );
    }

    _addSettingsSwitchItem(label, key) {
        const initialValue = this._settings ? this._settings.get_boolean(key) : false;
        const item = new PopupMenu.PopupSwitchMenuItem(label, initialValue);
        this.menu.addMenuItem(item);

        if (!this._settings)
            return item;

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

        return item;
    }

    _connectSignal(target, signalName, handler) {
        const signalId = target.connect(signalName, handler);
        this._signalCleanups.push(() => target.disconnect(signalId));
    }

    _onDestroy() {
        for (const cleanup of this._signalCleanups)
            cleanup();
        this._signalCleanups = [];

        if (this._toggleClickGesture && this._toggleClickGestureId) {
            this._toggleClickGesture.disconnect(this._toggleClickGestureId);
            this._toggleClickGestureId = 0;
        }
        this._toggleClickGesture = null;
        this._icon = null;
        this._restrictedItems = [];
        this._restricted = false;
        this._onToggle = null;
        this._onOpenPreferences = null;
        this._settings = null;
        super._onDestroy();
    }
});
