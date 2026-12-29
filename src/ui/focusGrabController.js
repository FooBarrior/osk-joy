import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const EXTEST_VENDOR_ID = 0x1234;
const EXTEST_PRODUCT_ID = 0x5678;
const EXTEST_DEVICE_NAME = 'extest fake device';

/**
 * Returns whether a Clutter event originated from Steam's extest virtual input
 * device (`0x1234:0x5678` / `'extest fake device'`).
 *
 * @param {Clutter.Event|null|undefined} event Current Clutter event.
 * @returns {boolean} True if the event was synthesized by Steam extest.
 */
function isExtestEvent(event) {
    const dev = event ? event.get_source_device() : null;
    if (!dev)
        return false;

    return (
        (dev.get_vendor_id() === EXTEST_VENDOR_ID && dev.get_product_id() === EXTEST_PRODUCT_ID) ||
        dev.get_device_name() === EXTEST_DEVICE_NAME
    );
}

/**
 * Manages a GNOME Shell 51 modal focus grab during Grab & Replay composition
 * and delegates paced keystroke replay to an injected `KeystrokeReplayer`
 * after restoring focus to the previous window.
 */
export class FocusGrabController {
    /**
     * @param {{
     *   getActor?: (() => Clutter.Actor|null)|null,
     *   setModalGrabTarget?: ((enabled: boolean) => void)|null,
     *   replayer?: {
     *     isReplaying: () => boolean,
     *     getTargetWindow: () => any,
     *     scheduleAfterFocus: (display: any, prevWindow: any, payload: { text?: string, trailingReturn?: boolean }) => void,
     *     cancel: () => void,
     *   }|null,
     *   isRestricted?: (() => boolean)|null,
     *   onCancel?: (() => void)|null,
     * }} [options] Controller dependencies.
     */
    constructor({
        getActor = null,
        setModalGrabTarget = null,
        replayer = null,
        isRestricted = () => false,
        onCancel = null,
    } = {}) {
        this._getActor = typeof getActor === 'function' ? getActor : () => null;
        this._setModalGrabTarget = typeof setModalGrabTarget === 'function' ? setModalGrabTarget : null;
        this._replayer = replayer ?? null;
        this._isRestricted = typeof isRestricted === 'function' ? isRestricted : () => false;
        this._onCancel = typeof onCancel === 'function' ? onCancel : null;

        this._grab = null;
        this._grabActor = null;
        this._actorDestroyId = 0;
        this._keyController = null;
        this._keyPressId = 0;
        this._keyReleaseId = 0;
        this._escapeCancelPending = false;
        this._cancelIdleId = 0;
        this._prevWindow = null;
        this._prevWindowUnmanagedId = 0;
        this._hadPrevWindow = false;
        this._destroyed = false;
    }

    /**
     * Returns whether a modal focus grab is currently held.
     *
     * @returns {boolean} True when modal grab is active.
     */
    isGrabbed() {
        return this._grab !== null;
    }

    /**
     * Returns whether a post-close keystroke replay is pending or in progress.
     *
     * @returns {boolean} True while the injected replayer is active.
     */
    isReplaying() {
        return Boolean(this._replayer?.isReplaying());
    }

    /**
     * Acquires a Shell modal grab on the overlay actor, swallows keyboard events
     * in capture phase (while preserving physical keyboard Escape as an escape
     * hatch), and deactivates the previously focused XDG toplevel so games using
     * raw hidraw input pause while composing text.
     *
     * @returns {boolean} True if the modal grab was acquired.
     */
    acquire() {
        if (this._destroyed || this._grab || this._isRestricted())
            return false;

        if (Main.modalCount > 0 || global.display.is_grabbed())
            return false;

        const actor = this._getActor();
        if (!actor)
            return false;

        // Capture any in-flight replay target BEFORE cancelling replay so rapid
        // close+reopen on XWayland retains the previous target window.
        const pendingTarget = this._replayer ? this._replayer.getTargetWindow() : null;
        this.cancelReplay();
        this._clearCancelIdle();
        this._escapeCancelPending = false;
        this._clearPrevWindow();

        const prevWindow = global.display.focus_window ?? pendingTarget;
        this._hadPrevWindow = Boolean(prevWindow);
        if (prevWindow) {
            this._prevWindow = prevWindow;
            this._prevWindowUnmanagedId = prevWindow.connect('unmanaged', () => {
                this._clearPrevWindow();
            });
        }

        this._applyModalGrabTarget(actor, true);

        const keyController = new Clutter.KeyController();
        const keyPressId = keyController.connect('key-press', () => {
            const [hasKey, key] = keyController.get_key();
            if (hasKey && key === Clutter.KEY_Escape && !isExtestEvent(Clutter.get_current_event()))
                this._escapeCancelPending = true;
            return Clutter.EVENT_STOP;
        });
        const keyReleaseId = keyController.connect('key-release', () => {
            const [hasKey, key] = keyController.get_key();
            if (
                this._escapeCancelPending &&
                hasKey &&
                key === Clutter.KEY_Escape &&
                !isExtestEvent(Clutter.get_current_event())
            ) {
                this._escapeCancelPending = false;
                this._scheduleEscapeCancel();
            }
            return Clutter.EVENT_STOP;
        });
        actor.add_action_full('osk-joy-key-swallow', Clutter.EventPhase.CAPTURE, keyController);

        let grab = null;
        try {
            grab = Main.pushModal(actor, { actionMode: Shell.ActionMode.NONE });
        } catch (err) {
            console.error(`[osk-joy] Failed to acquire modal grab: ${err?.message ?? err}`);
        }

        if (!grab) {
            keyController.disconnect(keyPressId);
            keyController.disconnect(keyReleaseId);
            actor.remove_action(keyController);
            this._applyModalGrabTarget(actor, false);
            this._clearPrevWindow();
            this._hadPrevWindow = false;
            this._escapeCancelPending = false;
            return false;
        }

        this._grab = grab;
        this._grabActor = actor;
        this._keyController = keyController;
        this._keyPressId = keyPressId;
        this._keyReleaseId = keyReleaseId;
        this._actorDestroyId = actor.connect('destroy', () => {
            this._onGrabActorDestroyed();
        });

        global.display.unset_input_focus(global.get_current_time());
        return true;
    }

