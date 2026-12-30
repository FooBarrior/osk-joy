/**
 * Pure-JS coordinator for gamepad routing, OSK Shift/modifier synchronization,
 * live typed-output preview, Grab & Replay composition state machine, overlay
 * toggling, and Global Keys pause arbitration.
 */

import { buildDesktopButtonMap } from './accelerators.js';
import {
    ActivationController,
    DEFAULT_STICK_THRESHOLD_PERCENT,
    computeScaledThresholds,
    normalizeStickThresholdPercent,
} from './activation.js';
import { normalizeInputDeliveryMode } from './compositionBuffer.js';
import { GrabCompositionSession, LiveDeliverySession } from './deliverySessions.js';
import { DesktopKeysController, GlobalHotkeyTracker } from './desktopKeys.js';
import { EventEmitter } from './eventEmitter.js';
import { Keymap } from './keymap.js';
import { TypedOutputBuffer } from './typedBuffer.js';

/**
 * Routes gamepad stick/button events between the OSK overlay and Global Keys,
 * delegates active OSK input to `LiveDeliverySession` or
 * `GrabCompositionSession`, and enforces restricted-session, replay, and Steam
 * pause policies.
 *
 * Emits `'overlay-toggled'` (`{ visible }`) and `'active-device-changed'`
 * (`{ activeDeviceId }`).
 */
export class InputCoordinator extends EventEmitter {
    /**
     * @param {{
     *   timer?: { scheduleTimeout: (ms: number, cb: () => void) => any, cancelTimeout: (id: any) => void }|null,
     *   keymap?: Keymap|null,
     *   typedBuffer?: TypedOutputBuffer|null,
     *   activation?: ActivationController|null,
     *   hotkey?: GlobalHotkeyTracker|null,
     *   desktopKeys?: DesktopKeysController|null,
     *   emitter?: {
     *     emitChar?: Function,
     *     emitNamedKey?: Function,
     *     setModifierPressed?: Function,
     *     releaseAllKeys?: Function,
     *     releaseAllModifiers?: Function,
     *     keyDown?: Function,
     *     keyUp?: Function
     *   }|null,
     *   pointerEmitter?: { scrollVertical?: Function }|null,
     *   overlay?: {
     *     isVisible: () => boolean,
     *     show: () => void,
     *     hide: () => void,
     *     updateState: Function,
     *     flashEmitted: Function,
     *     flashButton: Function,
     *     flashAction: Function,
     *     setShowTypedOutput: Function,
     *     setTypedText: Function,
     *     setCompositionMode: Function,
     *     setCompositionDisplay: Function,
     *     setButtonStyle: Function
     *   }|null,
     *   focusGrab?: {
     *     acquire: () => boolean,
     *     releaseAndReplay: (payload: { text: string, trailingReturn: boolean }|null) => void,
     *     cancelReplay: () => void,
     *     isReplaying?: () => boolean
     *   }|null,
     *   hasConnectedDevices?: boolean,
     *   inputDeliveryMode?: 'live'|'grab-and-replay'|'auto-steam',
     *   desktopKeysEnabled?: boolean,
     *   disableDesktopKeysOnSteam?: boolean,
     *   showTypedOutput?: boolean,
     *   stickActionThreshold?: number,
     *   restricted?: boolean,
     *   steamRunning?: boolean
     * }} [options] Coordinator dependencies and initial policy flags.
     */
    constructor(options = {}) {
        super();
        const {
            timer = null,
            keymap = null,
            typedBuffer = null,
            activation = null,
            hotkey = null,
            desktopKeys = null,
            emitter = null,
            pointerEmitter = null,
            overlay = null,
            focusGrab = null,
            hasConnectedDevices = true,
            inputDeliveryMode = 'auto-steam',
            desktopKeysEnabled = true,
            disableDesktopKeysOnSteam = true,
            showTypedOutput = true,
            stickActionThreshold = DEFAULT_STICK_THRESHOLD_PERCENT,
            restricted = false,
            steamRunning = false,
        } = options ?? {};

        this._keymap = keymap ?? new Keymap();
        this._typedBuffer = typedBuffer ?? new TypedOutputBuffer();
        this._stickActionThreshold = normalizeStickThresholdPercent(stickActionThreshold);
        this._activation = activation ?? new ActivationController({
            timer,
            thresholds: computeScaledThresholds(this._stickActionThreshold),
        });
        this._hotkey = hotkey ?? new GlobalHotkeyTracker();
        this._desktopKeys = desktopKeys ?? new DesktopKeysController({
            timer,
            paused: true,
            scrollThreshold: this._stickActionThreshold / 100,
        });
        this._emitter = emitter;
        this._pointerEmitter = pointerEmitter;
        this._overlay = overlay;
        this._focusGrab = focusGrab;

        this._destroyed = false;
        this._activeDeviceId = null;
        this._hasConnectedDevices = Boolean(hasConnectedDevices ?? true);
        this._restricted = Boolean(restricted);
        this._desktopKeysEnabled = Boolean(desktopKeysEnabled);
        this._disableDesktopKeysOnSteam = Boolean(disableDesktopKeysOnSteam);
        this._showTypedOutput = Boolean(showTypedOutput);
        this._steamRunning = Boolean(steamRunning);
        this._inputDeliveryMode = normalizeInputDeliveryMode(inputDeliveryMode);

        this._liveSession = new LiveDeliverySession({
            keymap: this._keymap,
            emitter: this._emitter,
            typedBuffer: this._typedBuffer,
            overlay: this._overlay,
            isShowTypedOutput: () => this._showTypedOutput,
            isRestricted: () => this._restricted,
        });
        this._grabSession = new GrabCompositionSession({
            keymap: this._keymap,
            overlay: this._overlay,
            onCommit: (commitMode) => this._closeOverlay(commitMode),
        });
        this._activeSession = this._liveSession;

        this._unsubscribers = [
            this._desktopKeys.on('key-down', ({ keyName }) => {
                if (!this._destroyed)
                    this._emitter?.keyDown(keyName);
            }),
            this._desktopKeys.on('key-up', ({ keyName }) => {
                if (!this._destroyed)
                    this._emitter?.keyUp(keyName);
            }),
            this._desktopKeys.on('scroll', ({ direction }) => {
                if (!this._destroyed)
                    this._pointerEmitter?.scrollVertical(direction);
            }),
            this._activation.on('state-changed', (state) => {
                if (!this._destroyed)
                    this._overlay?.updateState(state);
            }),
            this._activation.on('modifier-changed', (payload) => {
                this._handleModifierChanged(payload);
            }),
            this._activation.on('activate', (payload) => {
                this._handleWheelActivate(payload);
            }),
            this._activation.on('button-activate', (payload) => {
                this._handleButtonActivate(payload);
            }),
            this._activation.on('dpad-activate', (payload) => {
                this._handleDpadActivate(payload);
            }),
        ];

        this.syncShowTypedOutput();
        this.syncDesktopKeysPause();
    }

