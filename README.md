# Controller Ring OSK (`osk-joy@example.org`)

A GNOME Shell 51 on-screen keyboard controlled with a dual-stick gamepad, with built-in Global Keys desktop actions when the overlay is hidden.
Hold a section on the left wheel and flick-and-release a symbol on the right wheel to type without stealing window focus.

## Architecture

```text
extension.js                 GNOME Shell 51 lifecycle wiring, GSettings sync, hotkey routing & cleanup
prefs.js                     Looking Glass-styled Adwaita Preferences, Global Keys & Hotkey Capture windows
schemas/
  org.gnome.shell.extensions.osk-joy.gschema.xml   GSettings schema for Global Keys, typed output & appearance
src/
  core/
    accelerators.js          GTK accelerator parsing, human labels & Global Keys binding resolution
    geometry.js              Unit-circle stick clamping and 6-sector Cairo arc math
    keymap.js                6×6 wheel symbols, 1↔\ / 0–9 shift pairs & idle/layered face bindings
    activation.js            Dual-stick hysteresis, momentary modifiers, face buttons & D-pad repeat
    desktopKeys.js           Guide+✕ GlobalHotkeyTracker & DesktopKeysController (Global Keys mode)
    typedBuffer.js           Bounded Unicode code-point buffer for on-screen typed-output preview
  input/
    gamepadBackend.js        Abstract gamepad backend + evdev button name mapping
    manetteBackend.js        libmanette (gi://Manette?version=0.2) monitor & event backend
    steamMonitor.js          ~/.steam/steam.pid + /proc/<pid>/comm monitor with GLib child watch
  output/
    keyboardEmitter.js       Abstract KeyboardEmitter/PointerEmitter + Clutter virtual device emitters
  ui/
    wheelOverlay.js          Non-focus-stealing, click-through two-wheel Cairo HUD, typed preview & font scaling
    indicator.js             Top-bar PanelMenu.Button left-click toggle & right-click quick menu
tests/
  test_core.mjs              GJS unit & integration tests (core, SteamMonitor, GSchema, Clutter emitters)
```

## Controls & Features

### Overlay Toggle & Global Hotkey

- **Gamepad Global Hotkey (`Guide + ✕` / `Guide + A`):** Press and hold `Guide` then press Button South (`✕` / `a`) anywhere—whether the overlay is hidden or visible—to toggle the keyboard overlay. `GlobalHotkeyTracker` consumes `Guide` and swallows the paired `A` release so neither leaks into the desktop or triggers `Space` on the newly opened overlay.
- **Top-Bar Indicator Left-Click:** Click the gamepad icon in the GNOME Shell top bar to toggle the overlay.
- **Top-Bar Indicator Right-Click Menu:** Right-click the panel icon to access:
  - **Toggle Keyboard**
  - **Global Keys actions** (synced with `desktop-keys-enabled`)
  - **Disable Global Keys on Steam** (synced with `disable-desktop-keys-on-steam`)
  - **Show typed text on screen** (synced with `show-typed-output`)
  - **Settings** (opens `prefs.js`)
- Closing the overlay, disconnecting the active/last gamepad, or disabling the extension resets sticks, cancels repeat/scroll timers, clears the typed-output preview buffer, and releases any held keys or modifiers.

### OSK Typing Mode (Overlay Visible)

