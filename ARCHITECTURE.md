# Controller Ring OSK (`osk-joy@example.org`) — Global Architecture

## 1. System Overview

**Controller Ring OSK** (`osk-joy@example.org`) is a GNOME Shell 51 (Mutter 51 / Wayland / GJS 1.90 ESM) extension providing:

1. **Dual-Stick Two-Wheel On-Screen Keyboard (OSK):** Hold one of 6 sections on the left wheel (Layer 1) and flick-and-release one of 6 symbols on the right wheel (Layer 2), paired with momentary trigger/bumper modifiers (`L2`/`R2`/`L1`/`R1`), auto-repeating D-pad arrows, and contextual idle/layered face buttons.
2. **Dual Input Delivery (`Input Live` & `Input Grab and Replay`):** Types directly into the focused Wayland window without stealing focus (`live`), or acquires a Shell modal focus grab (`grab-and-replay` / `auto-steam`) to pause Proton/Steam games reading `/dev/hidraw*`, buffer edits locally, and replay composed text when the overlay closes.
3. **Global Keys Mode (Overlay Hidden):** Maps customizable face/back buttons (`a`, `b`, `x`, `y`, `l1`, `r1`, `l2`, `r2`), D-pad arrows, and right-stick vertical scroll to desktop shortcuts while the OSK is hidden, with automatic pause when Steam is running or a Grab & Replay sequence is replaying.
4. **Lock Screen & Login Screen Support:** Runs in `user` and `unlock-dialog` session modes (and optionally `gdm` via `scripts/install-gdm.sh`) with strict restricted-mode security and privacy guards.

| Property | Value |
| --- | --- |
| Extension UUID | `osk-joy@example.org` |
| License | GNU General Public License v3.0 or later (`GPL-3.0-or-later`, packed via `LICENSE`) |
| Target Runtime | GNOME Shell `51` / Mutter `51` / Wayland / GJS `1.90` (ESM) |
| Session Modes | `["user", "unlock-dialog"]` (`"gdm"` added on system install via `scripts/install-gdm.sh`) |
| GSettings Schema | `org.gnome.shell.extensions.osk-joy` (`/org/gnome/shell/extensions/osk-joy/`, 10 keys) |
| Active Gamepad Backend | Pure-GJS in-process `JoydevBackend` (`/dev/input/js*` + `/sys/class/input`) |

---

## 2. Layered System Architecture

