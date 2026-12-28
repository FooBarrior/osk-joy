import GLib from 'gi://GLib';

import { Extension } from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import { ActivationController } from './src/core/activation.js';
import { Keymap } from './src/core/keymap.js';
import { ManetteBackend } from './src/input/manetteBackend.js';
import { ClutterKeyboardEmitter } from './src/output/keyboardEmitter.js';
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

        this._keymap = new Keymap();
        this._activation = new ActivationController({
            timer: {
                scheduleTimeout: (ms, cb) => GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                    cb();
                    return GLib.SOURCE_REMOVE;
                }),
                cancelTimeout: (id) => {
                    if (id)
                        GLib.source_remove(id);
                },
            },
        });
        this._backend = new ManetteBackend();
        this._emitter = new ClutterKeyboardEmitter();
        this._overlay = new WheelOverlay(this._keymap);
        this._indicator = new OskJoyIndicator(() => this._toggleOverlay());

        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._unsubscribers.push(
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

                this._overlay?.flashButton(button, binding.label);
            }),
            this._activation.on('dpad-activate', ({ keyName }) => {
                if (!this._enabled || !this._overlay?.isVisible())
                    return;

                this._emitter?.emitNamedKey(keyName);
                this._overlay?.flashAction(keyName);
            }),
            this._backend.on('stick', ({ deviceId, stick, x, y }) => {
                if (!this._enabled || !this._overlay?.isVisible())
                    return;

                this._activateDevice(deviceId);
                this._activation?.updateStick(stick, x, y);
            }),
            this._backend.on('button', (buttonEvent) => {
                if (!this._enabled || !this._overlay?.isVisible())
                    return;

                this._activateDevice(buttonEvent?.deviceId);
                this._activation?.handleButton(buttonEvent);
            }),
            this._backend.on('connected', () => this._syncBackendStatus()),
            this._backend.on('disconnected', (payload) => {
                if (!this._enabled)
                    return;

                const devices = this._backend?.getDevices() ?? [];
                if (payload?.id === this._activeDeviceId || devices.length === 0) {
                    this._activeDeviceId = null;
                    this._activation?.reset();
                }
                this._syncBackendStatus();
            }),
            this._backend.on('availability-changed', () => this._syncBackendStatus())
        );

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
        this._enabled = false;

        for (const unsub of this._unsubscribers)
            unsub();
        this._unsubscribers = [];

        this._indicator?.destroy();
        this._indicator = null;

        this._overlay?.destroy();
        this._overlay = null;

        this._backend?.stop();
        this._backend = null;

        this._emitter?.destroy();
        this._emitter = null;

        this._activation = null;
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

        if (!visible)
            this._activation?.reset();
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