    /**
     * Releases any held modal grab, restores focus to the previously focused
     * window, and optionally delegates paced keystroke replay of composed text.
     *
     * @param {{ text?: string, trailingReturn?: boolean }|null} [payload=null] Optional replay payload.
     */
    releaseAndReplay(payload = null) {
        this._clearCancelIdle();
        this._escapeCancelPending = false;

        const prevWindow = this._prevWindow;
        const hadPrevWindow = this._hadPrevWindow;
        this._clearPrevWindow();
        this._hadPrevWindow = false;

        if (this._grab) {
            const grab = this._grab;
            const actor = this._grabActor;
            const keyController = this._keyController;
            const actorDestroyId = this._actorDestroyId;
            const keyPressId = this._keyPressId;
            const keyReleaseId = this._keyReleaseId;

            this._grab = null;
            this._grabActor = null;
            this._actorDestroyId = 0;
            this._keyController = null;
            this._keyPressId = 0;
            this._keyReleaseId = 0;

            if (actor && actorDestroyId)
                actor.disconnect(actorDestroyId);

            Main.popModal(grab);

            if (keyController) {
                if (keyPressId)
                    keyController.disconnect(keyPressId);
                if (keyReleaseId)
                    keyController.disconnect(keyReleaseId);
                if (actor)
                    actor.remove_action(keyController);
            }

            this._applyModalGrabTarget(actor, false);
        }

        if (prevWindow && this._canRestoreFocus())
            prevWindow.focus(global.get_current_time());

        if (!payload || this._destroyed || (hadPrevWindow && !prevWindow))
            return;

        this._replayer?.scheduleAfterFocus(global.display, prevWindow, payload);
    }

    /**
     * Cancels any pending focus wait, settle delay, or active keystroke replay.
     */
    cancelReplay() {
        this._replayer?.cancel();
    }

    /**
     * Synchronously cancels pending callbacks/replay, releases any held grab,
     * and clears references.
     */
    destroy() {
        if (this._destroyed)
            return;

        this._destroyed = true;
        this._clearCancelIdle();
        this._escapeCancelPending = false;
        this.cancelReplay();
        this.releaseAndReplay(null);
        this._replayer = null;
        this._setModalGrabTarget = null;
        this._isRestricted = () => false;
        this._onCancel = null;
        this._getActor = () => null;
    }

    _applyModalGrabTarget(actor, enabled) {
        if (this._setModalGrabTarget) {
            this._setModalGrabTarget(enabled);
        } else if (actor) {
            actor.reactive = Boolean(enabled);
            actor.can_focus = Boolean(enabled);
        }
    }

    _scheduleEscapeCancel() {
        if (this._destroyed || !this._grab || this._cancelIdleId)
            return;

        this._cancelIdleId = GLib.idle_add(GLib.PRIORITY_DEFAULT, () => {
            this._cancelIdleId = 0;
            if (!this._destroyed && this._grab)
                this._onCancel?.();
            return GLib.SOURCE_REMOVE;
        });
    }

    _clearCancelIdle() {
        if (!this._cancelIdleId)
            return;

        GLib.source_remove(this._cancelIdleId);
        this._cancelIdleId = 0;
    }

    _onGrabActorDestroyed() {
        this._clearCancelIdle();
        this._escapeCancelPending = false;
        this._grab = null;
        this._grabActor = null;
        this._actorDestroyId = 0;
        this._keyController = null;
        this._keyPressId = 0;
        this._keyReleaseId = 0;

        const prevWindow = this._prevWindow;
        this._clearPrevWindow();
        this._hadPrevWindow = false;
        if (prevWindow && this._canRestoreFocus())
            prevWindow.focus(global.get_current_time());

        if (!this._destroyed)
            this._onCancel?.();
    }

    _clearPrevWindow() {
        if (this._prevWindow && this._prevWindowUnmanagedId)
            this._prevWindow.disconnect(this._prevWindowUnmanagedId);

        this._prevWindow = null;
        this._prevWindowUnmanagedId = 0;
    }

    _canRestoreFocus() {
        return Main.modalCount === 0 && !this._isRestricted();
    }
}