```mermaid
flowchart TD
    subgraph Entrypoints["Entrypoints, Packaging & Configuration"]
        EXT["extension.js (OskJoyExtension)"]
        PREFS["prefs.js (OskJoyPreferences - GTK4 / Adw)"]
        SCHEMA["schemas/org.gnome.shell.extensions.osk-joy.gschema.xml (10 keys)"]
        GDM["scripts/install-gdm.sh (GDM System Installer)"]
    end

    subgraph InputLayer["src/input/ (GLib / Gio / Linux Input)"]
        GB["GamepadBackend (Abstract Interface)"]
        JS["joydevSysfs.js (Sysfs, Modalias, Maps & Frame Decoder)"]
        JB["JoydevBackend (Active: /dev/input/js* + Hotplug)"]
        SM["SteamMonitor (~/.steam/steam.pid + Active-Only /proc Poll)"]
    end

    subgraph OptionalBackends["backends/ (Outside src/ - Excluded from make pack)"]
        MB["manetteBackend.js (Preserved Fallback: gi://Manette 0.2)"]
    end

    subgraph CoreLayer["src/core/ (100% Pure JS - Zero gi:// Imports)"]
        EE["EventEmitter"]
        GEO["geometry.js (Unit Circle & 6-Sector Arcs)"]
        KM["Keymap (Stateless Modifier Lookups, 6x6 Wheels, Face Bindings)"]
        BS["buttonStyles.js (PlayStation / Xbox Presets)"]
        ACC["accelerators.js (GTK Accel Parser & Formatter)"]
        ACT["ActivationController (Hysteresis, Mod Dedup & D-Pad Repeat)"]
        DK["desktopKeys.js (GlobalHotkeyTracker & DesktopKeysController)"]
        TB["TypedOutputBuffer (Live Preview Buffer)"]
        CB["compositionBuffer.js (CompositionBuffer & formatCompositionWindow)"]
        DS["deliverySessions.js (LiveDeliverySession & GrabCompositionSession)"]
        IC["InputCoordinator (Routing, Session Orchestration & Pause Arbitration)"]
    end

    subgraph OutputLayer["src/output/ (Clutter Virtual Devices & Replay)"]
        KE["ClutterKeyboardEmitter (KeyboardEmitter)"]
        PE["ClutterPointerEmitter (PointerEmitter)"]
        KR["KeystrokeReplayer (Focus-Wait, Settle & Paced Replay)"]
    end

    subgraph UILayer["src/ui/ (GNOME Shell / St / Cairo / Mutter)"]
        WR["wheelRenderer.js (Pure Cairo Wheel & Stick Reticle Renderer)"]
        WO["WheelOverlay (Two-Wheel HUD, Status Header & Preview)"]
        IND["OskJoyIndicator (PanelMenu.Button)"]
        FG["FocusGrabController (Modal Grab & Capture Key Swallower)"]
    end

    EXT --> JB
    EXT --> SM
    EXT --> IC
    EXT --> KM
    EXT --> KE
    EXT --> PE
    EXT --> KR
    EXT --> WO
    EXT --> IND
    EXT --> FG
    EXT <--> SCHEMA
    PREFS <--> SCHEMA
    PREFS --> ACC
    PREFS --> BS
    PREFS --> CB
    GDM --> SCHEMA

    JB -.extends.-> GB
    JB --> JS
    MB -.extends.-> GB
    GB -.extends.-> EE
    SM -.extends.-> EE

    IC --> ACT
    IC --> DK
    IC --> KM
    IC --> TB
    IC --> DS
    IC -.controls.-> WO
    IC -.controls.-> FG
    IC -.emits via.-> KE
    IC -.scrolls via.-> PE

    DS --> KM
    DS --> TB
    DS --> CB
    DS -.emits via.-> KE
    DS -.flashes.-> WO

    FG --> KR
    FG -.grab target.-> WO
    KR -.replays via.-> KE

    ACT --> GEO
    KM --> BS
    ACC --> BS
    DK --> ACC
    DK --> ACT
    WO --> WR
    WO --> KM
    WO --> BS
    WO --> ACT
    WO --> CB
    WR --> GEO
    WR --> KM
```

---

## 3. Repository Module Map

