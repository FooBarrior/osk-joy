# Steam, Proton Games, Grab & Replay, and Coexistence

This document records the verified Linux/Wayland/Steam/Proton input research behind **Grab & Replay**, the split design of `FocusGrabController` and `KeystrokeReplayer`, and how `SteamMonitor` and standalone `ds-desktop-keys` coexist cleanly.

---

## 1. Verified Steam & Proton/Palworld Input Research

When typing inside a Steam/Proton game (e.g., Palworld running under Proton-GE with `PROTON_ENABLE_WAYLAND=1`) with an on-screen keyboard controlled by the same gamepad, two simultaneous input leaks occur if the OSK stays purely non-focus-stealing:

### 1.1 How Steam & Proton Read Controllers on Wayland

1. **Steam `libextest.so` (`extest fake device`):**
   - Steam runs with `LD_PRELOAD=libextest.so` on Wayland to translate XTest keyboard/mouse synthesis into a virtual `uinput` input device (`vendor 0x1234`, `product 0x5678`, name `'extest fake device'`, commonly appearing as `/dev/input/js2` and `/dev/input/event*`).
   - Steam's **Desktop Configuration (`AppID 413080`)** and **Guide Button Chord Configuration (`AppID 443510`)** listen to the controller via raw HID/evdev and synthesize keyboard/mouse events (such as `Escape` or `Enter`) through `'extest fake device'` even outside Big Picture.
2. **Proton-GE `winebus.so` Direct `/dev/hidraw*` Access:**
   - Proton-GE's `winebus.so` opens controllers directly via `/dev/hidraw*` for native DualSense/HID/XInput support while leaving `/dev/input/event*` ungrabbed.
   - As long as the game's XDG toplevel remains focused/activated (`WM_ACTIVATEAPP(TRUE)`), `winebus.so` continues delivering every stick flick and face button press to the game simultaneously while the user tries to type on the OSK.

### 1.2 Why Kernel Input Grabbing (`EVIOCGRAB` / `hidraw`) Cannot Solve This

- **No `hidraw` grab ioctl exists in Linux:** `/usr/include/linux/hidraw.h` defines no exclusive grab equivalent to `EVIOCGRAB`. `HIDIOCREVOKE` only revokes the *caller's own* file descriptor — it cannot mute another process's already-open `/dev/hidraw*` fd.
- **`EVIOCGRAB` on `/dev/input/event*` fails twice:** First, it does not block `winebus.so` reading `/dev/hidraw*`. Second, grabbing `event*` suppresses kernel `joydev` (`/dev/input/js*`) and `libmanette` delivery to GNOME Shell itself, blinding the OSK.
- **No `ioctl` in pure GJS:** Pure GJS extensions have no direct `ioctl(2)` syscall binding anyway.

### 1.3 Why Live Typing While Focus Is Stolen Is Impossible on Wayland/Mutter 51

- `Clutter.VirtualInputDevice.notify_keyval()` injects synthetic keyboard events into `Clutter.Stage`, and Mutter delivers keyboard events **exclusively** to the current Wayland `wl_keyboard` focus surface (`MetaWindow`).
- Deactivating the game's XDG toplevel (`global.display.unset_input_focus()`) successfully causes Proton/Wine to receive `WM_ACTIVATEAPP(FALSE)` and pause raw `/dev/hidraw*` gamepad processing — **but** while the game is unfocused, live virtual keystrokes cannot be delivered to it.
- Rapid per-character focus cycling (unfocus → focus game → emit 1 key → unfocus) triggers repeated `xdg_toplevel.configure(activated)` / `WM_ACTIVATEAPP` transitions on every character, causing dropped keystrokes, fullscreen flicker, and pause-menu loops.

**Conclusion:** The only reliable, pure-Wayland solution for Steam/Proton games is **Grab & Replay**: take a GNOME Shell modal focus grab while the OSK is open, swallow Steam `extest` synthesized keys in capture phase, edit text locally in `GrabCompositionSession` (`CompositionBuffer`), then pop the modal grab, restore focus to the target window, wait for focus/settle, and replay the composed string via `KeystrokeReplayer` → `ClutterKeyboardEmitter`.

---

## 2. Three-Mode Input Delivery (`input-delivery-mode`)

