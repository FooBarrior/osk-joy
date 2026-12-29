# Input Backends & Upstream `libmanette` Research

This document covers the abstract gamepad backend interface, the active pure-GJS `/dev/input/js*` backend (`JoydevBackend` + `joydevSysfs.js`), the preserved `backends/manetteBackend.js` fallback kept outside `src/`, and the verified root-cause analysis of upstream `libmanette 0.2.13` disconnect bugs that motivated moving to `JoydevBackend`.

---

## 1. Abstract `GamepadBackend` Contract (`src/input/gamepadBackend.js`)

`GamepadBackend` extends `EventEmitter` (`src/core/eventEmitter.js`) and defines a backend-agnostic contract so the extension can swap input implementations without touching `InputCoordinator` or UI code.

### 1.1 Interface Methods

| Method | Signature | Semantics |
| --- | --- | --- |
| `start()` | `async start() -> Promise<void>` | Starts device monitoring and input delivery; resolves cleanly even if backend is unavailable. |
| `stop()` | `stop() -> void` | Strictly synchronous teardown: removes all watches, timers, monitors, and device listeners. |
| `getDevices()` | `getDevices() -> Array<{ id, name, hasSticks }>` | Returns metadata snapshots for currently connected qualified devices. |
| `isAvailable()` | `isAvailable() -> boolean` | Whether the backend initialized successfully on this host. |
| `getAvailabilityReason()` | `getAvailabilityReason() -> string \| null` | Human-readable failure reason when unavailable, or `null`. |

### 1.2 Event Contract

| Event | Payload | Notes |
| --- | --- | --- |
| `'connected'` | `{ id: string, name: string }` | Emitted after a qualified device is opened and watched. |
| `'disconnected'` | `{ id: string, name: string }` | Emitted on hot-unplug, EOF/HUP, or stream error (not emitted during `stop()`). |
| `'stick'` | `{ deviceId: string, stick: 'left' \| 'right', x: number, y: number }` | Normalized axes in `[-1, 1]` (`+x` right, `+y` down). |
| `'button'` | `{ deviceId: string, code: number, name: string \| null, pressed: boolean }` | Deduplicated button transitions mapped via `MANETTE_BUTTON_NAMES`. |
| `'availability-changed'` | `{ available: boolean, reason: string \| null }` | Emitted only when availability or reason changes. |

### 1.3 Standard Linux Evdev Button Mapping (`MANETTE_BUTTON_NAMES`)

| Evdev Code | Logical Name | Evdev Code | Logical Name |
| --- | --- | --- | --- |
| `0x130` (`BTN_SOUTH`) | `'a'` | `0x13a` (`BTN_SELECT`) | `'select'` |
| `0x131` (`BTN_EAST`) | `'b'` | `0x13b` (`BTN_START`) | `'start'` |
| `0x133` (`BTN_NORTH`) | `'y'` | `0x13c` (`BTN_MODE`) | `'guide'` |
| `0x134` (`BTN_WEST`) | `'x'` | `0x13d` (`BTN_THUMBL`) | `'l3'` |
| `0x136` (`BTN_TL`) | `'l1'` | `0x13e` (`BTN_THUMBR`) | `'r3'` |
| `0x137` (`BTN_TR`) | `'r1'` | `0x220` (`BTN_DPAD_UP`) | `'dpup'` |
| `0x138` (`BTN_TL2`) | `'l2'` | `0x221` (`BTN_DPAD_DOWN`) | `'dpdown'` |
| `0x139` (`BTN_TR2`) | `'r2'` | `0x222` (`BTN_DPAD_LEFT`) | `'dpleft'` |
| | | `0x223` (`BTN_DPAD_RIGHT`) | `'dpright'` |

---

## 2. Active Backend: `JoydevBackend` (`src/input/joydevBackend.js` & `src/input/joydevSysfs.js`)

The active joydev stack is split cleanly into two focused modules:

