import GLib from 'gi://GLib';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { ActivationController } from './src/core/activation.js';
import { buildDesktopButtonMap } from './src/core/accelerators.js';
import { DesktopKeysController, GlobalHotkeyTracker } from './src/core/desktopKeys.js';
import { Keymap } from './src/core/keymap.js';
import { TypedOutputBuffer } from './src/core/typedBuffer.js';
import { ManetteBackend } from './src/input/manetteBackend.js';
import { SteamMonitor } from './src/input/steamMonitor.js';
import { ClutterKeyboardEmitter, ClutterPointerEmitter } from './src/output/keyboardEmitter.js';
import { OskJoyIndicator } from './src/ui/indicator.js';
import { WheelOverlay } from './src/ui/wheelOverlay.js';

/**
 * GNOME Shell 51 extension entry point for Controller Ring OSK.
 */
export default class OskJoyExtension extends Extension {
    enable() {
        this._enabled = true;
        this._activeDeviceId = null;
        this._unsubscribers = [];
        this._settingsSignalIds = [];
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
        this._typedBuffer = new TypedOutputBuffer();
        this._activation = new ActivationController({ timer: glibTimer });
        this._hotkey = new GlobalHotkeyTracker();
        this._desktopKeys = new DesktopKeysController({ timer: glibTimer, paused: true });
        this._backend = new ManetteBackend();
        this._steamMonitor = new SteamMonitor();
        this._emitter = new ClutterKeyboardEmitter();
        this._pointerEmitter = new ClutterPointerEmitter();
        this._overlay = new WheelOverlay(this._keymap);
        this._indicator = new OskJoyIndicator({
            onToggle: () => this._toggleOverlay(),
            onOpenPreferences: () => this.openPreferences(),
            settings: this._settings,
        });

        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._overlay.setTransparency(this._settings.get_int('background-transparency'));
        this._overlay.setUiFontSize(this._settings.get_int('ui-font-size'));
        this._overlay.setTypedOutputFontSize(this._settings.get_int('typed-output-font-size'));
        this._syncShowTypedOutput();
        this._applyGlobalButtonBindings();

        this._settingsSignalIds.push(
            this._settings.connect('changed::background-transparency', () => {
                if (this._enabled)
                    this._overlay?.setTransparency(this._settings.get_int('background-transparency'));
            }),
            this._settings.connect('changed::ui-font-size', () => {
                if (this._enabled)
                    this._overlay?.setUiFontSize(this._settings.get_int('ui-font-size'));
            }),
            this._settings.connect('changed::typed-output-font-size', () => {
                if (this._enabled)
                    this._overlay?.setTypedOutputFontSize(this._settings.get_int('typed-output-font-size'));
            }),
            this._settings.connect('changed::show-typed-output', () => {
                if (this._enabled)
                    this._syncShowTypedOutput();
            }),
            this._settings.connect('changed::global-button-bindings', () => {
                if (this._enabled)
                    this._applyGlobalButtonBindings();
            }),
            this._settings.connect('changed::desktop-keys-enabled', () => {
                if (this._enabled)
                    this._syncDesktopKeysPause();
            }),
            this._settings.connect('changed::disable-desktop-keys-on-steam', () => {
                if (this._enabled)
                    this._syncDesktopKeysPause();
            })
        );

        this._unsubscribers.push(
            this._steamMonitor.on('changed', () => {
                if (this._enabled)
                    this._syncDesktopKeysPause();
            }),
            this._desktopKeys.on('key-down', ({ keyName }) => {
                if (this._enabled)
                    this._emitter?.keyDown(keyName);
            }),
            this._desktopKeys.on('key-up', ({ keyName }) => {
                if (this._enabled)
                    this._emitter?.keyUp(keyName);
            }),
            this._desktopKeys.on('scroll', ({ direction }) => {
                if (this._enabled)
                    this._pointerEmitter?.scrollVertical(direction);
            }),
            this._activation.on('state-changed', (state) => {
                if (this._enabled)
                    this._overlay?.updateState(state);
            }),
            this._activation.on('modifier-changed', ({ modifier, pressed, modifiers }) => {
                if (!this._enabled)
                    return;

                this._keymap?.setModifiers(modifiers);
                this._emitter?.setModifierPressed(modifier, pressed);
            }),
            this._activation.on('activate', ({ layer1, layer2 }) => {
                if (!this._enabled || !this._overlay?.isVisible())
                    return;

                const entry = this._keymap?.resolveSymbol(layer1, layer2);
                if (!entry)
                    return;

                this._emitter?.emitChar(entry.emitChar, {
                    exactUnshifted: entry.exactUnshifted,
                });
                this._recordTypedOutput((buf) => buf.appendChar(entry.emitChar));
                this._overlay?.flashEmitted(layer1, layer2);
            }),
            this._activation.on('button-activate', ({ button, layer1 }) => {
                if (!this._enabled || !this._overlay?.isVisible())
                    return;

                const binding = this._keymap?.getButtonBinding(button, layer1);
                if (!binding)
                    return;

                const emitOptions = { exactUnshifted: binding.exactUnshifted };
                if (binding.emitChar !== null)
                    this._emitter?.emitChar(binding.emitChar, emitOptions);
                else if (binding.keyName)
                    this._emitter?.emitNamedKey(binding.keyName, emitOptions);

                this._recordTypedOutput((buf) => {
                    if (binding.emitChar !== null)
                        buf.appendChar(binding.emitChar);
                    else if (binding.keyName)
                        buf.applyNamedKey(binding.keyName);
                });
                this._overlay?.flashButton(button, binding.label);
            }),
            this._activation.on('dpad-activate', ({ keyName }) => {
                if (!this._enabled || !this._overlay?.isVisible())
                    return;

                this._emitter?.emitNamedKey(keyName);
                this._overlay?.flashAction(keyName);
            }),
            this._backend.on('stick', ({ deviceId, stick, x, y }) => {
                if (!this._enabled)
                    return;

                this._activateDevice(deviceId);
                if (this._overlay?.isVisible())
                    this._activation?.updateStick(stick, x, y);
                else
                    this._desktopKeys?.updateStick(stick, x, y);
            }),
            this._backend.on('button', (buttonEvent) => {
                if (!this._enabled)
                    return;

                this._activateDevice(buttonEvent?.deviceId);

                const { consumed, toggleOverlay } = this._hotkey?.handleButton(buttonEvent) ?? {
                    consumed: false,
                    toggleOverlay: false,
                };
                if (toggleOverlay)
                    this._toggleOverlay();
                if (consumed)
                    return;

                if (this._overlay?.isVisible())
                    this._activation?.handleButton(buttonEvent);
                else
                    this._desktopKeys?.handleButton(buttonEvent);
            }),
            this._backend.on('connected', () => this._syncBackendStatus()),
            this._backend.on('disconnected', (payload) => {
                if (!this._enabled)
                    return;

                const devices = this._backend?.getDevices() ?? [];
                if (payload?.id === this._activeDeviceId || devices.length === 0) {
                    this._activeDeviceId = null;
                    this._activation?.reset();
                    this._desktopKeys?.reset();
                    this._hotkey?.reset();
                }
                this._syncBackendStatus();
            }),
            this._backend.on('availability-changed', () => this._syncBackendStatus())
        );

        this._steamMonitor.start();
        this._syncDesktopKeysPause();

        const backend = this._backend;
        backend.start().then(() => {
            if (!this._enabled) {
                backend.stop();
                return;
            }
            this._syncBackendStatus();
        }).catch((err) => {
            if (!this._enabled)
                return;

            console.error(`[osk-joy] Failed to start gamepad backend: ${err?.message ?? err}`);
            this._indicator?.setControllerConnected(false);
            this._overlay?.setConnectionStatus({
                connected: false,
                deviceName: null,
                available: false,
                errorReason: err?.message ?? String(err),
            });
        });
    }