Configured via GSettings key `input-delivery-mode` (`src/core/compositionBuffer.js` `INPUT_DELIVERY_MODES`):

| Value | Preferences Label | Behavior |
| --- | --- | --- |
| `'live'` | **Input Live** | Non-focus-stealing immediate keystroke emission via `LiveDeliverySession` → `ClutterKeyboardEmitter`. |
| `'grab-and-replay'` | **Input Grab and Replay** | Acquires modal grab on open, edits locally in `GrabCompositionSession`, and replays on close. |
| `'auto-steam'` *(default)* | **Live + Grab and Replay for Steam** | Uses `'live'` normally and automatically switches to `'grab-and-replay'` whenever `SteamMonitor` reports Steam is running. |

**Forced Live Safety Fallback:** `InputCoordinator._resolveDeliveryMode()` unconditionally resolves to `'live'` whenever `restricted === true` (`unlock-dialog` / `gdm`) or `_hasConnectedDevices === false`.

---

## 3. Split Architecture: `FocusGrabController` & `KeystrokeReplayer`

Grab & Replay is cleanly separated into two single-responsibility modules wired together in `extension.js`:

- **`FocusGrabController` (`src/ui/focusGrabController.js`):** Owns the GNOME Shell 51 modal stack (`Main.pushModal` / `Main.popModal`), overlay grab-target reactivity (`WheelOverlay.setModalGrabTarget`), local restricted-session guard (`isRestricted`), capture-phase `Clutter.KeyController` key swallower, deferred physical `Escape` cancel, and previous-window tracking/restoration.
- **`KeystrokeReplayer` (`src/output/keystrokeReplayer.js`):** Pure-`GLib` replay scheduler owning `notify::focus-window` waiting, settle delay, paced keystroke emission via `ClutterKeyboardEmitter`, target-window `'unmanaged'` tracking, live `canDeliver(targetWindow)` validation, and completion notification (`onFinished`).

### 3.1 Modal Grab & Replay Sequence

```mermaid
sequenceDiagram
    participant IC as InputCoordinator
    participant FG as FocusGrabController
    participant SH as GNOME Shell 51 / Mutter
    participant KR as KeystrokeReplayer
    participant KE as ClutterKeyboardEmitter

    IC->>FG: acquire()
    FG->>KR: getTargetWindow() [preserve XWayland pendingTarget]
    FG->>KR: cancel()
    FG->>SH: Capture (focus_window ?? pendingTarget) + connect 'unmanaged'
    FG->>SH: overlay.setModalGrabTarget(true)
    FG->>SH: Add Clutter.KeyController (CAPTURE: 'osk-joy-key-swallow')
    FG->>SH: Main.pushModal(actor, { actionMode: Shell.ActionMode.NONE })
    FG->>SH: global.display.unset_input_focus(time)
    Note over IC,SH: Game loses XDG activation -> pauses /dev/hidraw* input
    Note over IC,FG: User edits locally in GrabCompositionSession (zero virtual keys emitted)
    IC->>FG: releaseAndReplay({ text, trailingReturn })
    FG->>SH: Main.popModal(grab) [BEFORE overlay.hide()]
    FG->>SH: Remove KeyController; overlay.setModalGrabTarget(false)
    FG->>SH: prevWindow.focus(time)
    FG->>KR: scheduleAfterFocus(display, prevWindow, payload)
    Note over IC,KR: DesktopKeysController stays paused while isReplaying() is true
    KR->>SH: Wait notify::focus-window (max 150ms) + settleDelayMs (45ms)
    loop Every 4ms (charIntervalMs) while canDeliver(targetWindow)
        KR->>KE: emitChar(ch) / emitNamedKey('Return')
    end
    KR->>IC: onFinished() -> syncDesktopKeysPause()
```

### 3.2 `FocusGrabController` Responsibilities (`src/ui/focusGrabController.js`)