    /**
     * Returns the currently active gamepad device ID, if any.
     *
     * @returns {string|null} Active device ID or `null`.
     */
    getActiveDeviceId() {
        return this._activeDeviceId;
    }

    /**
     * Updates the configured input delivery mode (`'live'`, `'grab-and-replay'`,
     * or `'auto-steam'`). Takes effect on the next overlay open.
     *
     * @param {string|null|undefined} mode Input delivery mode identifier.
     */
    setInputDeliveryMode(mode) {
        if (this._destroyed)
            return;

        this._inputDeliveryMode = normalizeInputDeliveryMode(mode);
    }

    /**
     * Returns the configured input delivery mode.
     *
     * @returns {'live'|'grab-and-replay'|'auto-steam'} Configured mode.
     */
    getInputDeliveryMode() {
        return this._inputDeliveryMode;
    }

    /**
     * Returns the active delivery mode for the currently open overlay session.
     *
     * @returns {'live'|'grab'} Active delivery mode (`'live'` when closed).
     */
    getActiveDeliveryMode() {
        return this._activeSession?.mode ?? 'live';
    }

    /**
     * Routes an analog stick update to the OSK activation state machine when
     * the overlay is visible, or to Global Keys otherwise.
     *
     * @param {{ deviceId?: string, stick: 'left'|'right', x: number, y: number }} payload Stick event.
     */
    handleStick(payload) {
        if (this._destroyed || !payload)
            return;

        const { deviceId, stick, x, y } = payload;
        this._activateDevice(deviceId);

        if (this._overlay?.isVisible())
            this._activation.updateStick(stick, x, y);
        else
            this._desktopKeys.updateStick(stick, x, y);
    }