| Path | Layer | Role |
| --- | --- | --- |
| `extension.js` | Entrypoint | `OskJoyExtension` lifecycle, 10-key GSettings sync, `Main.sessionMode` guards, `SteamMonitor` policy, `KeystrokeReplayer` wiring, synchronous LIFO teardown |
| `prefs.js` | Entrypoint | `OskJoyPreferences` GTK4/Adwaita preferences window, CSS-only scoped `.osk-lg-window` dark styling (zero global `Adw.StyleManager` mutation), `destroy_with_parent: true` Global Keys & Hotkey Capture modals |
| `metadata.json` | Metadata | Extension UUID, Shell 51 version, `session-modes`, `settings-schema` |
| `stylesheet.css` | Styling | GNOME Shell St styles for overlay, wheels, controls deck, typed bar, and top-bar indicator |
| `LICENSE` | Legal | GNU GPL v3.0 or later (`GPL-3.0-or-later`), packed into the extension zip via `--extra-source=LICENSE` |
| `assets/screenshot.jpg` | Asset | README screenshot of the two-wheel overlay (excluded from packed extension bundle) |
| `schemas/org.gnome.shell.extensions.osk-joy.gschema.xml` | Schema | 10 GSettings keys (Input Delivery, Global Keys, Overlay Display including `show-status-messages`, Appearance) |
| `scripts/install-gdm.sh` | Installer | System-wide `/usr/share/gnome-shell/extensions/` & `/etc/dconf/db/gdm.d/99-osk-joy` + `# created-by: osk-joy` profile installer/uninstaller |
| `backends/manetteBackend.js` | Optional Backend | Preserved in-process `gi://Manette?version=0.2` fallback moved outside `src/` so `make pack` never ships dead code |
| `src/input/gamepadBackend.js` | Input | Abstract `GamepadBackend` base class + `MANETTE_BUTTON_NAMES` evdev button table |
| `src/input/joydevSysfs.js` | Input | Sysfs/modalias capability parser (`BigInt` 32/64-bit), gamepad qualifier, kernel-identical `axmap`/`btnmap` builder, `struct js_event` frame decoder |
| `src/input/joydevBackend.js` | Input | Active pure-GJS `/dev/input/js*` non-blocking reader, per-axis `triggerRest` init baseline, stale-entry identity checks, non-burning `ATTRIBUTE_CHANGED` hotplug probes |
| `src/input/steamMonitor.js` | Input | `~/.steam/steam.pid` `Gio.FileMonitor` + `/proc/<pid>/{comm,stat}` + active-only coarse `GLib.timeout_add_seconds` liveness check (no `child_watch_add` or `log_set_handler`) |
| `src/core/eventEmitter.js` | Core | Lightweight pure-JS `EventEmitter` with snapshot iteration and unsubscribe callbacks |
| `src/core/geometry.js` | Core | `clampStick`, `angleToSector`, `sectorArcAnglesRad` (`NUM_SECTORS = 6`, `START_OFFSET_DEG = -90`) |
| `src/core/keymap.js` | Core | `Keymap` with stateless explicit `modifiers` parameter on lookups, 6×6 `WHEEL_SECTIONS`, `NUMBER_SHIFT_PAIRS`, idle & layered `FACE_BUTTON_*_BINDINGS` |
| `src/core/buttonStyles.js` | Core | Single source of truth for PlayStation & Xbox glyphs, button names, modifier pills, and hints |
| `src/core/accelerators.js` | Core | `CANONICAL_MODIFIERS`, GTK accelerator parsing/formatting, `DEFAULT_GLOBAL_ACCELS`, `buildDesktopButtonMap` |
| `src/core/activation.js` | Core | `ActivationController` dual-stick hysteresis, flick-and-release anti-wobble, deduplicated momentary modifiers, D-pad repeat |
| `src/core/desktopKeys.js` | Core | `GlobalHotkeyTracker` (`Guide+A`) and `DesktopKeysController` (per-button `_pressedButtons` + refcounted chords + right-stick scroll) |
| `src/core/typedBuffer.js` | Core | `TypedOutputBuffer` bounded rolling Unicode preview for Live mode (`maxLength = 200`) |
| `src/core/compositionBuffer.js` | Core | `CompositionBuffer` editable Unicode cursor buffer (`maxLength = 2000`), `formatCompositionWindow`, and `INPUT_DELIVERY_MODES` metadata |
| `src/core/deliverySessions.js` | Core | `LiveDeliverySession` and `GrabCompositionSession` strategy classes isolating Live vs. Grab & Replay OSK input handling |
| `src/core/inputCoordinator.js` | Core | `InputCoordinator` routing, delivery strategy orchestration, replay-aware Global Keys pause arbitration |
| `src/output/keyboardEmitter.js` | Output | Abstract `KeyboardEmitter`/`PointerEmitter`, `resolveClutterKeyval`, `ClutterKeyboardEmitter`, `ClutterPointerEmitter` |
| `src/output/keystrokeReplayer.js` | Output | `KeystrokeReplayer` focus-wait, settle delay, paced replay, target-window `unmanaged` tracking, and `onFinished` callback |
| `src/ui/wheelRenderer.js` | UI | Pure Cairo radial wheel geometry, wedge states, dual-glyph split layout, and stick reticle renderer (`paintWheel`) |
| `src/ui/wheelOverlay.js` | UI | `WheelOverlay` two-wheel HUD, optional `_headerBox` status messages, `setModalGrabTarget(enabled)`, Mutter unredirect guard, C-side destroy hardening |
| `src/ui/indicator.js` | UI | `OskJoyIndicator` (`PanelMenu.Button`) left-click toggle, right-click quick menu, restricted-mode hiding |
| `src/ui/focusGrabController.js` | UI | `FocusGrabController` modal grab (`Main.pushModal`), local `isRestricted` guard, capture key swallower (`isExtestEvent`), deferred Escape cancel via `GLib.idle_add`, XWayland `pendingTarget` preservation |
| `tests/test_core.mjs` | Tests | Headless GJS unit & integration suite covering pure core, backends, `SteamMonitor`, GSchema, and real `Clutter-51` emitters |