- **`src/input/joydevSysfs.js`:** Sysfs/modalias capability parsing (`detectKernelWordBits`, `parseSysfsBitmask`, `parseModaliasCapabilities`), device qualification (`qualifyDeviceCapabilities`, `inspectSysfsDevice`), kernel-identical `axmap`/`btnmap` construction (`buildJoydevMaps`), and 8-byte `struct js_event` decoding (`parseJsEventFrame`).
- **`src/input/joydevBackend.js`:** Re-exports the sysfs/framing helpers and implements `JoydevBackend` — direct in-process non-blocking reads on `/dev/input/js*` with `Gio.FileMonitor` hotplugging, per-axis trigger init baselines, and stale-entry identity guards.

It requires zero third-party typelibs (`Manette-0.2` is not required at runtime) and zero helper subprocesses.

### 2.1 Sysfs Qualification Rules (`inspectSysfsDevice` & `qualifyDeviceCapabilities`)

Before opening `/dev/input/jsN`, `inspectSysfsDevice()` inspects `/sys/class/input/jsN/device/` and rejects non-gamepad input nodes:

| Rule | Check | What It Filters Out |
| --- | --- | --- |
| Disallowed `properties` | `(properties & DISALLOWED_INPUT_PROPS) !== 0`, where `DISALLOWED_INPUT_PROPS = 0x47` (`INPUT_PROP_POINTER=0x01 \| DIRECT=0x02 \| BUTTONPAD=0x04 \| ACCELEROMETER=0x40`) | DualSense Motion Sensors (`js1`, `0x40`), DualSense Touchpad (`0x01 \| 0x04`), touchscreens (`0x02`), mice/trackpads |
| `EV_KEY` required | `ev.has(0x01)` | Pure accelerometer / sensor / axis-only devices |
| Reject digitizers | Any bit set in `BTN_DIGI_MIN..BTN_DIGI_MAX` (`0x140..0x14f`, including `BTN_TOUCH = 0x14a`) | Touchpads, pens, styluses, digitizer tablets |
| Require gamepad buttons | At least one bit set in `BTN_GAMEPAD_MIN..BTN_GAMEPAD_MAX` (`0x130..0x13e`) | Steam `libextest.so` `'extest fake device'` (`js2`, virtual mouse/keyboard), generic keyboards/mice |
| Stick capability flag | `hasSticks = abs.has(ABS_X) && abs.has(ABS_Y)` | Used by `extension.js` `_syncBackendStatus()` to prefer stick-capable gamepads when displaying status |

### 2.2 `modalias` & 32/64-bit `BigInt` Sysfs Capability Parsing

`inspectSysfsDevice()` parses device capabilities in two tiers:

1. **Primary — `device/modalias` (`parseModaliasCapabilities`):** Parses `input:...-e...k...r...a...m...l...s...f...w` into `ev`, `key`, and `abs` sets. Because `e`, `a`, and `f` are also valid hex digits, the parser tracks `MODALIAS_TAG_ORDER` (`['e', 'k', 'r', 'a', 'm', 'l', 's', 'f', 'w']`), boundary state (`atBoundary`), and section order (`isStartE`, `isAbsTag`, `isFfTag`) so hex codes like `a` or `f` inside `k` or `e` lists are never mistaken for section headers.
2. **Fallback — `device/capabilities/{ev,key,abs}` (`parseSysfsBitmask`):** If `modalias` is absent or malformed, parses space-separated MSB-first kernel `unsigned long` hex bitmasks using `BigInt` (avoiding JS 32-bit bitwise truncation). Word width (`32` or `64`) is auto-detected by `detectKernelWordBits()`:
   - Explicit override if provided (`32` or `64`),
   - Any hex word with `length > 8` implies `64`,
   - `/proc/sys/kernel/arch` matched against `ARCH_64_RE` / `ARCH_32_RE`,
   - Fallback to `GLib.SIZEOF_LONG * 8`.

### 2.3 Kernel-Identical `axmap` / `btnmap`, Per-Axis `triggerRest` Baseline & DirectInput Fallback

