# EGO Compliance, Packaging & Testing Architecture

This document summarizes the GNOME Shell 51 / `gjs.guide` Extensions (EGO) review rules enforced across the codebase, the build/packaging pipeline in `Makefile`, and the headless GJS test suite in `tests/test_core.mjs`.

---

## 1. GNOME Shell 51 & `gjs.guide` EGO Review Compliance

### 1.1 Enforced Code & Runtime Invariants

| Requirement | How `osk-joy` Enforces It |
| --- | --- |
| **Strict `gi://` process separation** | `src/core/*` has zero `gi://` imports; `src/input/*` imports only `GLib`/`GLibUnix`/`Gio` (`backends/manetteBackend.js` lives outside `src/`); `src/output/keystrokeReplayer.js` imports only `GLib`; `src/ui/wheelRenderer.js` imports only `cairo` + `src/core/*`; `prefs.js` imports only `Adw`/`Gdk`/`Gio`/`GLib`/`Gtk` + pure `src/core/*`; Shell modules never import `Gtk`/`Gdk`/`Adw`. |
| **Zero dead code shipped in bundle** | `backends/manetteBackend.js` is stored outside `src/` so `make pack` (`--extra-source=src --extra-source=LICENSE`) ships only active runtime modules. |
| **Explicit GPL-compatible license** | Repository includes GNU GPL v3.0 or later (`LICENSE`, `GPL-3.0-or-later`), packed into the extension zip via `--extra-source=LICENSE`. |
| **GNOME Shell 51 APIs** | Uses `orientation: Clutter.Orientation.VERTICAL` (never `vertical: true`); uses `cr.setSourceRGBA(...)` in `src/ui/wheelRenderer.js` (never `Clutter.Color` / `Clutter.cairo_set_source_color`); always calls `cr.$dispose()` in `finally` of `paintWheel`; uses `Main.uiGroup.add_child` + `set_child_above_sibling` (never `addChrome` with `affectsInputRegion` / `trackFullscreen`); pairs `global.compositor.disable_unredirect()` / `enable_unredirect()`. |
| **Strictly synchronous `disable()` & lifecycle symmetry** | Every signal (`Main.sessionMode`, all 10 `GSettings` keys, `Main.layoutManager`, `St` actors, `Clutter.ClickGesture`, `Clutter.KeyController`, `MetaWindow` `'unmanaged'`, `display` `'notify::focus-window'`), `GLib` timeout/idle/fd-watch source, `Gio.FileMonitor`, modal grab (`Main.popModal`), and UI actor created in `enable()` is disconnected/removed/destroyed synchronously in `OskJoyExtension.disable()`. `SteamMonitor` uses zero `GLib.child_watch_add` and zero `GLib.log_set_handler`. Async `backend.start()` checks `this._enabled` and stops immediately if disabled mid-flight. |
| **No `.run_dispose()` on GObjects** | `ClutterKeyboardEmitter.destroy()` and `ClutterPointerEmitter.destroy()` release all held keys/modifiers and null out `_virtualDevice` without calling `.run_dispose()`. |
| **No clipboard access** | Zero usage of `St.Clipboard` anywhere in the codebase; Grab & Replay delivers composed text solely through `KeystrokeReplayer` → `ClutterKeyboardEmitter`. |
| **`unlock-dialog` security & documentation** | `OskJoyExtension.disable()` carries an explicit JSDoc justification comment for `"unlock-dialog"`. When restricted (`isGreeter \|\| isLocked \|\| !allowSettings`), Global Keys, `SteamMonitor`, Settings access, `TypedOutputBuffer` preview, Grab & Replay modal grabs (enforced by both `InputCoordinator` and `FocusGrabController`'s local `isRestricted` guard), and `Clutter.KeyController` key swallowing are all disabled/stopped. |
| **Preferences host isolation** | `acquireLookingGlassTheme()` in `prefs.js` applies CSS-only scoped `.osk-lg-window` styling via refcounted per-display `Gtk.CssProvider` with **zero global `Adw.StyleManager` mutation**, and modal child windows set `destroy_with_parent: true`. |
| **Clean, concise, human-reviewable code** | Small single-responsibility modules (`joydevSysfs.js`, `deliverySessions.js`, `keystrokeReplayer.js`, `wheelRenderer.js`), JSDoc docstrings on public classes/functions, shallow nesting, and zero warnings/criticals under `G_DEBUG=fatal-criticals`. |

### 1.2 Remaining Pre-Submission Checklist Before Public EGO Upload

`LICENSE` (`GPL-3.0-or-later`) is already added and packed, and `backends/manetteBackend.js` is already moved outside `src/`. The remaining pre-submission metadata step before uploading a release zip to `extensions.gnome.org`:

1. **Finalize `metadata.json` for EGO:**
   - Replace placeholder UUID `osk-joy@example.org` with a real author-owned domain UUID (updating `metadata.json`, `Makefile`, `scripts/install-gdm.sh`, and any companion `ds-desktop-keys` references — EGO rejects `@example.org` UUIDs).
   - Add a repository `"url"` field to `metadata.json`.
   - **Omit `"version"`** from `metadata.json` when publishing to EGO (EGO assigns integer versions automatically on upload).
2. **Verify clean pack contents:** Confirm `dist/<uuid>.shell-extension.zip` contains only runtime files (`extension.js`, `prefs.js`, `metadata.json`, `stylesheet.css`, `LICENSE`, `src/`, `schemas/`) and excludes `backends/`, `assets/`, `scripts/`, `tests/`, `architecture/`, and git metadata.

---

## 2. Packaging & Build (`Makefile`)

| Target | Command / Behavior |
| --- | --- |
| `make schemas` | Compiles `schemas/org.gnome.shell.extensions.osk-joy.gschema.xml` with `glib-compile-schemas --strict schemas`. |
| `make test` | Depends on `schemas`; executes `gjs -m tests/test_core.mjs`. |
| `make pack` | Depends on `schemas`; runs `gnome-extensions pack . --force --out-dir=dist --extra-source=src --extra-source=LICENSE --schema=schemas/org.gnome.shell.extensions.osk-joy.gschema.xml` producing `dist/osk-joy@example.org.shell-extension.zip`. |
| `make install` | Depends on `pack`; cleanly extracts bundle into `~/.local/share/gnome-shell/extensions/osk-joy@example.org` and runs `glib-compile-schemas --strict` on the installed `schemas/` directory. |
| `make install-gdm` / `make uninstall-gdm` | Delegates to `./scripts/install-gdm.sh install` / `uninstall` (requires `sudo`). |
| `make clean` | Removes `dist/` and `schemas/gschemas.compiled`. |

---

## 3. Testing Architecture (`tests/test_core.mjs`)

`tests/test_core.mjs` is a self-contained headless GJS ESM test suite runnable with zero GNOME Shell session or physical gamepad attached:

```sh
G_DEBUG=fatal-criticals gjs -m tests/test_core.mjs
```

### 3.1 Test Harnesses & Isolation Techniques

- **`createFakeTimer()`:** Deterministic virtual clock (`scheduleTimeout`, `cancelTimeout`, `advance(ms)`, `pendingCount()`) driving D-pad repeat (`400 ms` / `60 ms`), right-stick scroll (`100 ms`), `JoydevBackend` retry backoff (`[100, 300, 1000]` ms), `SteamMonitor` active-only liveness polling, and `KeystrokeReplayer` focus-wait/settle/char pacing without wall-clock flakiness.
- **Fake sysfs & hotplug harness (`createFakeJoydevTree`, `createFakeFileMonitor`, `encodeJsEvent`):** Creates temporary `/sys/class/input/js*/device/` and `/dev/input/js*` directory trees to test `joydevSysfs.js` & `joydevBackend.js`: 32/64-bit `BigInt` capability bitmasks, `modalias` parsing, DualSense/touchpad/`extest` rejection, `axmap`/`btnmap`, per-axis `triggerRest` init baselines, trigger hysteresis, DirectInput right-stick fallback, stale-entry guards, non-burning `ATTRIBUTE_CHANGED` probes, `PERMISSION_DENIED` retries, and `DELETED`.
- **Live OS Pipe `JoydevBackend` Integration Test:** Spawns a real `cat` `Gio.Subprocess`, opens its stdout pipe via `Gio.File.new_for_path('/proc/self/fd/...').read(null)` (exercising real `GLocalFileInputStream`, `GLibUnix.set_fd_nonblocking`, `GLibUnix.fd_add_full`, and `GLib.MainLoop`), and verifies split 8-byte frames, silent `JS_EVENT_INIT` sync, `WOULD_BLOCK` handling, and complete trailing-byte drain before `HUP`/EOF disconnect.
- **`SteamMonitor` Process Liveness Tests:** Uses temporary `steam.pid` + fake `/proc` trees (and real spawned processes) to verify `Gio.FileMonitor` changes, active-only coarse poll timer exit detection (zero `GLib.child_watch_add` / zero `GLib.log_set_handler`), invalid/zombie PID rejection, PID switches, and `steam.pid` deletion.
- **Real Compiled GSchema Validation:** Loads `schemas/gschemas.compiled` via `Gio.SettingsSchemaSource.new_from_directory()` and asserts all 10 schema keys (including `show-status-messages`), defaults, choice enums, and integer range bounds.
- **Real `Clutter-51` Integration Tests:** Prepends `/usr/lib/mutter-51` to `GIRepository` search/library paths, imports real `gi://Clutter`, and tests `NAMED_KEYVALS`, `resolveClutterKeyval`, `ClutterKeyboardEmitter` (including `exactUnshifted` Shift lifting and asserting zero `.run_dispose()` calls), and `ClutterPointerEmitter`.

### 3.2 Suite Coverage Domains

| Domain | Modules Covered | Key Behaviors Verified |
| --- | --- | --- |
| `Keymap` & `buttonStyles` | `src/core/keymap.js`, `src/core/buttonStyles.js` | All 36 symbols A–Z/0–9, stateless explicit `modifiers` lookups, `NUMBER_SHIFT_PAIRS`, `1↔\` `exactUnshifted`, non-shift modifier hiding, idle & 6×4 layered face bindings (including Layer 5 `` `/~ `` + `PrtSc`), PlayStation/Xbox glyph switching |
| `geometry` | `src/core/geometry.js` | Unit-circle `clampStick`, 6-sector clock boundaries, contiguous `π/3` Cairo arcs |
| `ActivationController` | `src/core/activation.js` | All 36 flick-and-release symbols, left-drop cancel, anti-wobble deadband, deduplicated momentary modifiers, face buttons, D-pad repeat & reset |
| `GamepadBackend` & `ManetteBackend` | `src/input/gamepadBackend.js`, `backends/manetteBackend.js` | Abstract interface, missing libmanette handling, mid-import `stop()` race, mock device/hat/dedup/cleanup, real `Manette-0.2` smoke test |
| `JoydevBackend` & `joydevSysfs` | `src/input/joydevBackend.js`, `src/input/joydevSysfs.js` | 32/64-bit bitmasks, `modalias` & sysfs qualification, split frames/`INIT` sync/`triggerRest` baseline/DirectInput fallback, live OS pipe `WOULD_BLOCK` + HUP drain, stale-entry guards, non-burning `ATTRIBUTE_CHANGED` & hotplug retries, real `/dev/input` smoke test |
| `GlobalHotkeyTracker` & `DesktopKeysController` | `src/core/desktopKeys.js` | `Guide+A` chord + release swallow, default bindings, chord press/reverse-release order, per-button `_pressedButtons` + refcounted overlapping modifiers, D-pad pause coherence, right-stick scroll |
| `SteamMonitor` | `src/input/steamMonitor.js` | `FileMonitor` + active-only coarse poll exit detection with zero `GLib-WARNING`, invalid PIDs, PID switch, `steam.pid` deletion |
| `GSchema`, `Clutter` Emitters & `KeystrokeReplayer` | `schemas/*.gschema.xml`, `src/output/keyboardEmitter.js`, `src/output/keystrokeReplayer.js` | All 10 schema keys/defaults/ranges, real `Clutter-51` keyboard & pointer emitters, `resolveClutterKeyval`, focus-wait/settle/paced replay & cancel safety |
| `accelerators`, `TypedOutputBuffer`, `EventEmitter`, invariants | `src/core/{accelerators,typedBuffer,eventEmitter}.js` | Accelerator parsing/formatting/building, Unicode `TypedOutputBuffer` cap & `BackSpace`, snapshot emit, cross-module single-source-of-truth invariants |
| `CompositionBuffer`, `deliverySessions` & `InputCoordinator` | `src/core/{compositionBuffer,deliverySessions,inputCoordinator}.js` | Live Shift/`exactUnshifted`/Ctrl rules, Global Keys & `Guide+A`, restricted mode & Steam/replay pause, `CompositionBuffer` editing/cursor/word-delete/cap & `formatCompositionWindow`, `LiveDeliverySession` vs `GrabCompositionSession`, `Return`/`Guide+A`/`Escape` commit & cancel, soft-lock prevention, disconnect cancel, and `releaseAndReplay`-before-`overlay.hide()` ordering |