---

## 4. Strict Architectural Boundaries & Invariants

### 4.1 Import Isolation Boundaries

| Directory / File | Allowed GI / Shell Imports | Forbidden Imports |
| --- | --- | --- |
| `src/core/*.js` | **None** (100% pure ECMAScript) | All `gi://*`, all `resource://*`, `cairo` |
| `src/input/*.js` | `gi://GLib`, `gi://GLibUnix`, `gi://Gio` | `gi://Clutter`, `gi://St`, `gi://Gtk`, `gi://Gdk`, `gi://Manette`, `resource:///org/gnome/shell/*` |
| `backends/manetteBackend.js` | Dynamic `gi://Manette?version=0.2` (excluded from packed bundle) | `gi://Clutter`, `gi://St`, `gi://Gtk`, `gi://Gdk`, `resource:///org/gnome/shell/*` |
| `src/output/keyboardEmitter.js` | `gi://Clutter`, `gi://GLib` | `gi://Gtk`, `gi://Gdk`, `gi://Adw`, `gi://St` |
| `src/output/keystrokeReplayer.js` | `gi://GLib` | `gi://Gtk`, `gi://Gdk`, `gi://Adw`, `gi://St`, `resource:///org/gnome/shell/*` |
| `src/ui/wheelRenderer.js` | `cairo` (+ pure `src/core/*`) | `gi://Gtk`, `gi://Gdk`, `gi://Adw`, `resource:///org/gnome/shell/*` |
| `src/ui/{wheelOverlay,focusGrabController,indicator}.js`, `extension.js` | `gi://Clutter`, `gi://GLib`, `gi://Gio`, `gi://GObject`, `gi://Pango`, `gi://Shell`, `gi://St`, `resource:///org/gnome/shell/*` | `gi://Gtk`, `gi://Gdk`, `gi://Adw` |
| `prefs.js` | `gi://Adw`, `gi://Gdk`, `gi://Gio`, `gi://GLib`, `gi://Gtk`, `resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js` | `gi://Clutter`, `gi://St`, `gi://Meta`, `gi://Shell`, `src/ui/*`, `src/input/*`, `src/output/*` |

This boundary guarantees that `src/core/` modules can be imported directly by `extension.js`, `prefs.js`, and headless `gjs -m tests/test_core.mjs` without toolkit collisions or compositor dependencies.

### 4.2 Single-Source-of-Truth Invariants

Enforced by `Single-source-of-truth invariants across core modules` in `tests/test_core.mjs`:

- **Controller button presets:** `BUTTON_STYLES` (`src/core/buttonStyles.js`) is the sole owner of PlayStation/Xbox glyphs, names, modifier pill labels, and overlay hints; `FACE_BUTTON_GLYPHS`, `Keymap`, `accelerators.js`, `WheelOverlay`, and `prefs.js` all derive from it.
- **Canonical modifier order:** `CANONICAL_MODIFIERS` (`src/core/accelerators.js`) defines the single order (`Control_L`, `Alt_L`, `Shift_L`, `Super_L`, `Hyper_L`, `Meta_L`), GTK `<Tag>` names, and human labels reused by `prefs.js` (`MODIFIER_FLAG_ENTRIES`).
- **D-pad mapping:** `DPAD_KEY_MAP` (`src/core/activation.js`) is shared directly by `DEFAULT_DESKTOP_DPAD` (`src/core/desktopKeys.js`) and inverted for `DPAD_KEY_TO_DIR` (`src/ui/wheelOverlay.js`).
- **Delivery modes & composition windowing:** `INPUT_DELIVERY_MODES`, `INPUT_DELIVERY_MODE_META`, and `formatCompositionWindow` (`src/core/compositionBuffer.js`) match the GSchema `input-delivery-mode` choices and drive `InputCoordinator`, `WheelOverlay`, and `prefs.js`.
- **Global Keys defaults:** `DEFAULT_GLOBAL_ACCELS` (`src/core/accelerators.js`) drives `DEFAULT_DESKTOP_BUTTONS`, `prefs.js` defaults, and matches the GSchema `global-button-bindings` default dictionary.

### 4.3 Synchronous LIFO Lifecycle Teardown (`OskJoyExtension.disable()`)