    disable() {
        this._activation?.reset();
        this._desktopKeys?.reset();
        this._hotkey?.reset();
        this._typedBuffer?.clear();
        this._overlay?.setTypedText('');
        this._enabled = false;

        if (this._settings && this._settingsSignalIds) {
            for (const signalId of this._settingsSignalIds)
                this._settings.disconnect(signalId);
        }
        this._settingsSignalIds = [];
        this._settings = null;

        for (const unsub of this._unsubscribers)
            unsub();
        this._unsubscribers = [];

        this._steamMonitor?.destroy();
        this._steamMonitor = null;

        this._indicator?.destroy();
        this._indicator = null;

        this._overlay?.destroy();
        this._overlay = null;

        this._backend?.stop();
        this._backend = null;

        this._emitter?.destroy();
        this._emitter = null;

        this._pointerEmitter?.destroy();
        this._pointerEmitter = null;

        this._desktopKeys = null;
        this._hotkey = null;
        this._activation = null;
        this._typedBuffer = null;
        this._keymap = null;
        this._activeDeviceId = null;
    }

    _activateDevice(deviceId) {
        if (!deviceId || deviceId === this._activeDeviceId)
            return;

        this._activeDeviceId = deviceId;
        this._syncBackendStatus();
    }

    _toggleOverlay() {
        if (!this._enabled || !this._overlay)
            return;

        const visible = this._overlay.toggle();
        this._indicator?.setOverlayActive(visible);

        if (!visible) {
            this._activation?.reset();
            this._typedBuffer?.clear();
            this._overlay.setTypedText('');
        }

        this._desktopKeys?.reset();
        this._syncDesktopKeysPause();
    }

