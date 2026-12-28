import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import St from 'gi://St';

import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';

/**
 * Top-bar panel indicator for toggling the Controller Ring OSK overlay.
 */
export const OskJoyIndicator = GObject.registerClass(
class OskJoyIndicator extends PanelMenu.Button {
    /**
     * @param {(() => void)|null} [onToggle=null] Callback invoked when the indicator is clicked.
     */
    _init(onToggle = null) {
        super._init(0.5, 'Controller Ring OSK', true);

        this._onToggle = onToggle;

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
        this._toggleClickGestureId = this._toggleClickGesture.connect('recognize', () => {
            this._onToggle?.();
        });
        this.add_action(this._toggleClickGesture);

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

    _onDestroy() {
        if (this._toggleClickGesture && this._toggleClickGestureId) {
            this._toggleClickGesture.disconnect(this._toggleClickGestureId);
            this._toggleClickGestureId = 0;
        }
        this._toggleClickGesture = null;
        this._onToggle = null;
        super._onDestroy();
    }
});