Linux `drivers/input/joydev.c` assigns sequential `js_event.number` indices based on capability bit order. `buildJoydevMaps(keySet, absSet)` (`src/input/joydevSysfs.js`) reproduces the exact kernel order:

- **`axmap`:** All supported `EV_ABS` codes in `0..63` in ascending numeric order.
- **`btnmap`:** All supported `EV_KEY` codes in `0x120..0x2ff` in ascending order, followed by `0x100..0x11f` in ascending order.
- **Stick mapping:** `ABS_X (0x00)`/`ABS_Y (0x01)` → `'left'`; `ABS_RX (0x03)`/`ABS_RY (0x04)` → `'right'`. Values normalize via `clampStickAxis(v) = clamp(-1, 1, v / 32767)`.
- **Generic DirectInput right-stick fallback:** When `!absSet.has(ABS_RX) && !absSet.has(ABS_RY) && absSet.has(ABS_Z) && absSet.has(ABS_RZ)`, `ABS_Z (0x02)` and `ABS_RZ (0x05)` map to `'right'` stick (`rightx`/`righty`) instead of triggers.
- **Digital vs. analog trigger deduplication, `triggerRest` init baseline & hysteresis:**
  - If `btnmap` already contains digital `BTN_TL2 (0x138)` or `BTN_TR2 (0x139)` (as on DualSense / DualShock 4), analog trigger axes (`ABS_Z`/`ABS_BRAKE (0x0a)`, `ABS_RZ`/`ABS_GAS (0x09)`) are omitted from `triggerAxes` to prevent duplicate trigger events.
  - Otherwise, `_handleTriggerAxis()` records a **per-axis `entry.triggerRest` baseline** (`Map<absCode, 0 | -32767>`) when `frame.isInit` is `true`:
    - If the initial value lies within `[-TRIGGER_INIT_CENTER_TOLERANCE, +TRIGGER_INIT_CENTER_TOLERANCE]` (`±1000`), `rest = 0` and values normalize via `clamp(0, 1, value / 32767)` (supporting `[0, 32767]` half-range trigger drivers).
    - Otherwise (or if no init frame arrived), `rest = -AXIS_MAX` (`-32767`) and values normalize via `clamp(0, 1, (value + 32767) / 65534)` (supporting standard `[-32767, 32767]` full-range trigger drivers).
  - Normalized trigger values drive `BTN_TL2`/`BTN_TR2` through Schmitt-trigger hysteresis (`TRIGGER_PRESS_THRESHOLD = 0.15`, `TRIGGER_RELEASE_THRESHOLD = 0.05`) tracked per trigger in `entry.activeTriggerAxes`. `entry.triggerRest` is cleared on device removal.
- **D-pad hat axes:** `ABS_HAT0X (0x10)` → `0x222`/`0x223` (`dpleft`/`dpright`), `ABS_HAT0Y (0x11)` → `0x220`/`0x221` (`dpup`/`dpdown`). On direct `-1 ↔ +1` flips, the previous direction is released before pressing the new direction.

### 2.4 Wire Framing & Silent `JS_EVENT_INIT` Sync

Each `/dev/input/js*` read produces a stream of 8-byte little-endian `struct js_event` records (`JS_EVENT_SIZE = 8`):

```text
Offset  Size  Type    Field
0       4     uint32  time     (kernel timestamp, ms)
4       2     int16   value    (button 0/1 or axis -32767..32767)
6       1     uint8   type     (JS_EVENT_BUTTON=0x01 | JS_EVENT_AXIS=0x02 | JS_EVENT_INIT=0x80)
7       1     uint8   number   (index into btnmap[] or axmap[])
```

- `_processBytes()` prepends any partial `entry.remainder` bytes from the prior chunk, parses complete 8-byte frames with `parseJsEventFrame()`, and retains trailing bytes `< 8` in `entry.remainder`.
- When `frame.isInit` (`rawType & JS_EVENT_INIT !== 0`) is set, `_dispatchFrame()` updates internal `axes`, `hatX`/`hatY`, `triggerRest`, `activeTriggerAxes`, and `pressedButtons` state **without emitting** (`emit = false`). Initial kernel state dumps on device open never cause synthetic keypresses.

