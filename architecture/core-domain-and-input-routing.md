# Core Domain & Input Routing (`src/core/`)

Every file in `src/core/` is **100% pure JavaScript** with **zero `gi://` and zero `resource://` imports**. This design guarantees:

- Deterministic, fast headless execution in `gjs -m tests/test_core.mjs` using injected fake timers and mock emitters/overlays.
- Safe reuse of shared domain models (`accelerators.js`, `buttonStyles.js`, `compositionBuffer.js`) inside both the GNOME Shell process (`extension.js`) and the GTK4/Adwaita preferences process (`prefs.js`).
- Clean Stage 2 extensibility (abstract layer hooks, configurable thresholds, pluggable bindings, delivery session strategies).

---

## 1. Module Breakdown

### 1.1 `EventEmitter` (`src/core/eventEmitter.js`)

Minimal base class inherited by `ActivationController`, `DesktopKeysController`, `InputCoordinator`, `GamepadBackend`, and `SteamMonitor`:

- `on(eventName, handler)` → returns an idempotent unsubscribe closure.
- `_emit(eventName, payload)` → iterates over a shallow snapshot (`[...handlers]`) so listeners can safely unsubscribe themselves or others mid-dispatch.
- `_clearListeners()` → drops all registered handler sets on `destroy()`.

### 1.2 Radial Wheel Geometry (`src/core/geometry.js`)

Uses screen/Cairo coordinate conventions: `+X` right, `+Y` down, `-90°` at 12 o'clock, angles increasing clockwise.

