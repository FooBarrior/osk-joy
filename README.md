# Joystick Superpower

![Joystick Superpower overlay in action](assets/screenshot.jpg)

Control your computer with a gamepad — all the way through.

- **Two-wheel radial input method** — hold the left stick to choose a section and flick the right stick to type.
- **Nearly full keyboard coverage** — supports almost every key a normal keyboard has, including modifiers, punctuation, and navigation.
- **Steam and games compatibility layer** — isolates input while Steam or games are running so typing stays clean.
- **Configurable global controls** — customize gamepad actions to control your desktop even when the keyboard overlay is hidden.
- **Pure GNOME Shell extension** — lightweight native GJS implementation with no external daemons or extra runtime dependencies.

## Architecture

For architecture details, design decisions, and technical notes, see [ARCHITECTURE.md](ARCHITECTURE.md) and the [architecture/](architecture/) directory.

## Testing, Packaging & Manual Installation

### Prerequisites

- GNOME Shell `51` (`gjs` 1.90+)
- Linux kernel joystick device interface (`/dev/input/js*` and `/sys/class/input/js*` read access)
- `glib-compile-schemas` and `unzip`

### Run Unit Tests

```sh
make test
```

### Compile Schemas & Build Extension Bundle

```sh
make schemas
make pack
```

`make pack` creates `dist/osk-joy@example.org.shell-extension.zip` containing `extension.js`, `prefs.js`, `metadata.json`, `stylesheet.css`, `LICENSE`, `src/`, and `schemas/org.gnome.shell.extensions.osk-joy.gschema.xml`.

### Manual Install & Enable

```sh
make install
gnome-extensions enable osk-joy@example.org
```

On Wayland, log out and log back in (or restart your GNOME Shell session) if the newly installed extension is not discovered immediately, then enable it with `gnome-extensions enable osk-joy@example.org`.

To also install or remove system-wide login-screen (GDM) support:

```sh
sudo make install-gdm
sudo make uninstall-gdm
```

## License

Licensed under the GNU General Public License v3.0 or later (`GPL-3.0-or-later`). See [LICENSE](LICENSE) for the full text.