### 2.5 Verified GJS 1.90.2 Non-Blocking I/O Pitfall & Stale-Entry Guards

During development on GNOME Shell 51 / GJS 1.90.2, we verified a critical GIO pitfall:

> **Pitfall:** `GioUnix.InputStream.read_bytes()` calls `g_poll()` internally waiting for readability **even when `O_NONBLOCK` is set on the file descriptor**. Draining a `js*` fd inside a `GLib` watch callback using `GioUnix.InputStream` blocks the GNOME Shell compositor thread once the kernel queue empties.

`JoydevBackend` avoids this completely:

1. Opens `/dev/input/jsN` via `Gio.File.new_for_path(devPath).read(null)` → returns a `GLocalFileInputStream` (opened with `O_CLOEXEC`), whose `read_bytes()` issues a direct `read(2)` syscall and raises `Gio.IOErrorEnum.WOULD_BLOCK` on `EAGAIN`/`EWOULDBLOCK`.
2. Sets `O_NONBLOCK` via `GLibUnix.set_fd_nonblocking(fd, true)`.
3. Attaches a single `GLibUnix.fd_add_full(GLib.PRIORITY_DEFAULT, fd, IN | ERR | HUP | NVAL, cb)` watch.
4. **Stale-entry identity guard (`this._devices.get(entry.devPath) === entry`):** Verified at the start of `_onFdEvent()`, on every chunk iteration of the `read_bytes(512, null)` drain loop, before disconnect removal in `_onFdEvent()`, and before each decoded frame in `_processBytes()`. If a device disconnects and another device immediately reuses `/dev/input/jsN`, a stale fd callback can never mutate or remove the replacement entry.
5. Inside `_onFdEvent()`:
   - On `IN`: drains `entry.stream.read_bytes(512, null)` until `WOULD_BLOCK`, ensuring all trailing bytes are read even when `IN | HUP` arrive in the same poll wakeup.
   - On `size === 0` (EOF), non-`WOULD_BLOCK` error, or `ERR | HUP | NVAL`: synchronously calls `_removeDevice(devPath, true)` (which removes `watchId`, closes `stream`, clears `pressedButtons`/`triggerRest`/`activeTriggerAxes`/`remainder`, and emits `'disconnected'`) and returns `GLib.SOURCE_REMOVE`.

### 2.6 Hotplug & Non-Burning `ATTRIBUTE_CHANGED` Permission Retry Schedule

`JoydevBackend` watches `/dev/input` via `Gio.File.monitor_directory(Gio.FileMonitorFlags.NONE, null)` filtering `/^js\d+$/`:

- `CREATED`: calls `_probeAndOpen(jsName, 'created')`, resetting retry state before probing sysfs and opening the device.
- `ATTRIBUTE_CHANGED`: calls `_probeAndOpen(jsName, 'attribute')` if not yet open (fires immediately when `systemd-logind` / `udev` applies `uaccess` ACLs).
- `DELETED`: cancels any pending retry timer and synchronously removes the device (`emitDisconnected = true`).
- **Non-burning `PERMISSION_DENIED` retry schedule (`RETRY_DELAYS_MS = [100, 300, 1000]` ms):**
  - Because `/dev/input/jsN` nodes can appear briefly before `udev` grants user read ACLs, `Gio.IOErrorEnum.PERMISSION_DENIED` schedules bounded retries at `100 ms`, `300 ms`, and `1000 ms`.
  - When `mode === 'attribute'` fails with `PERMISSION_DENIED` while a retry timer is **already pending** (`this._retryTimers.has(jsName)`), `_probeAndOpen()` does **not** advance `_retryAttempts` or reschedule — preventing bursts of `udev` `ATTRIBUTE_CHANGED` events from burning through the 3-attempt retry budget before ACLs settle.

---

## 3. Preserved Fallback: `backends/manetteBackend.js` & Upstream `libmanette 0.2.13` Research