- **Encapsulated grab target (`WheelOverlay.setModalGrabTarget(enabled)`):** `FocusGrabController` invokes its injected `setModalGrabTarget` callback (`this._overlay?.setModalGrabTarget(enabled)`) instead of mutating `actor.reactive` / `actor.can_focus` externally (with a direct actor fallback if omitted).
- **Local `isRestricted` guard:** `acquire()` rejects grabs immediately when `this._isRestricted()` is `true`, and `_canRestoreFocus()` checks `Main.modalCount === 0 && !this._isRestricted()` before calling `prevWindow.focus(...)`.
- **Pre-acquire & rollback guards:** `acquire()` also returns `false` if `_destroyed`, already grabbed, `Main.modalCount > 0`, or `global.display.is_grabbed()`. On `Main.pushModal()` failure, cleanly rolls back `KeyController`, `setModalGrabTarget(false)`, and `_prevWindow`.
- **XWayland `pendingTarget` preservation on rapid reopen:** On XWayland, closing and quickly reopening the overlay can occur before Mutter finishes restoring `global.display.focus_window`. `acquire()` therefore captures `const pendingTarget = this._replayer ? this._replayer.getTargetWindow() : null;` **before** calling `this.cancelReplay()`, then tracks `const prevWindow = global.display.focus_window ?? pendingTarget;`.
- **Capture key swallower & deferred physical `Escape` cancel on `'key-release'`:**
  - Attaches a `Clutter.KeyController` named `'osk-joy-key-swallow'` in `Clutter.EventPhase.CAPTURE`, returning `Clutter.EVENT_STOP` on both `'key-press'` and `'key-release'` so Steam's `extest fake device` cannot leak synthesized shortcuts.
  - `isExtestEvent(Clutter.get_current_event())` inspects `event.get_source_device()` and returns `true` for `vendor_id === 0x1234 && product_id === 0x5678` or `get_device_name() === 'extest fake device'`.
  - When a **physical keyboard** (`!isExtestEvent(...)`) presses `Clutter.KEY_Escape`, `'key-press'` records `this._escapeCancelPending = true` and swallows the press. When `'key-release'` arrives for physical `Clutter.KEY_Escape` while `_escapeCancelPending` is set, it clears the flag, swallows the release, and schedules `_onCancel()` via **`GLib.idle_add(GLib.PRIORITY_DEFAULT, ...)`** (`_scheduleEscapeCancel()`). Deferring cancellation until `'key-release'` (and out of the Clutter capture handler via `GLib.idle_add`) guarantees the Escape release event never leaks to the underlying game/window after `Main.popModal()`.
  - `_clearCancelIdle()` removes any pending idle source on `releaseAndReplay()`, `_onGrabActorDestroyed()`, or `destroy()`.
- **`popModal` before `hide` & external actor destroy guard:** `InputCoordinator._closeOverlay()` always calls `focusGrab.releaseAndReplay()` **before** `overlay.hide()` so `Main.popModal(grab)` runs while the actor is mapped. `_actorDestroyId` invokes `_onGrabActorDestroyed()` to restore focus and notify `onCancel()` if `actor` is destroyed externally.

### 3.3 `KeystrokeReplayer` Responsibilities (`src/output/keystrokeReplayer.js`)

- **`unmanaged` target tracking (`getTargetWindow()`):** Connects `'unmanaged'` on `prevWindow` during focus-wait, settle, and replay. If the original target window closes while composing (`hadPrevWindow && !prevWindow` in `FocusGrabController`) or mid-replay (`unmanaged` signal in `KeystrokeReplayer`), replay aborts cleanly instead of typing into an unintended background window.
- **Timing constants (configurable in constructor, injectable `timer` for tests):**
  - `focusWaitTimeoutMs = 150`: waits for `display` `'notify::focus-window'` to reach `prevWindow` before starting the settle delay.
  - `settleDelayMs = 45`: gives XDG/Wine/Proton time to process `wl_keyboard.enter` before the first character arrives.
  - `charIntervalMs = 4`: paces Unicode code points (`Array.from(text)` emitted via `emitter.emitChar(char)`, where `ClutterKeyboardEmitter` translates `'\t'` to `Clutter.KEY_Tab` via `SPECIAL_CHAR_KEYVALS`), appends `emitter.emitNamedKey('Return')` when `trailingReturn` is `true`, and clears held modifiers/keys first.