    _recordTypedOutput(updater) {
        if (!this._enabled || !this._keymap || !this._settings || !this._typedBuffer)
            return;
        if (this._keymap.isNonShiftModifierActive() || !this._settings.get_boolean('show-typed-output'))
            return;

        updater(this._typedBuffer);
        this._overlay?.setTypedText(this._typedBuffer.getText());
    }

    _syncShowTypedOutput() {
        if (!this._settings)
            return;

        const show = this._settings.get_boolean('show-typed-output');
        this._overlay?.setShowTypedOutput(show);
        if (!show) {
            this._typedBuffer?.clear();
            this._overlay?.setTypedText('');
        } else {
            this._overlay?.setTypedText(this._typedBuffer?.getText() ?? '');
        }
    }

    _applyGlobalButtonBindings() {
        if (!this._desktopKeys || !this._settings)
            return;

        const accelMap = this._settings.get_value('global-button-bindings').deepUnpack();
        this._desktopKeys.setButtonMap(buildDesktopButtonMap(accelMap));
    }

    _syncDesktopKeysPause() {
        if (!this._desktopKeys || !this._settings)
            return;

        const paused =
            !this._enabled ||
            (this._overlay?.isVisible() ?? false) ||
            !this._settings.get_boolean('desktop-keys-enabled') ||
            (
                this._settings.get_boolean('disable-desktop-keys-on-steam') &&
                (this._steamMonitor?.isRunning() ?? false)
            );

        this._desktopKeys.setPaused(paused);
    }

    _syncBackendStatus() {
        if (!this._enabled || !this._backend)
            return;

        const devices = this._backend.getDevices();
        const connected = devices.length > 0;
        const selected = connected
            ? (devices.find((d) => d.id === this._activeDeviceId) ??
               devices.find((d) => d.hasSticks) ??
               devices[0])
            : null;
        const deviceName = selected
            ? (devices.length > 1 ? `${selected.name} (+${devices.length - 1})` : selected.name)
            : null;

        this._indicator?.setControllerConnected(connected);
        this._overlay?.setConnectionStatus({
            connected,
            deviceName,
            available: this._backend.isAvailable(),
            errorReason: this._backend.getAvailabilityReason(),
        });
    }
}
