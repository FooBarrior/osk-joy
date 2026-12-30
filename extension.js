import GLib from 'gi://GLib';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { InputCoordinator } from './src/core/inputCoordinator.js';
import { Keymap } from './src/core/keymap.js';
import { JoydevBackend } from './src/input/joydevBackend.js';
import { SteamMonitor } from './src/input/steamMonitor.js';
import { ClutterKeyboardEmitter, ClutterPointerEmitter } from './src/output/keyboardEmitter.js';
import { KeystrokeReplayer } from './src/output/keystrokeReplayer.js';
import { FocusGrabController } from './src/ui/focusGrabController.js';
import { OskJoyIndicator } from './src/ui/indicator.js';
import { WheelOverlay } from './src/ui/wheelOverlay.js';

/**
 * GNOME Shell 51 extension entry point for Controller Ring OSK.
 */
export default class OskJoyExtension extends Extension {
    /**
     * Enables the extension, wires gamepad input, virtual output, Grab & Replay
     * orchestration, GSettings synchronization, and session-mode guards.
     */
    enable() {
        this._enabled = true;
        this._unsubscribers = [];
        this._settingsSignalIds = [];
        this._sessionModeSignalId = 0;
        this._steamMonitor = null;
        this._steamMonitorUnsub = null;
        this._settings = this.getSettings();

        const glibTimer = {
            scheduleTimeout: (ms, cb) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                cb();
                return GLib.SOURCE_REMOVE;
            }),
            cancelTimeout: (id) => {
                if (id)
                    GLib.source_remove(id);
            },
        };

        this._keymap = new Keymap();
        this._backend = new JoydevBackend();
        this._emitter = new ClutterKeyboardEmitter();
        this._pointerEmitter = new ClutterPointerEmitter();
        this._overlay = new WheelOverlay(this._keymap);
        this._replayer = new KeystrokeReplayer({
            emitter: this._emitter,
            canDeliver: (targetWindow) =>
                !this._isRestrictedSession() &&
                Main.modalCount === 0 &&
                !global.display.is_grabbed() &&
                (!targetWindow || global.display.focus_window === targetWindow),
            onFinished: () => {
                if (this._enabled && this._coordinator)
                    this._coordinator.syncDesktopKeysPause();
            },
        });
        this._focusGrab = new FocusGrabController({
            getActor: () => (this._overlay ? this._overlay.actor : null),
            setModalGrabTarget: (enabled) => this._overlay?.setModalGrabTarget(enabled),
            replayer: this._replayer,
            isRestricted: () => this._isRestrictedSession(),
            onCancel: () => this._coordinator?.cancelGrabbedOverlay(),
        });
        this._coordinator = new InputCoordinator({
            timer: glibTimer,
            keymap: this._keymap,
            emitter: this._emitter,
            pointerEmitter: this._pointerEmitter,
            overlay: this._overlay,
            focusGrab: this._focusGrab,
            hasConnectedDevices: this._backend.getDevices().length > 0,
            inputDeliveryMode: this._settings.get_string('input-delivery-mode'),
            restricted: this._isRestrictedSession(),
            desktopKeysEnabled: this._settings.get_boolean('desktop-keys-enabled'),
            disableDesktopKeysOnSteam: this._settings.get_boolean('disable-desktop-keys-on-steam'),
            showTypedOutput: this._settings.get_boolean('show-typed-output'),
            stickActionThreshold: this._settings.get_int('stick-action-threshold'),
        });
        this._indicator = new OskJoyIndicator({
            onToggle: () => {
                if (this._enabled)
                    this._coordinator.toggleOverlay();
            },
            onOpenPreferences: () => {
                if (this._enabled && !this._isRestrictedSession())
                    this.openPreferences();
            },
            settings: this._settings,
            restricted: this._isRestrictedSession(),
        });

        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._coordinator.setButtonStyle(this._settings.get_string('button-label-style'));
        this._overlay.setTransparency(this._settings.get_int('background-transparency'));
        this._overlay.setUiFontSize(this._settings.get_int('ui-font-size'));
        this._overlay.setTypedOutputFontSize(this._settings.get_int('typed-output-font-size'));
        this._overlay.setShowStatusMessages(this._settings.get_boolean('show-status-messages'));
        this._overlay.setShowStickPosition(this._settings.get_boolean('show-stick-position'));
        this._applyGlobalButtonBindings();

        this._settingsSignalIds.push(
            this._settings.connect('changed::input-delivery-mode', () => {
                if (this._enabled) {
                    this._coordinator.setInputDeliveryMode(
                        this._settings.get_string('input-delivery-mode')
                    );
                }
            }),
            this._settings.connect('changed::button-label-style', () => {
                if (this._enabled)
                    this._coordinator.setButtonStyle(this._settings.get_string('button-label-style'));
            }),
            this._settings.connect('changed::background-transparency', () => {
                if (this._enabled)
                    this._overlay.setTransparency(this._settings.get_int('background-transparency'));
            }),
            this._settings.connect('changed::ui-font-size', () => {
                if (this._enabled)
                    this._overlay.setUiFontSize(this._settings.get_int('ui-font-size'));
            }),
            this._settings.connect('changed::typed-output-font-size', () => {
                if (this._enabled)
                    this._overlay.setTypedOutputFontSize(this._settings.get_int('typed-output-font-size'));
            }),
            this._settings.connect('changed::show-typed-output', () => {
                if (this._enabled)
                    this._coordinator.setShowTypedOutput(this._settings.get_boolean('show-typed-output'));
            }),
            this._settings.connect('changed::stick-action-threshold', () => {
                if (this._enabled)
                    this._coordinator.setStickActionThreshold(this._settings.get_int('stick-action-threshold'));
            }),
            this._settings.connect('changed::show-stick-position', () => {
                if (this._enabled)
                    this._overlay.setShowStickPosition(this._settings.get_boolean('show-stick-position'));
            }),
            this._settings.connect('changed::show-status-messages', () => {
                if (this._enabled)
                    this._overlay.setShowStatusMessages(this._settings.get_boolean('show-status-messages'));
            }),
            this._settings.connect('changed::global-button-bindings', () => {
                if (this._enabled)
                    this._applyGlobalButtonBindings();
            }),
            this._settings.connect('changed::desktop-keys-enabled', () => {
                if (this._enabled) {
                    this._coordinator.setDesktopKeysEnabled(
                        this._settings.get_boolean('desktop-keys-enabled')
                    );
                }
            }),
            this._settings.connect('changed::disable-desktop-keys-on-steam', () => {
                if (this._enabled) {
                    this._coordinator.setDisableDesktopKeysOnSteam(
                        this._settings.get_boolean('disable-desktop-keys-on-steam')
                    );
                }
            })
        );

        this._sessionModeSignalId = Main.sessionMode.connect('updated', () => {
            if (this._enabled)
                this._onSessionModeUpdated();
        });

        this._unsubscribers.push(
            this._coordinator.on('overlay-toggled', ({ visible }) => {
                if (this._enabled)
                    this._indicator.setOverlayActive(visible);
            }),
            this._coordinator.on('active-device-changed', () => {
                if (this._enabled)
                    this._syncBackendStatus();
            }),
            this._backend.on('stick', (payload) => {
                if (this._enabled)
                    this._coordinator.handleStick(payload);
            }),
            this._backend.on('button', (buttonEvent) => {
                if (this._enabled)
                    this._coordinator.handleButton(buttonEvent);
            }),
            this._backend.on('connected', () => {
                if (!this._enabled)
                    return;

                this._coordinator.setConnectedDevices(this._backend.getDevices());
                this._syncBackendStatus();
            }),
            this._backend.on('disconnected', (payload) => {
                if (!this._enabled)
                    return;

                const devices = this._backend.getDevices();
                this._coordinator.handleDeviceDisconnected(payload, devices);
                this._coordinator.setConnectedDevices(devices);
                this._syncBackendStatus();
            }),
            this._backend.on('availability-changed', () => {
                if (this._enabled)
                    this._syncBackendStatus();
            })
        );

        this._syncSessionPolicy();

        const backend = this._backend;
        backend.start().then(() => {
            if (!this._enabled || this._backend !== backend) {
                backend.stop();
                return;
            }
            this._coordinator.setConnectedDevices(this._backend.getDevices());
            this._syncBackendStatus();
        }).catch((err) => {
            if (!this._enabled || this._backend !== backend)
                return;

            console.error(`[osk-joy] Failed to start gamepad backend: ${err?.message ?? err}`);
            this._indicator.setControllerConnected(false);
            this._overlay.setConnectionStatus({
                connected: false,
                deviceName: null,
                available: false,
                errorReason: err?.message ?? String(err),
            });
        });
    }

    /**
     * Synchronously disables the extension and cleans up all signals, timers,
     * UI actors, monitors, and virtual devices.
     *
     * Note: `"unlock-dialog"` is included in `metadata.json` (and `"gdm"` may be
     * installed system-wide via `scripts/install-gdm.sh`) so gamepad users can
     * open the non-focus-stealing OSK overlay to type lock-screen or login
     * passwords. Whenever `Main.sessionMode` is restricted (`isGreeter`,
     * `isLocked`, or `!allowSettings`), Global Keys, Steam monitoring, Settings
     * access, typed-output preview, Grab & Replay modal focus grabs, and
     * `Clutter.KeyController` key swallowing are suppressed for security and
     * privacy.
     */
    disable() {
        this._enabled = false;

        if (this._sessionModeSignalId) {
            Main.sessionMode.disconnect(this._sessionModeSignalId);
            this._sessionModeSignalId = 0;
        }

        if (this._settings && this._settingsSignalIds) {
            for (const signalId of this._settingsSignalIds)
                this._settings.disconnect(signalId);
        }
        this._settingsSignalIds = [];
        this._settings = null;

        for (const unsub of this._unsubscribers)
            unsub();
        this._unsubscribers = [];

        this._stopSteamMonitor();

        this._backend?.stop();
        this._backend = null;

        this._indicator?.destroy();
        this._indicator = null;

        this._coordinator?.destroy();
        this._coordinator = null;

        this._focusGrab?.destroy();
        this._focusGrab = null;

        this._replayer?.destroy();
        this._replayer = null;

        this._overlay?.destroy();
        this._overlay = null;

        this._emitter?.destroy();
        this._emitter = null;

        this._pointerEmitter?.destroy();
        this._pointerEmitter = null;

        this._keymap = null;
    }

    _isRestrictedSession() {
        return Boolean(
            Main.sessionMode.isGreeter ||
            Main.sessionMode.isLocked ||
            !Main.sessionMode.allowSettings
        );
    }

    _startSteamMonitor() {
        if (!this._enabled || this._steamMonitor)
            return;

        this._steamMonitor = new SteamMonitor();
        this._steamMonitorUnsub = this._steamMonitor.on('changed', (running) => {
            if (this._enabled)
                this._coordinator.setSteamRunning(running);
        });
        this._steamMonitor.start();
        this._coordinator.setSteamRunning(this._steamMonitor.isRunning());
    }

    _stopSteamMonitor() {
        if (this._steamMonitorUnsub) {
            this._steamMonitorUnsub();
            this._steamMonitorUnsub = null;
        }
        if (this._steamMonitor) {
            this._steamMonitor.destroy();
            this._steamMonitor = null;
        }
        if (this._enabled)
            this._coordinator.setSteamRunning(false);
    }

    _syncSessionPolicy() {
        if (!this._enabled)
            return;

        const restricted = this._isRestrictedSession();
        this._indicator.setRestrictedMode(restricted);
        this._coordinator.setRestricted(restricted);

        if (restricted)
            this._stopSteamMonitor();
        else
            this._startSteamMonitor();
    }

    _onSessionModeUpdated() {
        if (!this._enabled)
            return;

        this._coordinator.resetSessionState();
        this._indicator.setOverlayActive(false);
        this._syncSessionPolicy();
    }

    _applyGlobalButtonBindings() {
        if (!this._coordinator || !this._settings)
            return;

        const accelMap = this._settings.get_value('global-button-bindings').deepUnpack();
        this._coordinator.setGlobalButtonAccels(accelMap);
    }

    _syncBackendStatus() {
        if (!this._enabled)
            return;

        const devices = this._backend.getDevices();
        const connected = devices.length > 0;
        const activeDeviceId = this._coordinator.getActiveDeviceId();
        const selected = connected
            ? (devices.find((d) => d.id === activeDeviceId) ??
               devices.find((d) => d.hasSticks) ??
               devices[0])
            : null;
        const deviceName = selected
            ? (devices.length > 1 ? `${selected.name} (+${devices.length - 1})` : selected.name)
            : null;

        this._indicator.setControllerConnected(connected);
        this._overlay.setConnectionStatus({
            connected,
            deviceName,
            available: this._backend.isAvailable(),
            errorReason: this._backend.getAvailabilityReason(),
        });
    }
}