- **Per-step delivery guard (`canDeliver(targetWindow)`):** Wired in `extension.js` to check:
  `!_isRestrictedSession() && Main.modalCount === 0 && !global.display.is_grabbed() && (!targetWindow || global.display.focus_window === targetWindow)`.
  Re-evaluated after settle and before every single replayed step; calls `cancel()` immediately if focus moves or a modal/restricted transition begins.
- **Global Keys pause while replaying (`isReplaying()` + `onFinished`):** `InputCoordinator.syncDesktopKeysPause()` includes `Boolean(this._focusGrab?.isReplaying?.())`, keeping `DesktopKeysController` paused throughout focus-wait, settle, and paced replay so gamepad presses cannot collide with replayed text. When replay finishes or cancels, `KeystrokeReplayer` invokes `onFinished()` (`this._coordinator.syncDesktopKeysPause()` in `extension.js`) to resume Global Keys cleanly.

### 3.4 Soft-Lock Prevention Invariants

A modal grab with `Shell.ActionMode.NONE` must never trap the user:

1. **Zero gamepads connected:** `_resolveDeliveryMode()` refuses `'grab'` when `!_hasConnectedDevices` (e.g., user opens the OSK from the top-bar icon without a gamepad plugged in).
2. **Last gamepad unplugs mid-grab:** `InputCoordinator.setConnectedDevices()` and `handleDeviceDisconnected()` detect `!_hasConnectedDevices && _activeSession.mode === 'grab'` and immediately call `_closeOverlay('cancel')`.
3. **Physical keyboard Escape:** Always cancels the grabbed overlay cleanly on Escape release via `isExtestEvent` filtering and `GLib.idle_add`.
4. **Lock screen / session transition:** `setRestricted(true)` and `resetSessionState()` immediately cancel any replay and close any active grabbed session, backed by `FocusGrabController`'s local `_isRestricted()` guard.

---

## 4. `SteamMonitor` (`src/input/steamMonitor.js`) & `ds-desktop-keys` Coexistence

### 4.1 Event-Driven + Active-Only Liveness Monitoring (`SteamMonitor`)

`SteamMonitor` powers both Global Keys auto-pause (`disable-desktop-keys-on-steam`) and `auto-steam` delivery mode without global GLib log handlers or non-child `waitid`/`waitpid` warnings:

1. Watches `~/.steam` via `Gio.File.monitor_directory(Gio.FileMonitorFlags.NONE, null)`, triggering `_recheck()` whenever `file?.get_basename() === 'steam.pid'` or `otherFile?.get_basename() === 'steam.pid'`.
2. Reads `~/.steam/steam.pid`, validates a positive integer PID, verifies `/proc/<pid>/comm === 'steam'`, and parses `/proc/<pid>/stat` (after the final `')'`) to reject zombie (`'Z'`) or dead (`'X'`) processes.
3. **Active-only coarse `GLib.timeout_add_seconds` liveness check (zero `GLib.child_watch_add`, zero `GLib.log_set_handler`):**
   - When Steam is **not** running, zero timers are scheduled — `SteamMonitor` is purely idle on `Gio.FileMonitor`.
   - Only while a valid Steam PID is active, `_startPollTimer(pid)` attaches a coarse `GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, pollIntervalSec, ...)` timer (`DEFAULT_POLL_INTERVAL_SEC = 2`; tests may inject `pollIntervalMs` or a virtual `timer`). If `/proc/<pid>` disappears or exits even without deleting `steam.pid`, the timer stops immediately and transitions `running` to `false`.
4. In `destroy()` (and whenever entering a restricted session mode in `extension.js`), disconnects and cancels the `Gio.FileMonitor` and removes any active poll timer via `_clearWatch()`.

### 4.2 Coexistence with Standalone `ds-desktop-keys`

Standalone `/home/nik/.local/bin/ds-desktop-keys` subscribes on the session D-Bus to:
- `org.gnome.Shell.Extensions` signal `ExtensionStateChanged` (watching `osk-joy@example.org`), and
- `org.freedesktop.DBus` signal `NameOwnerChanged` (tracking GNOME Shell restarts).

Whenever `osk-joy@example.org` is in state `ACTIVE` or `ACTIVATING`, `ds-desktop-keys` pauses its own `uinput` desktop actions so controller inputs are never emitted twice. Disabling `osk-joy@example.org` resumes `ds-desktop-keys` automatically.