- **Left Stick (Layer 1 — Sections):** Push past `0.45` and hold one of 6 sections (`A–F`, `G–L`, `M–R`, `S–X`, `YZ 0–3`, `4–9`). Relaxing inside `0.28` clears Layer 1 and cancels any armed symbol.
- **Right Stick (Layer 2 — Symbols):** While holding a Layer 1 section, flick past `0.50` to arm a symbol, then release back within `0.22` to emit it. Holding past `0.38` updates the armed sector while ignoring spring-back wobble.
- **Triggers & Bumpers (Momentary Modifiers):**
  - `LT` (`l2`): **Shift** — toggles uppercase letters and swaps digits with paired symbols (`1 ↔ \`, `2 ↔ @`, `3 ↔ #`, `4 ↔ $`, `5 ↔ %`, `6 ↔ ^`, `7 ↔ &`, `8 ↔ *`, `9 ↔ (`, `0 ↔ )`).
  - `RT` (`r2`): **Ctrl** (`Control_L`)
  - `LB` (`l1`): **Alt** (`Alt_L`)
  - `RB` (`r1`): **Win** (`Super_L`)
  - Releasing a trigger/bumper, closing the overlay, disconnecting the controller, or disabling the extension releases the held modifier keyval.
- **Number-Shift Pairs & `1 ↔ \`:**
  - Right-wheel digit wedges display the active symbol prominently in the wedge center and its paired alternate in the outer corner (`cornerDisplay`).
  - Under `Shift` (`LT`) alone, pressing `1` emits `\` via `exactUnshifted` (temporarily lifting held Shift around the unshifted backslash keyval so `Shift+\` does not become `|`).
- **Non-Shift Modifier Display Rules (`Ctrl` / `Alt` / `Win`):**
  - When any non-shift modifier (`Ctrl`, `Alt`, or `Win`) is held, right-wheel digit wedges hide their shifted corner hints and resolve to base digits `0–9` (for shortcuts such as `Ctrl+1`).
  - Shifted-only face-button bindings are hidden (`visible: false`, label blanked out, dimmed on the HUD, and ignored on press) so only unshifted physical-key buttons remain displayed and active.
- **D-Pad (Auto-Repeating Arrow Keys):**
  - `▲` / `▼` / `◀` / `▶` emit `Up`, `Down`, `Left`, `Right` immediately on press, then auto-repeat after a `400 ms` initial delay every `60 ms` until released.
- **Face Buttons (`Y` △, `X` □, `A` ✕, `B` ○):**
  - **Idle (no Layer 1 section held):** `Y` = `BkSp`, `X` = `Enter`, `A` = `Space`, `B` = `Esc`.
  - **Layered (while holding a Layer 1 section):**

| Layer 1 Section | `Y` (`△`) | `X` (`□`) | `A` (`✕`) | `B` (`○`) |
| --- | --- | --- | --- | --- |
| `0` (`A–F`) | `!` \* | `,` | `.` | `?` \* |
| `1` (`G–L`) | `-` | `_` \* | `=` | `+` \* |
| `2` (`M–R`) | `/` | `\|` \* | `;` | `:` \* |
| `3` (`S–X`) | `[` | `]` | `{` \* | `}` \* |
| `4` (`YZ 0–3`) | `'` | `"` \* | `<` \* | `>` \* |
| `5` (`4–9`) | `` ` `` / `~` | `PrtSc` | `Tab` | `Del` |

  - \* Shifted-only bindings: hidden and inactive when `Ctrl`, `Alt`, or `Win` is held. Unshifted character bindings emit cleanly even while `Shift` (`LT`) is held (`exactUnshifted`). On Layer `5` (`4–9`), `Y` (`△`) alternates with `LT` (`Shift`) between `` ` `` (unshifted or when `Ctrl`/`Alt`/`Win` is active) and `~` (`LT` alone).
- **Typed Output Display (`TypedOutputBuffer`):**
  - When `show-typed-output` is enabled, a Looking Glass-styled monospace preview bar (`▸ ..._`) appears beneath the overlay header, recording wheel characters and face-button edits (`Space`, `Enter` as `↵`, `Tab` as `⇥`, and code-point-safe `BackSpace`) whenever no non-shift modifier (`Ctrl`/`Alt`/`Win`) is active. Closing the overlay or disabling the extension clears the preview buffer automatically.

### Built-in Global Keys Mode (`ds-desktop-keys`, Overlay Hidden)

When the OSK overlay is closed and `desktop-keys-enabled` is `true` (and not paused for Steam), `DesktopKeysController` maps gamepad controls to desktop actions via `ClutterKeyboardEmitter` and `ClutterPointerEmitter`. Face and back buttons (`A`, `B`, `X`, `Y`, `L1`, `R1`, `L2`, `R2`) are customizable via `global-button-bindings` (`a{ss}` GTK accelerator strings):

| Input | Default Desktop Action |
| --- | --- |
| `A` (`✕`) | `space` |
| `B` (`○`) | `Escape` |
| `X` (`□`) | `Return` (`Enter`) |
| `Y` (`△`) | `BackSpace` |
| `L1` (`LB`) | `Super_L + d` (`<Super>d`, pressed in order, released in reverse order) |
| `R1` (`RB`) | Disabled (`''`) |
| `L2` (`LT`) | Disabled (`''`) |
| `R2` (`RT`) | `F5` |
| `D-Pad` | `Left`, `Right`, `Up`, `Down` |
| `Right Stick` (`\|y\| > 0.50`) | Continuous vertical scroll (`Up` / `Down`) repeating every `100 ms` |

- **Steam Auto-Pause (`SteamMonitor`):** Watches `~/.steam/steam.pid` with `Gio.FileMonitor`, verifies `/proc/<pid>/comm === 'steam'` (and ignores zombie/exiting states), and attaches `GLib.child_watch_add` (suppressing only non-child `waitid`/`waitpid` warnings for the watched PID). When `disable-desktop-keys-on-steam` is enabled, Global Keys pause automatically while Steam is active and resume cleanly once Steam exits.
- **Event-Driven D-Bus Conflict Coordination with `/home/nik/.local/bin/ds-desktop-keys`:** Standalone `/home/nik/.local/bin/ds-desktop-keys` subscribes to session D-Bus signals (`org.gnome.Shell.Extensions` `ExtensionStateChanged` and `org.freedesktop.DBus` `NameOwnerChanged` for `osk-joy@example.org`). Whenever this extension is `ACTIVE` or `ACTIVATING`, `/home/nik/.local/bin/ds-desktop-keys` pauses its own `uinput` desktop actions so controller presses are never emitted twice; disabling this extension resumes the standalone daemon automatically.

### Preferences (`prefs.js` & GSettings)

Open via **Settings** in the indicator's right-click menu or `gnome-extensions prefs osk-joy@example.org`. The preferences UI uses a Looking Glass / GNOME Shell dark theme (`Adw.ColorScheme.FORCE_DARK`, dark slate cards, monospace keycap badges):

- **Global Keys:**
  - **Enable Global Keys actions** (`desktop-keys-enabled`, boolean, default `true`)
  - **Disable Global Keys actions when Steam is running** (`disable-desktop-keys-on-steam`, boolean, default `true`)
  - **Configure Global Keys** (`global-button-bindings`, `a{ss}` dictionary): opens a dedicated modal **Configure Global Keys** window grouped into **Face Buttons** (`a`, `b`, `x`, `y`) and **Back Buttons** (`l1`, `r1`, `l2`, `r2`), with a **Reset Defaults** header action. Clicking any row opens a **Capture Hotkey** dialog using `Gtk.PropagationPhase.CAPTURE` to capture arbitrary keys and modifier chords (`Escape`, `Space`, `Return`, `Tab`, `Super+...`, `Ctrl+Shift+...`, `F1–F24`, `XF86...`, Unicode/raw keysyms) with **Clear (Disable)**, **Reset Default**, and **Cancel** buttons.
- **Typed Output Display:**
  - **Show typed text on screen** (`show-typed-output`, boolean, default `true`)
  - **Display text font size** (`typed-output-font-size`, integer `10–32 px`, default `15 px`) — automatically disabled when `show-typed-output` is off.
- **Appearance:**
  - **UI font size** (`ui-font-size`, integer `10–22 px`, default `12 px`) — scales overlay labels, D-pad/modifier/face controls, and Cairo wheel labels proportionally.
  - **Background transparency** (`background-transparency`, integer `0–100%`, default `10%`) — live-updates the overlay backdrop, typed-output box, controls deck, and Cairo wheel backdrop opacity.

## Extension Points

- **Backends (`src/input/gamepadBackend.js`):** Implement subclasses of `GamepadBackend` (e.g., SDL or evdev fallback) emitting `'connected'`, `'disconnected'`, `'stick'`, `'button'`, and `'availability-changed'`.
- **Keyboard & Pointer Emitters (`src/output/keyboardEmitter.js`):** Implement subclasses of `KeyboardEmitter` (`emitChar`, `emitKeyval`, `emitNamedKey`, `setModifierPressed`, `releaseAllModifiers`, `keyDown`, `keyUp`, `releaseAllKeys`, `destroy`) and `PointerEmitter` (`scrollVertical`, `destroy`).
- **Keymap & Activation (`src/core/keymap.js`, `src/core/activation.js`):** `Keymap` supports arbitrary `buttonLayer` hooks (`setButtonLayer` / `getButtonLayer`) alongside `setModifiers` and `getFaceButtonBindings`; `ActivationController` accepts custom thresholds, repeat timings, and timer adapters.

## Testing, Packaging & Manual Installation

### Prerequisites

- GNOME Shell `51` (`gjs` 1.90+)
- `libmanette` GObject introspection typelib (`Manette-0.2.typelib`)
- `glib-compile-schemas` and `zip` (for schema compilation and packaging)

### Run Unit Tests

```sh
make test
```

### Compile Schemas & Build Extension Bundle

```sh
make schemas
make pack
```

`make pack` compiles `schemas/` and creates `dist/osk-joy@example.org.shell-extension.zip` containing `extension.js`, `prefs.js`, `metadata.json`, `stylesheet.css`, `src/`, and `schemas/` (`org.gnome.shell.extensions.osk-joy.gschema.xml` + `gschemas.compiled`).

### Manual Install & Enable

```sh
make install
gnome-extensions enable osk-joy@example.org
```

On Wayland, log out and log back in (or restart your GNOME Shell session) if the newly installed extension is not discovered immediately, then enable it with `gnome-extensions enable osk-joy@example.org`.
