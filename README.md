# Controller Ring OSK (`osk-joy@example.org`)

A GNOME Shell 51 on-screen keyboard controlled with a dual-stick gamepad.
Hold a section on the left wheel and flick-and-release a symbol on the right wheel to type without stealing window focus.

## Architecture

```text
extension.js                 GNOME Shell 51 lifecycle wiring, GLib timer adapter & toggle gating
src/
  core/
    geometry.js              Unit-circle stick clamping and 6-sector Cairo arc math
    keymap.js                6×6 wheel symbols, 1↔\ / 0–9 shift pairs & idle/layered face bindings
    activation.js            Dual-stick hysteresis, momentary modifiers, face buttons & D-pad repeat
  input/
    gamepadBackend.js        Abstract gamepad backend + evdev button name mapping
    manetteBackend.js        libmanette (gi://Manette?version=0.2) monitor & event backend
  output/
    keyboardEmitter.js       Abstract KeyboardEmitter + Clutter virtual keyboard emitter
  ui/
    wheelOverlay.js          Non-focus-stealing, click-through two-wheel Cairo HUD & controls deck
    indicator.js             Top-bar PanelMenu.Button toggle & connection status icon
tests/
  test_core.mjs              GJS unit tests for keymap, geometry, activation, and ManetteBackend
```

## Controls (Stage 2)

- **Toggle Overlay:** Click the gamepad icon in the GNOME Shell top bar.
  - Gamepad input only updates the state machine and emits keystrokes while the overlay is visible.
  - Closing the overlay or disabling the extension resets sticks, cancels D-pad repeat timers, and releases any held modifier keys.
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
| `5` (`4–9`) | `` ` `` | `~` \* | `Tab` | `Del` |

  - \* Shifted-only bindings: hidden and inactive when `Ctrl`, `Alt`, or `Win` is held. Unshifted character bindings emit cleanly even while `Shift` (`LT`) is held (`exactUnshifted`).

## Extension Points

- **Backends (`src/input/gamepadBackend.js`):** Implement subclasses of `GamepadBackend` (e.g., SDL or evdev fallback) emitting `'connected'`, `'disconnected'`, `'stick'`, `'button'`, and `'availability-changed'`.
- **Keyboard Emitters (`src/output/keyboardEmitter.js`):** Implement subclasses of `KeyboardEmitter` (`emitChar`, `emitKeyval`, `emitNamedKey`, `setModifierPressed`, `releaseAllModifiers`, `destroy`) for alternative text injection backends.
- **Keymap & Activation (`src/core/keymap.js`, `src/core/activation.js`):** `Keymap` supports arbitrary `buttonLayer` hooks (`setButtonLayer` / `getButtonLayer`) alongside `setModifiers` and `getFaceButtonBindings`; `ActivationController` accepts custom thresholds, repeat timings, and timer adapters.

## Testing, Packaging & Manual Installation

### Prerequisites

- GNOME Shell `51` (`gjs` 1.90+)
- `libmanette` GObject introspection typelib (`Manette-0.2.typelib`)

### Run Unit Tests

```sh
make test
```

### Build Extension Bundle

```sh
make pack
```

This creates `dist/osk-joy@example.org.shell-extension.zip`.

### Manual Install & Enable

```sh
make install
gnome-extensions enable osk-joy@example.org
```

On Wayland, log out and log back in (or restart your GNOME Shell session) if the newly installed extension is not discovered immediately, then enable it with `gnome-extensions enable osk-joy@example.org`.