    /**
     * Handles the Guide+A global toggle chord and routes remaining button
     * events to either the OSK overlay or Global Keys.
     *
     * @param {{ deviceId?: string, name?: string, pressed?: boolean }} buttonEvent Button event.
     */
    handleButton(buttonEvent) {
        if (this._destroyed)
            return;

        this._activateDevice(buttonEvent?.deviceId);

        const { consumed, toggleOverlay } = this._hotkey.handleButton(buttonEvent);
        if (toggleOverlay)
            this.toggleOverlay({ commit: true });
        if (consumed)
            return;

        if (this._overlay?.isVisible())
            this._activation.handleButton(buttonEvent);
        else
            this._desktopKeys.handleButton(buttonEvent);
    }

    /**
     * Updates whether at least one gamepad is currently connected. Cancels any
     * active Grab & Replay modal session immediately when no gamepads remain.
     *
     * @param {Array<{ id: string }>|null|undefined} connectedDevices Currently connected devices.
     */
    setConnectedDevices(connectedDevices) {
        if (this._destroyed)
            return;

        this._hasConnectedDevices = Array.isArray(connectedDevices) && connectedDevices.length > 0;
        if (!this._hasConnectedDevices && this._activeSession.mode === 'grab')
            this._closeOverlay('cancel');
    }

    /**
     * Cancels and closes the overlay whenever a Grab & Replay modal session is
     * active, even if the overlay actor has already become non-visible.
     */
    cancelGrabbedOverlay() {
        if (this._destroyed || this._activeSession.mode !== 'grab')
            return;

        this._closeOverlay('cancel');
    }

    /**
     * Resets input controllers and releases held virtual keys/modifiers when
     * any gamepad disconnects, cancels any active grabbed session if zero
     * gamepads remain, and clears active device tracking when the active or
     * last gamepad disconnects.
     *
     * @param {{ id?: string }|null|undefined} payload Disconnected device payload.
     * @param {Array<{ id: string }>} [connectedDevices=[]] Remaining connected devices.
     */
    handleDeviceDisconnected(payload, connectedDevices = []) {
        if (this._destroyed)
            return;

        const devices = Array.isArray(connectedDevices) ? connectedDevices : [];
        this._hasConnectedDevices = devices.length > 0;
        if (!this._hasConnectedDevices && this._activeSession.mode === 'grab')
            this._closeOverlay('cancel');

        this._activation.reset();
        this._keymap.setModifiers(this._activation.getState().modifiers);
        this._desktopKeys.reset();
        this._hotkey.reset();
        this._emitter?.releaseAllKeys();
        this._emitter?.releaseAllModifiers();

        if (payload?.id === this._activeDeviceId || devices.length === 0) {
            const hadActiveDevice = this._activeDeviceId !== null;
            this._activeDeviceId = null;
            if (hadActiveDevice)
                this._emit('active-device-changed', { activeDeviceId: null });
        }
    }

    /**
     * Opens or closes the OSK overlay. When closing an active Grab & Replay
     * session, `commit: true` replays buffered text without a trailing Return
     * while `commit: false` discards the buffer.
     *
     * @param {{ commit?: boolean }} [options] Toggle behavior when closing.
     */
    toggleOverlay(options = {}) {
        if (this._destroyed || !this._overlay)
            return;

        if (this._overlay.isVisible()) {
            const { commit = true } = options ?? {};
            this._closeOverlay(commit ? 'commit' : 'cancel');
            return;
        }

        this._openOverlay();
    }

    /**
     * Applies the stick action threshold percent to OSK and Global Keys scroll.
     *
     * @param {number} percent Requested percent (normalized to 25-85).
     */
    setStickActionThreshold(percent) {
        if (this._destroyed)
            return;

        this._stickActionThreshold = normalizeStickThresholdPercent(percent);
        this._activation.setThresholds(computeScaledThresholds(this._stickActionThreshold));
        this._desktopKeys.setScrollThreshold(this._stickActionThreshold / 100);
    }

    /**
     * @returns {number} Current stick action threshold percent.
     */
    getStickActionThreshold() {
        return this._stickActionThreshold;
    }

    /**
     * Hides the overlay if open (discarding any grabbed composition), cancels
     * any pending replay, releases held keys and modifiers, clears the
     * typed-output buffer, and re-evaluates Global Keys pause state.
     */
    resetSessionState() {
        if (this._destroyed)
            return;

        this._resetOpenOrIdleState();
        this._emitter?.releaseAllKeys();
        this._emitter?.releaseAllModifiers();
        this.syncDesktopKeysPause();
    }