- Constants: `NUM_SECTORS = 6`, `START_OFFSET_DEG = -90`.
- `clampStick(x, y)` → clamps non-finite inputs to `0`, clamps vectors outside the unit circle onto `r = 1`, and returns `{ x, y, r, angleDeg }`.
- `angleToSector(angleDeg, numSectors = 6, startOffsetDeg = -90)` → maps an angle to a 60° sector index `0..5` (sector `0` spans `[-120°, -60°)` centered at 12 o'clock).
- `sectorArcAnglesRad(index, numSectors = 6, startOffsetDeg = -90)` → returns contiguous `{ startRad, endRad, centerRad }` (each spanning `π/3` rad) for Cairo wedge drawing.

### 1.3 Two-Layer Keymap (`src/core/keymap.js`)

`Keymap` resolves the 6×6 wheel symbols, number-shift pairs, and contextual face-button bindings under active modifiers.

#### Stateless Explicit `modifiers` Lookups

All resolution methods accept an optional explicit `modifiers` object (defaulting to `this._modifiers` for backwards compatibility):

- `isNonShiftModifierActive(modifiers = this._modifiers)`
- `getLayer2Symbols(layer1Index, modifiers = this._modifiers)`
- `resolveSymbol(layer1Index, layer2Index, modifiers = this._modifiers)` (and alias `getSymbol(layer1Index, layer2Index, modifiers = this._modifiers)`)
- `getFaceButtonBindings(layer1Index, modifiers = this._modifiers)`
- `getButtonBinding(buttonName, layer1Index, modifiers = this._modifiers)`

This allows `LiveDeliverySession`, `GrabCompositionSession`, `WheelOverlay`, and `wheelRenderer.js` to evaluate symbols and face buttons against an explicit immutable modifier snapshot without mutating shared `Keymap` state.

#### Layer 1 & Layer 2 Wheel Matrix (`WHEEL_SECTIONS`)

| Layer 1 Index | ID | Label | Sector 0 | Sector 1 | Sector 2 | Sector 3 | Sector 4 | Sector 5 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `0` | `af` | `A–F` | `A` | `B` | `C` | `D` | `E` | `F` |
| `1` | `gl` | `G–L` | `G` | `H` | `I` | `J` | `K` | `L` |
| `2` | `mr` | `M–R` | `M` | `N` | `O` | `P` | `Q` | `R` |
| `3` | `sx` | `S–X` | `S` | `T` | `U` | `V` | `W` | `X` |
| `4` | `yz03` | `YZ 0–3` | `Y` | `Z` | `0` | `1` | `2` | `3` |
| `5` | `49` | `4–9` | `4` | `5` | `6` | `7` | `8` | `9` |

#### Number-Shift Pairs (`NUMBER_SHIFT_PAIRS`)

| Digit | `1` | `2` | `3` | `4` | `5` | `6` | `7` | `8` | `9` | `0` |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Shifted (`L2`/`LT`) | `\` | `@` | `#` | `$` | `%` | `^` | `&` | `*` | `(` | `)` |

- Unshifted digit wedges return `display: digit`, `cornerDisplay: shifted`, `emitChar: digit`.
- Under `Shift` alone, digit wedges swap to `display: shifted`, `cornerDisplay: digit`, `emitChar: shifted`. For `1 ↔ \`, `exactUnshifted: true` is set so `ClutterKeyboardEmitter` temporarily lifts held `Shift_L` around `\` (otherwise US XKB would translate `Shift+\` into `|`).
- Under any **non-shift modifier** (`control`, `alt`, or `super`), digit wedges hide `cornerDisplay` (`null`) and resolve strictly to base digits `0–9` with `exactUnshifted: false` (enabling chords like `Ctrl+1`).

#### Idle vs. Layered Face Buttons (`FACE_BUTTON_ORDER = ['y', 'x', 'a', 'b']`)

- **Idle (`layer1 === null`, `FACE_BUTTON_IDLE_BINDINGS`):** `y` = `BkSp` (`BackSpace`), `x` = `Enter` (`Return`), `a` = `Space` (`space`), `b` = `Esc` (`Escape`).
- **Layered (`layer1 = 0..5`, `FACE_BUTTON_LAYER_BINDINGS`):**

| Layer 1 | `y` (`△`/`Y`) | `x` (`□`/`X`) | `a` (`✕`/`A`) | `b` (`○`/`B`) |
| --- | --- | --- | --- | --- |
| `0` (`A–F`) | `!` \* | `,` | `.` | `?` \* |
| `1` (`G–L`) | `-` | `_` \* | `=` | `+` \* |
| `2` (`M–R`) | `/` | `\|` \* | `;` | `:` \* |
| `3` (`S–X`) | `[` | `]` | `{` \* | `}` \* |
| `4` (`YZ 0–3`) | `'` | `"` \* | `<` \* | `>` \* |
| `5` (`4–9`) | `` ` `` / `~` (`shiftEmitChar`) | `PrtSc` (`Print`) | `Tab` (`Tab`) | `Del` (`Delete`) |

- `\*` marks `shiftedOnly: true` bindings: when `isNonShiftModifierActive(modifiers)` is `true`, they are marked `visible: false` (dimmed/blanked in `WheelOverlay` and ignored by `getButtonBinding()`).
- Unshifted character bindings (`!shiftedOnly && emitChar !== null`) set `exactUnshifted: true` when no non-shift modifier is active so holding `Shift` (`L2`) while pressing Layer 0 `a` still emits `.` rather than `>`.
- On Layer 5 `y`, `shiftEmitChar: '~'` switches label and `emitChar` to `~` when `shift && !nonShiftModActive` (with `exactUnshifted: false` so Shift stays held for `~` on US XKB), and stays `` ` `` otherwise.
- Stage 2 extensibility hooks: `setButtonLayer(layer)` / `getButtonLayer()` and `setButtonStyle(style)` / `getButtonStyle()`.

### 1.4 Controller Button Styles (`src/core/buttonStyles.js`)

Single source of truth for controller label presets (`BUTTON_STYLES` & `BUTTON_STYLE_IDS`):

- `'playstation'` (default): `△ □ ✕ ○`, `L1/R1/L2/R2`, modifier pills `L2 Shift`, `R2 Ctrl`, `L1 Alt`, `R1 Win`, toggle hint `Guide+✕: Toggle ...`.
- `'xbox'`: `Y X A B`, `LB/RB/LT/RT`, modifier pills `LT Shift`, `RT Ctrl`, `LB Alt`, `RB Win`, toggle hint `Guide+A: Toggle ...`.
- Helpers: `normalizeButtonStyle`, `getButtonStyleSpec`, `formatButtonStyleChoiceLabel`, `getGlobalKeysGroupDescriptions`, `getButtonDescriptor`.

### 1.5 GTK Accelerators (`src/core/accelerators.js`)

Pure-JS accelerator parsing and formatting shared between `DesktopKeysController` and `prefs.js`:

- `CANONICAL_MODIFIERS`: frozen emission and display order: `Control_L` (`<Control>` / `Ctrl`), `Alt_L` (`<Alt>` / `Alt`), `Shift_L` (`<Shift>` / `Shift`), `Super_L` (`<Super>` / `Super`), `Hyper_L` (`<Hyper>` / `Hyper`), `Meta_L` (`<Meta>` / `Meta`). Accepts aliases such as `<Primary>`, `<Ctrl>`, `<Ctl>`, `<Shft>`.
- `GLOBAL_CONFIGURABLE_BUTTONS` & `DEFAULT_GLOBAL_ACCELS`: `a: 'space'`, `b: 'Escape'`, `x: 'Return'`, `y: 'BackSpace'`, `l1: '<Super>d'`, `r1: ''`, `l2: ''`, `r2: 'F5'`.
- `parseAccelerator(accelStr)` → `{ modifiers, keyToken, keys, normalized }` or `null` if empty/malformed.
- `formatAcceleratorHuman(accelStr)` → e.g. `'Super + D'`, `'Space'`, `'Disabled'`.
- `buildDesktopButtonMap(accelMap)` → merges `DEFAULT_GLOBAL_ACCELS` with user overrides and strips disabled/invalid entries.
- `getConfigurableButtonsForStyle(style)` → resolves button glyph and display name for `'playstation'` or `'xbox'`.

### 1.6 Activation State Machine (`src/core/activation.js`)

`ActivationController` manages stick hysteresis, flick-and-release anti-wobble, momentary modifiers, face button activation, and deterministic D-pad auto-repeat.

| Constant | Values | Purpose |
| --- | --- | --- |
| `DEFAULT_THRESHOLDS` | `leftEnter: 0.45`, `leftExit: 0.28`, `rightEnter: 0.50`, `rightHold: 0.38`, `rightRelease: 0.22` | Dual-stick deadbands and anti-wobble lock zone |
| `MODIFIER_BUTTON_MAP` | `l2: 'shift'`, `r2: 'control'`, `l1: 'alt'`, `r1: 'super'` | Momentary OSK modifiers |
| `DPAD_KEY_MAP` | `dpleft: 'Left'`, `dpup: 'Up'`, `dpdown: 'Down'`, `dpright: 'Right'` | Arrow key mapping |
| `DEFAULT_REPEAT` | `delayMs: 400`, `intervalMs: 60` | D-pad initial repeat delay & repeat cadence |

Key behavioral invariants:
- **Left stick hysteresis:** Selects Layer 1 at `r >= 0.45`, holds across `(0.28, 0.45)`, clears Layer 1 and cancels any armed Layer 2 symbol when `r <= 0.28`.
- **Right stick flick-and-release anti-wobble:** Requires active `layer1 !== null`. Arms sector at `r >= 0.50`, continues updating sector while `r >= 0.38`, **freezes** `armedLayer2` across the spring-back zone `0.22 < r < 0.38` (preventing rebound overshoot typos), and emits `'activate'` `{ layer1, layer2 }` when `r <= 0.22`.
- **Modifier deduplication:** `_handleModifierButton(modifier, isPressed)` returns early when `this._modifiers[modifier] === isPressed`, preventing redundant `'modifier-changed'` and `'state-changed'` emissions on repeated trigger/bumper events (matching face-button and D-pad deduplication).
- **Event ordering:** `updateStick('right', ...)` always emits `'state-changed'` *before* `'activate'` so listeners observe the cleared preview and any `reset()` triggered during `'activate'` remains ordered after the stick update.
- **D-pad session guarding:** `_dpadSessionId` increments on every cancel/release so stale timeout callbacks cannot fire after a direction change or `reset()`.
- **`reset()`:** Cancels D-pad repeat, clears sticks/layers/buttons, and emits `'modifier-changed'` (`pressed: false`) for every held modifier before emitting `'state-changed'`.

### 1.7 Global Hotkey & Desktop Keys (`src/core/desktopKeys.js`)

- **`GlobalHotkeyTracker`:**
  - Consumes `'guide'` press/release unconditionally (`consumed: true`).
  - Pressing `'a'` while `'guide'` is held sets `_swallowedSouthRelease = true` and returns `{ consumed: true, toggleOverlay: true }`.
  - Releasing `'a'` while `_swallowedSouthRelease` is set consumes the release (`consumed: true, toggleOverlay: false`) so it never leaks to the desktop or newly opened overlay.
- **`DesktopKeysController`:**
  - Maps buttons via `buttonMap` (defaults to `DEFAULT_DESKTOP_BUTTONS`) and D-pad via `DEFAULT_DESKTOP_DPAD`.
  - **Per-button `_pressedButtons` tracking (`Set`):** Tracks which mapped buttons are currently pressed before updating `_heldKeyCounts`. Duplicate press events for an already-held button are ignored (never double-incrementing key refcounts), and stray release events for buttons not in `_pressedButtons` are ignored (never prematurely releasing a shared modifier held by another chord). Cleared in `releaseAll()` and `reset()`.
  - **Reference-counted key holds (`_heldKeyCounts`):** Pressing a chord increments each key's refcount and emits `'key-down'` only on `0 → 1`; releasing decrements in reverse chord order and emits `'key-up'` only on `1 → 0`. Overlapping chords sharing a modifier (e.g., `<Super>d` + `<Super>Tab`) never release `Super_L` early.
  - **D-pad pause coherence:** Tracks `_dpadPressed` even while paused so releasing a D-pad direction during pause cannot leave it stuck on resume.
  - **Right-stick vertical scroll (`DEFAULT_SCROLL_CONFIG`):** Triggers at `|y| > 0.50` (`y < -0.50` `'up'`, `y > 0.50` `'down'`), emits immediately and repeats every `100 ms` with `_scrollSessionId` protection.

### 1.8 `TypedOutputBuffer`, `CompositionBuffer` & `formatCompositionWindow`

| Dimension | `TypedOutputBuffer` (`src/core/typedBuffer.js`) | `CompositionBuffer` (`src/core/compositionBuffer.js`) |
| --- | --- | --- |
| Used in | **Input Live** preview bar (`show-typed-output`) | **Input Grab and Replay** local editing session |
| Capacity (`maxLength`) | `200` Unicode code points | `2000` Unicode code points |
| Overflow behavior | Rolling window — drops oldest code points from front | Hard cap — rejects excess characters so existing text is never silently truncated |
| Cursor / editing | Append-only + `BackSpace` pop from end | Full cursor (`moveLeft`, `moveRight`, `moveStart`, `moveEnd`, `insertText`, `insertTab`, `backspace`, `deleteForward`, `deleteWordBackward`) |
| Whitespace glyphs | `space → ' '`, `Return → '↵'`, `Tab → '⇥'` | Stores raw Unicode (`'\t'` kept literally; `getDisplayParts()` renders tabs as `'⇥'` split into `{ before, after }`) |
| Privacy | Cleared on close, hide, disable, or restricted mode; never records when `Ctrl`/`Alt`/`Win` is held | Cleared immediately on commit, cancel, close, disconnect, or restricted mode |

`src/core/compositionBuffer.js` also exports:
- `INPUT_DELIVERY_MODES` (`['live', 'grab-and-replay', 'auto-steam']`), `INPUT_DELIVERY_MODE_META`, and `normalizeInputDeliveryMode()`.
- **`formatCompositionWindow(before, after, maxVisibleChars = DEFAULT_MAX_COMPOSITION_VISIBLE_CHARS)`** (`DEFAULT_MAX_COMPOSITION_VISIBLE_CHARS = 42`): pure-JS Unicode code-point windowing around the `│` caret (adding leading/trailing `…` as needed so the caret remains visible at any cursor position in a long buffer), shared by `WheelOverlay` and unit tests.

### 1.9 Delivery Session Strategies (`src/core/deliverySessions.js`)

OSK input handling is cleanly separated into two pure-JS strategy classes implementing a uniform session interface (`mode`, `handleModifier`, `handleSymbol`, `handleButton`, `handleDpad`, `reset`):

- **`LiveDeliverySession` (`mode === 'live'`):**
  - `handleModifier(payload)`: forwards modifier transitions or flag maps directly to `emitter.setModifierPressed()`.
  - `handleSymbol({ layer1, layer2, modifiers })`: queries `keymap.resolveSymbol(layer1, layer2, mods)`, emits via `emitter.emitChar(entry.emitChar, { exactUnshifted })`, records into `TypedOutputBuffer` (when unrestricted, `show-typed-output` enabled, and `!keymap.isNonShiftModifierActive(mods)`), and flashes the overlay wedge.
  - `handleButton({ button, layer1, modifiers })`: resolves `keymap.getButtonBinding(button, layer1, mods)`, emits char or named key with `exactUnshifted`, updates `TypedOutputBuffer`, and flashes the button.
  - `handleDpad({ keyName })`: emits the arrow key via `emitter.emitNamedKey(keyName)` and flashes the action.
  - `reset()`: clears `TypedOutputBuffer` and resets overlay typed text to `''`.
- **`GrabCompositionSession` (`mode === 'grab'`):**
  - Owns a `CompositionBuffer` (or injected buffer).
  - `handleModifier()`: intentional no-op — grabbed sessions never emit live modifier keypresses to clients.
  - `handleSymbol({ layer1, layer2, modifiers })`: ignores symbols when `keymap.isNonShiftModifierActive(mods)` is `true`; otherwise inserts `entry.emitChar` into `CompositionBuffer`, calls `syncDisplay()`, and flashes the wedge.
  - `handleButton({ button, layer1, modifiers })`:
    - When `control` alone + `BackSpace`: calls `deleteWordBackward()`, syncs display, and flashes `'⌫ word'`. Any other non-shift modifier chord is ignored.
    - Character bindings: `insertText(binding.emitChar)`.
    - Named keys: `space` → `insertChar(' ')`, `Tab` → `insertTab()`, `BackSpace` → `backspace()`, `Delete` → `deleteForward()`, `Return` → `onCommit('commit-enter')`, `Escape` → `onCommit('cancel')`.
  - `handleDpad({ keyName, modifiers })`: ignored under non-shift modifiers; maps `Left` → `moveLeft()`, `Right` → `moveRight()`, `Up` → `moveStart()`, `Down` → `moveEnd()`, then syncs display and flashes the action.
  - Exposes `getText()`, `getDisplayParts()`, `syncDisplay()`, `clear()`, and `reset()`.

---

## 2. `InputCoordinator` Routing & State Machine (`src/core/inputCoordinator.js`)

`InputCoordinator` is the pure-JS brain wired by `extension.js`. It owns `ActivationController`, `GlobalHotkeyTracker`, `DesktopKeysController`, `TypedOutputBuffer`, `LiveDeliverySession`, and `GrabCompositionSession`, and coordinates `Keymap`, `WheelOverlay`, `FocusGrabController`, `ClutterKeyboardEmitter`, and `ClutterPointerEmitter`.

### 2.1 Event Routing Pipeline

```mermaid
flowchart TD
    BTN["Gamepad Input Event\nButton / Stick"] --> ACTDEV["_activateDevice(deviceId)"]
    ACTDEV --> HOTKEY{"GlobalHotkeyTracker\nGuide + A?"}
    HOTKEY -->|"toggleOverlay"| TOGGLE["toggleOverlay\n(commit: true)"]
    HOTKEY -->|"consumed"| STOP["Stop"]
    HOTKEY -->|"not consumed"| VIS{"Overlay Visible?"}
    VIS -->|"No"| DK["DesktopKeysController\nGlobal Keys & Scroll"]
    VIS -->|"Yes"| ACT["ActivationController\nTwo-Wheel OSK"]
    ACT --> SESS{"_activeSession"}
    SESS -->|"LiveDeliverySession"| LIVE["ClutterKeyboardEmitter\n+ TypedOutputBuffer"]
    SESS -->|"GrabCompositionSession"| GRAB["CompositionBuffer\n+ WheelOverlay Preview"]

    classDef input fill:#e0f2fe,stroke:#0284c7,stroke-width:1.5px,color:#0c4a6e
    classDef core fill:#ede9fe,stroke:#7c3aed,stroke-width:1.5px,color:#3b0764
    classDef output fill:#ffedd5,stroke:#ea580c,stroke-width:1.5px,color:#7c2d12
    classDef ui fill:#dcfce7,stroke:#16a34a,stroke-width:1.5px,color:#14532d
    classDef muted fill:#f3f4f6,stroke:#6b7280,stroke-width:1.5px,color:#1f2328

    class BTN input
    class ACTDEV,HOTKEY,TOGGLE,VIS,DK,ACT,SESS core
    class LIVE output
    class GRAB ui
    class STOP muted
```

### 2.2 Global Keys Pause Arbitration

`syncDesktopKeysPause()` computes a single boolean truth table:

```js
paused =
    this._restricted ||
    (this._overlay?.isVisible() ?? false) ||
    Boolean(this._focusGrab?.isReplaying?.()) ||
    !this._desktopKeysEnabled ||
    (this._disableDesktopKeysOnSteam && this._steamRunning);
```

Including `isReplaying()` guarantees Global Keys remain paused throughout the post-close focus-wait, settle delay, and paced keystroke replay, and resume cleanly when `KeystrokeReplayer`'s `onFinished` callback re-runs `syncDesktopKeysPause()`.

### 2.3 Live vs. Grab & Replay Session State Machine

1. **Mode Resolution (`_resolveDeliveryMode()`):**
   - If `_restricted` or `!_hasConnectedDevices` → always `'live'`.
   - If `_inputDeliveryMode === 'grab-and-replay'` → `'grab'`.
   - If `_inputDeliveryMode === 'auto-steam'` → `_steamRunning ? 'grab' : 'live'`.
   - Otherwise (`'live'`) → `'live'`.
2. **Opening (`_openOverlay()`):**
   - Resets `DesktopKeysController` and shows the overlay (bailing out if `!this._overlay.isVisible()`).
   - If desired mode is `'grab'`, invokes `this._focusGrab?.acquire()` directly (allowing `FocusGrabController` to preserve any in-flight XWayland `pendingTarget` before cancelling replay); if acquisition fails or mode is `'live'`, calls `this._focusGrab?.cancelReplay()`.
   - When grabbed: selects `this._activeSession = this._grabSession`, resets the composition buffer, enables composition mode on the overlay, and syncs composition display. Otherwise selects `this._activeSession = this._liveSession` and disables composition mode.
   - Resets `ActivationController`, syncs `Keymap` modifiers, resets `_liveSession`, pauses Global Keys, and emits `'overlay-toggled'` `{ visible: true }`.
3. **Active Input Delegation:**
   - `_handleModifierChanged(payload)` syncs `this._keymap.setModifiers(payload.modifiers)` and delegates to `this._activeSession.handleModifier(payload)`.
   - `_handleWheelActivate`, `_handleButtonActivate`, and `_handleDpadActivate` pass explicit modifier snapshots from `this._activation.getState().modifiers` into `this._activeSession.handleSymbol / handleButton / handleDpad`.
4. **Closing (`_closeOverlay(commitMode)` — strict ordering invariant):**
   - Snapshots replay payload when `this._activeSession.mode === 'grab'` (`'commit'` → `{ text, trailingReturn: false }`, `'commit-enter'` → `{ text, trailingReturn: true }`, `'cancel'` → `null`).
   - Calls `this._activation.reset()` **before** switching `_activeSession` back to `_liveSession`, guaranteeing grabbed sessions never emit stray modifier releases to `ClutterKeyboardEmitter`.
   - Clears `_grabSession`, restores `_activeSession = this._liveSession`, disables composition mode on the overlay, and resets `_liveSession`.
   - Calls `this._focusGrab?.releaseAndReplay(replayPayload)` **before** `this._overlay.hide()` so `Main.popModal()` always runs while the overlay actor is still mapped.
   - Hides overlay, resets `DesktopKeysController`, recomputes `syncDesktopKeysPause()`, and emits `'overlay-toggled'` `{ visible: false }`.