`disable()` in `extension.js` is strictly synchronous and tears down every subsystem in reverse ownership order:

1. Set `this._enabled = false` immediately (guards async `backend.start()` completion and re-entrant callbacks).
2. Disconnect `Main.sessionMode` (`updated`) and all 10 `Gio.Settings` `changed::*` signal handlers; null `this._settings`.
3. Invoke all `_unsubscribers` (`InputCoordinator` and `GamepadBackend` listeners).
4. `_stopSteamMonitor()` — disconnects and cancels `Gio.FileMonitor`, removes any active `GLib.timeout_add_seconds` liveness poll timer.
5. `_backend.stop()` — cancels retry timers and directory monitor, removes fd watches, closes `/dev/input/js*` streams.
6. `_indicator.destroy()` — removes panel button, disconnects click gesture and menu/settings signals.
7. `_coordinator.destroy()` — cancels any pending replay, closes any visible/grabbed overlay (`_closeOverlay('cancel')`, popping modal before hide), resets all core state machines.
8. `_focusGrab.destroy()` — clears any pending `GLib.idle_add` Escape cancel, cancels replay, and releases any remaining modal grab.
9. `_replayer.destroy()` — disconnects `notify::focus-window` and target-window `unmanaged`, cancels focus-wait/settle/replay timers.
10. `_overlay.destroy()` — clears flash timer, restores Mutter unredirect, disconnects layout/actor signals, removes and destroys the `St.BoxLayout` actor.
11. `_emitter.destroy()` & `_pointerEmitter.destroy()` — releases all held named keys and modifiers, drops virtual device references (without calling `.run_dispose()`).
12. Clear `this._keymap = null`.

---

## 5. Architecture & Research Document Index

| Document | Scope |
| --- | --- |
| [architecture/input-backends.md](architecture/input-backends.md) | `GamepadBackend` contract, `joydevSysfs.js` & active `JoydevBackend` (sysfs qualification, `modalias`/`BigInt` bitmasks, kernel `axmap`/`btnmap`, per-axis `triggerRest` init baseline, stale-entry checks, non-burning `ATTRIBUTE_CHANGED` probes), `backends/manetteBackend.js`, and verified upstream `libmanette 0.2.13` Bug A & Bug B research |
| [architecture/core-domain-and-input-routing.md](architecture/core-domain-and-input-routing.md) | Zero-`gi://` pure-JS domain modules: `EventEmitter`, `geometry`, stateless-modifier `Keymap`, `buttonStyles`, `accelerators`, `ActivationController` modifier dedup, `DesktopKeysController` `_pressedButtons`, `TypedOutputBuffer` vs `CompositionBuffer`/`formatCompositionWindow`, `LiveDeliverySession`/`GrabCompositionSession`, and `InputCoordinator` |
| [architecture/steam-games-and-grab-replay.md](architecture/steam-games-and-grab-replay.md) | Steam `libextest.so` / Proton `winebus.so` `/dev/hidraw*` research, 3-mode delivery, split `FocusGrabController` (modal grab, `setModalGrabTarget`, local `isRestricted`, deferred Escape cancel, XWayland `pendingTarget`) & `KeystrokeReplayer` (focus-wait/settle/paced replay, Global Keys pause while replaying), active-only `SteamMonitor`, and `ds-desktop-keys` coexistence |
| [architecture/ui-output-and-session-modes.md](architecture/ui-output-and-session-modes.md) | `ClutterKeyboardEmitter` / `ClutterPointerEmitter`, `wheelRenderer.js` & `WheelOverlay` (status messages header, `setModalGrabTarget`, Mutter unredirect & C-side destroy hardening), `OskJoyIndicator`, `prefs.js` CSS-only `.osk-lg-window` theming & `destroy_with_parent` modals, `unlock-dialog` security policy, and `scripts/install-gdm.sh` (`99-osk-joy` + profile marker) |
| [architecture/ego-compliance-and-testing.md](architecture/ego-compliance-and-testing.md) | GNOME Shell 51 & `gjs.guide` EGO review compliance checklist (GPL-3.0-or-later `LICENSE`, no dead code in `src/`, remaining EGO metadata upload items), `Makefile` build/pack/clean targets, and headless `tests/test_core.mjs` testing architecture |