    /**
     * Updates restricted-session mode (lock screen / greeter). Cancels any
     * pending replay and closes an active grabbed session immediately.
     *
     * @param {boolean} restricted Whether the session mode is restricted.
     */
    setRestricted(restricted) {
        if (this._destroyed)
            return;

        this._restricted = Boolean(restricted);
        if (this._restricted) {
            this._focusGrab?.cancelReplay();
            if (this._activeSession.mode === 'grab')
                this._closeOverlay('cancel');
        }
        this.syncShowTypedOutput();
        this.syncDesktopKeysPause();
    }

    /**
     * Enables or disables Global Keys desktop actions.
     *
     * @param {boolean} enabled Whether Global Keys are enabled.
     */
    setDesktopKeysEnabled(enabled) {
        if (this._destroyed)
            return;

        this._desktopKeysEnabled = Boolean(enabled);
        this.syncDesktopKeysPause();
    }

    /**
     * Configures whether Global Keys pause automatically while Steam runs.
     *
     * @param {boolean} enabled Whether Steam auto-pause is enabled.
     */
    setDisableDesktopKeysOnSteam(enabled) {
        if (this._destroyed)
            return;

        this._disableDesktopKeysOnSteam = Boolean(enabled);
        this.syncDesktopKeysPause();
    }

    /**
     * Updates whether Steam is currently running.
     *
     * @param {boolean} running Whether Steam is active.
     */
    setSteamRunning(running) {
        if (this._destroyed)
            return;

        this._steamRunning = Boolean(running);
        this.syncDesktopKeysPause();
    }

    /**
     * Enables or disables the on-screen typed-output preview bar.
     *
     * @param {boolean} enabled Whether typed output should be displayed.
     */
    setShowTypedOutput(enabled) {
        if (this._destroyed)
            return;

        this._showTypedOutput = Boolean(enabled);
        this.syncShowTypedOutput();
    }

    /**
     * Updates Global Keys button bindings from a GTK accelerator dictionary.
     *
     * @param {Record<string, string>|null|undefined} accelMap Button ID to accelerator map.
     */
    setGlobalButtonAccels(accelMap) {
        if (this._destroyed)
            return;

        this._desktopKeys.setButtonMap(buildDesktopButtonMap(accelMap));
    }

    /**
     * Propagates controller button label style to the keymap and overlay.
     *
     * @param {string|null|undefined} style Button label style (`'playstation'|'xbox'`).
     */
    setButtonStyle(style) {
        if (this._destroyed)
            return;

        this._keymap.setButtonStyle(style);
        this._overlay?.setButtonStyle(style);
    }

    /**
     * Synchronizes typed-output preview visibility and clears buffered text
     * whenever the preview is disabled or the session is restricted.
     */
    syncShowTypedOutput() {
        if (this._destroyed)
            return;

        const show = !this._restricted && this._showTypedOutput;
        this._overlay?.setShowTypedOutput(show);
        if (!show) {
            this._liveSession.reset();
        } else {
            this._overlay?.setTypedText(this._typedBuffer.getText());
        }
    }

    /**
     * Recomputes and applies whether Global Keys must be paused.
     */
    syncDesktopKeysPause() {
        if (this._destroyed)
            return;

        const paused =
            this._restricted ||
            (this._overlay?.isVisible() ?? false) ||
            Boolean(this._focusGrab?.isReplaying?.()) ||
            !this._desktopKeysEnabled ||
            (this._disableDesktopKeysOnSteam && this._steamRunning);

        this._desktopKeys.setPaused(paused);
    }

    /**
     * Cancels any pending replay, closes any visible/grabbed overlay session,
     * resets controllers, unsubscribes internal signals, and releases references.
     */
    destroy() {
        if (this._destroyed)
            return;

        this._resetOpenOrIdleState();
        this._destroyed = true;

        for (const unsub of this._unsubscribers)
            unsub();
        this._unsubscribers = [];

        this._clearListeners();
        this._activeDeviceId = null;
        this._liveSession = null;
        this._grabSession = null;
        this._activeSession = null;
        this._keymap = null;
        this._typedBuffer = null;
        this._activation = null;
        this._hotkey = null;
        this._desktopKeys = null;
        this._emitter = null;
        this._pointerEmitter = null;
        this._overlay = null;
        this._focusGrab = null;
    }

