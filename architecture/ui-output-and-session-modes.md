# Virtual Output, UI Components, Preferences & Session Modes

This document details the Clutter virtual input emitters and replayer, GNOME Shell 51 UI overlay (`WheelOverlay` + `wheelRenderer.js`) and panel indicator, GTK4/Adwaita preferences window, restricted session-mode security policy (`unlock-dialog`), and system-wide GDM installation.

---

## 1. Virtual Input Output (`src/output/`)

`src/output/` contains two modules:

- **`src/output/keyboardEmitter.js`:** Abstract base classes (`KeyboardEmitter`, `PointerEmitter`) and their GNOME Shell 51 Clutter implementations (`ClutterKeyboardEmitter`, `ClutterPointerEmitter`).
- **`src/output/keystrokeReplayer.js`:** `KeystrokeReplayer` — focus-wait, settle-delay, and paced replay scheduler for Grab & Replay (detailed in [architecture/steam-games-and-grab-replay.md](steam-games-and-grab-replay.md)).

### 1.1 Lazy Virtual Device Creation & Zero-`Gdk` Keyval Resolution

- Both emitters lazily instantiate their Clutter virtual device via `ensureClutterVirtualDevice()`:
  ```js
  const seat = global.stage.context.get_backend().get_default_seat();
  seat.create_virtual_device(Clutter.InputDeviceType.KEYBOARD_DEVICE | POINTER_DEVICE);
  ```
- **`resolveClutterKeyval(keyToken)`** resolves accelerator key tokens strictly via `Clutter` (never importing `gi://Gdk` inside GNOME Shell):
  1. Direct lookup in `NAMED_KEYVALS` (`BackSpace`, `Return`, `space`, `Escape`, `Tab`, `Delete`, `Print`, `Left`, `Up`, `Down`, `Right`, `F5`, `d`, `Super_L`, `Control_L`, `Shift_L`, `Alt_L`, `Meta_L`, `Hyper_L`).
  2. Dynamic lookup on `Clutter['KEY_' + keyToken]` (covers `F1–F24`, ASCII/X11 keysym names, etc.).
  3. `XF86*` prefix strip fallback (`Clutter['KEY_' + keyToken.slice(4)]`).
  4. Explicit `0x...` hex keysym or `U+XXXX` Unicode code point.
  5. Single Unicode character via `unicodeCodePointToKeyval(codePoint)` → `Clutter.unicode_to_keysym(codePoint)` (rejecting invalid code points and UTF-16 surrogates `0xD800..0xDFFF`).

### 1.2 `exactUnshifted` Handling & Tracked Key/Modifier State