`backends/manetteBackend.js` implements `GamepadBackend` over dynamic `import('gi://Manette?version=0.2')`. It guards async startup races with `_startGeneration`, reads every `Manette.Event` (`get_absolute`, `get_button`, `get_hat`) strictly synchronously inside signal callbacks, deduplicates analog trigger/button transitions, and disconnects all monitor and device signals synchronously in `stop()`.

It was moved out of `src/input/` into top-level `backends/` so `make pack` (`--extra-source=src`) **never ships dead code** in the EGO extension bundle while keeping the fallback implementation in-tree for future re-adoption.

### 3.1 Verified Upstream Root-Cause Findings

Direct binary and source investigation of:
- `/usr/lib/libmanette-0.2.so.0` (`libmanette 0.2.13-2`)
- `/usr/lib/libevdev.so.2` (`libevdev 1.14.0-1`)
- `/usr/lib/libglib-2.0.so.0`
- Upstream `GNOME/libmanette` `main` (`df135be4`)

revealed **two independent upstream bugs** that make `libmanette 0.2.13` unsafe in-process inside GNOME Shell on controller unplug:

#### Bug A — Infinite C Busy-Loop Deadlock on Unplug Before `GUdev` `"remove"`

1. `manette_evdev_backend_initialize()` attaches the evdev fd watch with **`G_IO_IN` only**, omitting `G_IO_ERR | G_IO_HUP`.
2. When a controller disconnects (USB unplug or Bluetooth drop), the kernel marks the fd with `POLLERR | POLLHUP`.
3. `poll_events()` loops `while (libevdev_has_event_pending(dev))`, calls `libevdev_next_event()`, ignores `-ENODEV` (`-19`), and returns `G_SOURCE_CONTINUE` (`TRUE`).
4. Inside `libevdev 1.14.0`, `libevdev_has_event_pending()` executes `poll(&fds, 1, 0)` and returns `1` whenever `poll()` returns `> 0` — **without checking `revents & POLLIN`**! Because `POLLERR | POLLHUP` causes `poll()` to immediately return `1`, `while (libevdev_has_event_pending())` spins forever inside C code, deadlocking the GLib main loop before `GUdev`'s `"remove"` uevent can ever dispatch.

#### Bug B — Unclosed FD / Unremoved `GSource` + 100% CPU `g_poll()` Spin Under GJS GC

1. Even when `GUdev` `"remove"` does run, `remove_device()` **never calls `close(fd)` or `g_source_remove()`**; those only run in `manette_evdev_backend_finalize()`.
2. Under GJS, `g_object_add_toggle_ref()` keeps the disconnected `ManetteDevice` alive until SpiderMonkey garbage collection runs.
3. Because the leaked `GSource` remains attached to the GLib main context watching `G_IO_IN` (`0x1`) on a dead fd returning `POLLERR | POLLHUP` (`0x18`), `g_poll()` wakes immediately on every iteration, `g_io_watch_funcs.check` evaluates `0x18 & 0x1 == 0` (not dispatched), and the main loop spins at **~186,000 `g_poll()` iterations/sec** with zero JS allocation pressure to ever trigger GC.

### 3.2 Why Out-of-Process `libmanette` Was Evaluated and Deferred

Spawning a helper subprocess around `libmanette` was evaluated and intentionally rejected:

- **Bug A still deadlocks the helper worker** on normal controller unplugs, turning everyday disconnects into hung-worker watchdog timeouts and `SIGKILL`s.
- Adds IPC framing, crash/restart state recovery, and process-lifecycle complexity that `JoydevBackend` eliminates completely.
- `JoydevBackend` runs cleanly in-process with zero external dependencies, deterministic `O_NONBLOCK` `GLocalFileInputStream` reads, and synchronous disconnect cleanup.

`backends/manetteBackend.js` remains cleanly in-tree behind the `GamepadBackend` abstraction so moving it back into `src/input/` is trivial once upstream `libmanette` fixes both Bug A and Bug B.