    _resetOpenOrIdleState() {
        this._focusGrab?.cancelReplay();

        if (this._overlay?.isVisible() || this._activeSession.mode === 'grab') {
            this._closeOverlay('cancel');
        } else {
            this._activation.reset();
            this._keymap.setModifiers(this._activation.getState().modifiers);
            this._desktopKeys.reset();
            this._grabSession.clear();
            this._liveSession.reset();
        }

        this._hotkey.reset();
    }

    _resolveDeliveryMode() {
        if (this._restricted || !this._hasConnectedDevices)
            return 'live';
        if (this._inputDeliveryMode === 'grab-and-replay')
            return 'grab';
        if (this._inputDeliveryMode === 'auto-steam')
            return this._steamRunning ? 'grab' : 'live';
        return 'live';
    }

    _openOverlay() {
        this._desktopKeys.reset();
        this._overlay.show();
        if (!this._overlay.isVisible()) {
            this.syncDesktopKeysPause();
            return;
        }

        const desiredMode = this._resolveDeliveryMode();
        let grabbed = false;
        if (desiredMode === 'grab') {
            grabbed = this._focusGrab?.acquire() === true;
            if (!grabbed)
                this._focusGrab?.cancelReplay();
        } else {
            this._focusGrab?.cancelReplay();
        }

        if (grabbed) {
            this._activeSession = this._grabSession;
            this._grabSession.reset();
            this._overlay.setCompositionMode(true);
            this._grabSession.syncDisplay();
        } else {
            this._activeSession = this._liveSession;
            this._overlay.setCompositionMode(false);
        }

        this._activation.reset();
        this._keymap.setModifiers(this._activation.getState().modifiers);
        this._liveSession.reset();
        this.syncDesktopKeysPause();
        this._emit('overlay-toggled', { visible: true });
    }

    _closeOverlay(commitMode = 'cancel') {
        const wasGrab = this._activeSession.mode === 'grab';
        let replayPayload = null;
        if (wasGrab && commitMode === 'commit') {
            replayPayload = {
                text: this._grabSession.getText(),
                trailingReturn: false,
            };
        } else if (wasGrab && commitMode === 'commit-enter') {
            replayPayload = {
                text: this._grabSession.getText(),
                trailingReturn: true,
            };
        }

        // Reset activation before leaving grab mode so grabbed sessions never
        // emit stray modifier releases to the virtual keyboard emitter.
        this._activation.reset();
        this._keymap.setModifiers(this._activation.getState().modifiers);

        this._grabSession.clear();
        this._activeSession = this._liveSession;
        if (this._overlay)
            this._overlay.setCompositionMode(false);
        this._liveSession.reset();

        if (wasGrab)
            this._focusGrab?.releaseAndReplay(replayPayload);

        if (this._overlay)
            this._overlay.hide();

        this._desktopKeys.reset();
        this.syncDesktopKeysPause();
        this._emit('overlay-toggled', { visible: false });
    }

    _activateDevice(deviceId) {
        if (this._destroyed || !deviceId || deviceId === this._activeDeviceId)
            return;

        this._activeDeviceId = deviceId;
        this._emit('active-device-changed', { activeDeviceId: deviceId });
    }

    _handleModifierChanged(payload) {
        if (this._destroyed)
            return;

        this._keymap.setModifiers(payload.modifiers);
        this._activeSession.handleModifier(payload);
    }

    _handleWheelActivate({ layer1, layer2 }) {
        if (this._destroyed || !this._overlay?.isVisible())
            return;

        this._activeSession.handleSymbol({
            layer1,
            layer2,
            modifiers: this._activation.getState().modifiers,
        });
    }

    _handleButtonActivate({ button, layer1, modifiers }) {
        if (this._destroyed || !this._overlay?.isVisible())
            return;

        this._activeSession.handleButton({
            button,
            layer1,
            modifiers: modifiers ?? this._activation.getState().modifiers,
        });
    }

    _handleDpadActivate({ keyName }) {
        if (this._destroyed || !this._overlay?.isVisible())
            return;

        this._activeSession.handleDpad({
            keyName,
            modifiers: this._activation.getState().modifiers,
        });
    }
}