- **Modifier tracking (`_heldModifiers` `Set`):** `setModifierPressed(modifier, pressed)` maps `shift` (`Shift_L`), `control` (`Control_L`), `alt` (`Alt_L`), `super` (`Super_L`) via `MODIFIER_KEYVALS`, skipping duplicate transitions.
- **`exactUnshifted` in `emitKeyval(keyval, { exactUnshifted })`:** When `exactUnshifted` is `true` and `'shift'` is currently held, emits:
  `Shift_L RELEASED` → `keyval PRESSED` → `keyval RELEASED` → `Shift_L PRESSED`.
  This guarantees `Shift+1` emits `\` (not `|`) and `Shift+.` on Layer 0 emits `.` (not `>`), while keeping Shift logically held for subsequent letters.
- **Named key holds (`_heldNamedKeys` `Array`):** `keyDown()` / `keyUp()` track held Global Keys chords and `releaseAllKeys()` releases them in reverse press order.
- **Safe `destroy()` without `.run_dispose()`:** Both `ClutterKeyboardEmitter.destroy()` and `ClutterPointerEmitter.destroy()` release all held keys/modifiers, set `_destroyed = true`, and drop `_virtualDevice = null` — **never** calling `virtualDevice.run_dispose()`, complying with `gjs.guide` EGO review rules (verified by unit test assertions in `tests/test_core.mjs`).
- **`ClutterPointerEmitter.scrollVertical(direction)`:** Calls `device.notify_discrete_scroll(GLib.get_monotonic_time(), UP | DOWN, Clutter.ScrollSource.WHEEL)`.

---

## 2. Two-Wheel HUD, Cairo Renderer & Top-Bar Indicator (`src/ui/`)

### 2.1 Pure Cairo Wheel Renderer (`src/ui/wheelRenderer.js`)

All radial Cairo rendering logic is isolated in `src/ui/wheelRenderer.js` (importing only `cairo` and pure `src/core/{geometry,keymap}.js`):

- Exports `DEFAULT_WHEEL_ALPHA` (`0.90`), `CORNER_HINT_ANGLE_OFFSET` (`0.30` rad), `COLORS`, `drawWedge(...)`, `drawStickReticle(...)`, and `paintWheel(area, which, context)`.
- Uses `cr.setSourceRGBA(...)` exclusively (never deprecated `Clutter.Color` or `Clutter.cairo_set_source_color`) and always calls `cr.$dispose()` inside a `finally` block.
- Renders left (`L1`) and right (`L2`) wheels including idle, dimmed, preview, armed, and green flash wedge states, dual-glyph split wedges (`display` at `0.44` radius band + `cornerDisplay` at `centerRad + 0.30` / `0.78` radius band) queried via stateless `keymap.getLayer2Symbols(layer1, modifiers)`, proportional `uiFontSize` scaling, and clamped analog stick reticles.

### 2.2 `WheelOverlay` (`src/ui/wheelOverlay.js`)

`WheelOverlay` renders the floating two-wheel radial keyboard at the bottom-center of the primary monitor work area (`BOTTOM_MARGIN_PX = 28`), delegating `St.DrawingArea` (`WHEEL_SIZE_PX = 260`) repaint events to `paintWheel()` in `src/ui/wheelRenderer.js`.

- **Shell 51 Stage Attachment:** Added directly via `Main.uiGroup.add_child(this.actor)` and raised on `show()` via `Main.uiGroup.set_child_above_sibling(this.actor, null)` — never using `addChrome` with `affectsInputRegion` or `trackFullscreen`.
- **Click-Through vs. Modal Grab Target (`setModalGrabTarget(enabled)`):** Constructed with `reactive: false, can_focus: false` (and `orientation: Clutter.Orientation.VERTICAL`). In Live mode it never intercepts pointer or keyboard focus; `FocusGrabController` toggles modal grab reactivity exclusively through `WheelOverlay.setModalGrabTarget(true / false)` rather than mutating actor properties externally.
- **Optional Status Messages Header (`show-status-messages` → `_headerBox`):**
  - `_headerBox` contains `_statusLabel` (controller connection / backend availability) and `_previewLabel` (active section/modifier/emitted flash).
  - Controlled by the new boolean GSettings key **`show-status-messages`** (default `false`) via `WheelOverlay.setShowStatusMessages(enabled)`, keeping the overlay compact by default while allowing users to enable connection and section/button status messages in Preferences.
- **Mutter 51 Fullscreen Unredirect Guard:**
  - Fullscreen games normally trigger Mutter scanout unredirection, which hides overlay actors above the game surface.
  - `_disableUnredirect()` / `_restoreUnredirect()` pair `global.compositor.disable_unredirect()` on `show()` with `global.compositor.enable_unredirect()` on `hide()` / teardown, guarded by `_unredirectDisabled` so Mutter's internal disable counter is always balanced.
- **Composition Preview & Caret Windowing:**
  - In Live mode, displays `▸ <text>_` with `Pango.EllipsizeMode.START`.
  - In Grab & Replay mode, renders `{ before, after }` from `CompositionBuffer.getDisplayParts()` using pure-JS `formatCompositionWindow(before, after)` imported from `src/core/compositionBuffer.js`, switching `Pango.EllipsizeMode` (`NONE` when `after.length > 0`, `START` otherwise).
- **C-Side `St.BoxLayout` `'destroy'` Teardown Hardening (`_cleanupTeardownState`):**
  - Connects `this.actor.connect('destroy', () => this._onActorDestroy())` to handle external C-side actor destruction (e.g., Shell shutdown).
  - `_cleanupTeardownState(fromActorDestroy)` is strictly idempotent: clears `_flashTimeoutId` (`FLASH_DURATION_MS = 180`), restores unredirect, disconnects `Main.layoutManager` (`monitors-changed`), clears widget maps and nulls references. When `fromActorDestroy === true`, skips `.disconnect()` / `.destroy()` on already-disposing child GObjects; when called from `destroy()`, disconnects repaint/size/destroy signals, removes the actor from its parent, and calls `actor.destroy()`.
- **Live Appearance Controls:** `setTransparency(0..100)`, `setUiFontSize(10..22)`, `setTypedOutputFontSize(10..32)`, `setShowStatusMessages(boolean)`, `setShowTypedOutput(boolean)`, and `setButtonStyle('playstation' | 'xbox')`.

### 2.3 `OskJoyIndicator` (`src/ui/indicator.js`)

`OskJoyIndicator` subclasses `PanelMenu.Button`:

- Disables `PanelMenu.Button`'s built-in `_clickGesture` (`this._clickGesture.set_enabled(false)`) and attaches a dedicated `Clutter.ClickGesture` (`recognize_on_press = true`, `required_button = 0`):
  - **Left-click (any non-3 button):** closes the popup menu and invokes `onToggle()`.
  - **Right-click (`button === 3`):** toggles the quick popup menu (`Toggle Keyboard`, `Global Keys actions`, `Disable Global Keys on Steam`, `Show typed text on screen`, `Settings`).
- Switches stay bidirectionally bound to `Gio.Settings`, with every signal tracked in `_signalCleanups` and disconnected in `_onDestroy()`.
- `setRestrictedMode(restricted)` hides all `_restrictedItems` (leaving only `Toggle Keyboard`) and closes the menu when restricted.

---

## 3. Preferences UI (`prefs.js`)

`OskJoyPreferences` (`ExtensionPreferences`) builds a single Adwaita page (`General`) containing 4 `Adw.PreferencesGroup`s:

1. **Input Delivery:** `input-delivery-mode` enum combo row.
2. **Global Keys:** `desktop-keys-enabled`, `disable-desktop-keys-on-steam`, and **Configure Global Keys** modal launcher.
3. **Overlay Display:** `show-typed-output`, `typed-output-font-size` (sensitivity bound to `show-typed-output`), and **`show-status-messages`** (`Show status messages`, default `false`).
4. **Appearance:** `button-label-style`, `ui-font-size`, and `background-transparency`.

### 3.1 CSS-Only Scoped Looking Glass Styling (`acquireLookingGlassTheme`)

To style `osk-joy`'s preferences window and modal sub-windows in a GNOME Shell Looking Glass palette with **zero global `Adw.StyleManager` mutation**:

- Applies `.osk-lg-window` to the window, scoping all CSS custom properties (`--window-bg-color`, `--view-bg-color`, `--headerbar-bg-color`, `--card-bg-color`, `--dialog-bg-color`, `--popover-bg-color`, etc.) and widget rules strictly to `.osk-lg-window`.
- Never calls `Adw.StyleManager.get_default().set_color_scheme(...)`, guaranteeing the host GNOME Extensions application's theme is completely untouched.
- Refcounts per-display `Gtk.CssProvider` instances in `_displayCssProviders` (`Map<Gdk.Display, { count, provider }>`), removing the provider from the display when the last `osk-joy` window emits `'destroy'`.

### 3.2 Shared `createEnumComboRow` & Modal Sub-Windows (`destroy_with_parent: true`)

- **`createEnumComboRow(window, settings, options)`:** Shared factory for GSettings string enum rows (`input-delivery-mode` and `button-label-style`), keeping `Adw.ComboRow.selected` and optional dynamic subtitles synchronized bidirectionally and disconnecting both signals on `window` `'destroy'`.
- **`openGlobalKeysWindow` & `openHotkeyCaptureDialog`:**
  - Both modal `Adw.Window` instances set `transient_for: parentWindow`, `destroy_with_parent: true`, and `modal: true` so closing the parent preferences window cleanly tears down any open child dialog and its signal/CSS hooks.
  - **Configure Global Keys** displays all 8 `GLOBAL_CONFIGURABLE_BUTTONS` grouped into **Face Buttons** and **Back Buttons** using the active PlayStation/Xbox style (live-updating on `changed::button-label-style` and `changed::global-button-bindings`, disconnecting signals on `close-request` / `destroy`).
  - **Set Hotkey** attaches `Gtk.EventControllerKey` with `Gtk.PropagationPhase.CAPTURE`, tracks held modifiers live (`Holding: ...`), and uses non-focusable footer buttons (`Clear (Disable)`, `Reset Default`, `Cancel` with `can_focus: false, focusable: false, focus_on_click: false`) so `Space`, `Enter`, `Tab`, and `Escape` are captured as hotkeys rather than activating dialog buttons.

---

## 4. Session Modes (`unlock-dialog` & GDM)

### 4.1 Restricted Session Policy (`extension.js`)

`OskJoyExtension._isRestrictedSession()` evaluates:

```js
Boolean(
    Main.sessionMode.isGreeter ||
    Main.sessionMode.isLocked ||
    !Main.sessionMode.allowSettings
)
```

Whenever `Main.sessionMode` emits `'updated'`, `_onSessionModeUpdated()` calls `this._coordinator.resetSessionState()`, sets indicator active to `false`, and re-applies `_syncSessionPolicy()`:

| Subsystem | `user` (Unrestricted) | `unlock-dialog` / `gdm` (Restricted) |
| --- | --- | --- |
| OSK overlay toggle (`Guide+A` / indicator) | Enabled | Enabled (non-focus-stealing Live typing for passwords) |
| Input delivery mode | Configured (`live` / `grab-and-replay` / `auto-steam`) | **Forced `'live'`** — zero modal grabs (also enforced by `FocusGrabController`'s local `isRestricted` guard), zero `Clutter.KeyController` key swallowing, pending replay cancelled |
| Typed Output Display (`TypedOutputBuffer`) | Follows `show-typed-output` | **Hidden & disabled** — password characters never buffered or displayed |
| Global Keys (`DesktopKeysController`) | Follows `desktop-keys-enabled`, Steam state & replay state | **Forced paused** — stray gamepad inputs cannot emit shortcuts or scroll |
| `SteamMonitor` | Running | **Stopped / not started** (restarted cleanly on return to `user`) |
| Indicator menu & `openPreferences()` | Full quick menu + Settings | Only **Toggle Keyboard** visible; `openPreferences()` blocked |

### 4.2 System-Wide GDM Login Screen Installer (`scripts/install-gdm.sh`)

Invoked via `sudo make install-gdm` / `sudo make uninstall-gdm`:

- **`install`:**
  1. Copies `extension.js`, `stylesheet.css`, `prefs.js`, `src/`, and `schemas/` into `/usr/share/gnome-shell/extensions/osk-joy@example.org` and runs `glib-compile-schemas --strict`.
  2. Writes `/usr/share/gnome-shell/extensions/osk-joy@example.org/metadata.json` with `"gdm"` appended to `session-modes`.
  3. Ensures `/etc/dconf/profile/gdm` contains `user-db:user`, `system-db:gdm`, and `file-db:/usr/share/gdm/greeter-dconf-defaults`. When creating `/etc/dconf/profile/gdm` from scratch, prefixes the file with the ownership marker **`# created-by: osk-joy`**.
  4. Reads any existing `/org/gnome/shell/enabled-extensions` from `/etc/dconf/db/gdm.d/*` (ignoring `99-osk-joy` and legacy `00-osk-joy`) or `/usr/share/gdm/greeter-dconf-defaults`, merges `osk-joy@example.org` without clobbering existing GDM extensions, writes **`/etc/dconf/db/gdm.d/99-osk-joy`** (`disable-user-extensions=false` + merged `enabled-extensions`), removes any legacy `/etc/dconf/db/gdm.d/00-osk-joy`, and runs `dconf update`.
- **`uninstall`:** Removes `/usr/share/gnome-shell/extensions/osk-joy@example.org`, `/etc/dconf/db/gdm.d/99-osk-joy`, and legacy `/etc/dconf/db/gdm.d/00-osk-joy`; prunes `/etc/dconf/db/gdm.d` and `/etc/dconf/db/gdm` if empty; removes `/etc/dconf/profile/gdm` **only** if it contains the `# created-by: osk-joy` marker and no other rules remain in `/etc/dconf/db/gdm.d`; and runs `dconf update`.
