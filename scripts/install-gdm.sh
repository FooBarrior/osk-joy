#!/usr/bin/env bash
set -euo pipefail

UUID="osk-joy@example.org"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd -- "${SCRIPT_DIR}/.." && pwd)"
EXT_DIR="/usr/share/gnome-shell/extensions/${UUID}"
DCONF_PROFILE="/etc/dconf/profile/gdm"
DCONF_DB_DIR="/etc/dconf/db/gdm.d"
DCONF_DB_FILE="/etc/dconf/db/gdm"
DCONF_RULE="${DCONF_DB_DIR}/99-osk-joy"
LEGACY_DCONF_RULE="${DCONF_DB_DIR}/00-osk-joy"

usage() {
    echo "Usage: $0 {install|uninstall}" >&2
    exit 1
}

require_root() {
    local action="$1"
    if [[ "$(id -u)" -ne 0 ]]; then
        echo "Error: root privileges are required for GDM ${action}. Run: sudo make ${action}-gdm" >&2
        exit 1
    fi
}

install_gdm() {
    require_root "install"

    local required_file
    for required_file in extension.js metadata.json stylesheet.css prefs.js; do
        if [[ ! -f "${PROJECT_DIR}/${required_file}" ]]; then
            echo "Error: missing required file: ${PROJECT_DIR}/${required_file}" >&2
            exit 1
        fi
    done

    local required_dir
    for required_dir in src schemas; do
        if [[ ! -d "${PROJECT_DIR}/${required_dir}" ]]; then
            echo "Error: missing required directory: ${PROJECT_DIR}/${required_dir}" >&2
            exit 1
        fi
    done

    rm -rf "${EXT_DIR}"
    install -d -m 0755 "${EXT_DIR}"
    install -m 0644 \
        "${PROJECT_DIR}/extension.js" \
        "${PROJECT_DIR}/stylesheet.css" \
        "${PROJECT_DIR}/prefs.js" \
        "${EXT_DIR}/"
    cp -r "${PROJECT_DIR}/src" "${EXT_DIR}/"
    cp -r "${PROJECT_DIR}/schemas" "${EXT_DIR}/"

    glib-compile-schemas --strict "${EXT_DIR}/schemas"

    python3 - "${PROJECT_DIR}/metadata.json" "${EXT_DIR}/metadata.json" <<'PY'
import json
import sys

src_path, dst_path = sys.argv[1], sys.argv[2]
with open(src_path, 'r', encoding='utf-8') as f:
    meta = json.load(f)

modes = meta.get('session-modes', [])
if not isinstance(modes, list):
    modes = []
if 'gdm' not in modes:
    modes.append('gdm')
meta['session-modes'] = modes

with open(dst_path, 'w', encoding='utf-8') as f:
    json.dump(meta, f, indent=2)
    f.write('\n')
PY

    chmod -R a+rX "${EXT_DIR}"

    install -d -m 0755 "$(dirname "${DCONF_PROFILE}")"
    python3 - "${DCONF_PROFILE}" <<'PY'
import os
import sys

profile_path = sys.argv[1]
marker_line = '# created-by: osk-joy'
user_line = 'user-db:user'
sys_line = 'system-db:gdm'
file_line = 'file-db:/usr/share/gdm/greeter-dconf-defaults'

existed = os.path.exists(profile_path)
if existed:
    with open(profile_path, 'r', encoding='utf-8') as f:
        lines = [line.rstrip('\r\n') for line in f if line.strip()]
else:
    lines = [marker_line, user_line, sys_line, file_line]

if user_line not in lines:
    insert_idx = 1 if lines and lines[0].strip() == marker_line else 0
    lines.insert(insert_idx, user_line)
if sys_line not in lines:
    if file_line in lines:
        lines.insert(lines.index(file_line), sys_line)
    else:
        lines.append(sys_line)
if file_line not in lines:
    lines.append(file_line)

with open(profile_path, 'w', encoding='utf-8') as f:
    f.write('\n'.join(lines) + '\n')
PY
    chmod 0644 "${DCONF_PROFILE}"

    install -d -m 0755 "${DCONF_DB_DIR}"
    python3 - "${DCONF_DB_DIR}" "${DCONF_RULE}" "${DCONF_PROFILE}" "${UUID}" <<'PY'
import ast
import configparser
import os
import shutil
import subprocess
import sys
import tempfile

db_dir, rule_path, profile_path, uuid = sys.argv[1:5]
rule_name = os.path.basename(rule_path)
ignored_rules = {rule_name, '00-osk-joy'}


def parse_str_list(raw):
    text = (raw or '').strip()
    if text.startswith('@as '):
        text = text[4:].strip()
    if not text:
        return []
    try:
        parsed = ast.literal_eval(text)
    except (SyntaxError, ValueError):
        return []
    if not isinstance(parsed, (list, tuple)):
        return []
    return [item for item in parsed if isinstance(item, str) and item]


def read_from_dconf_dir():
    found = None
    if not os.path.isdir(db_dir):
        return None
    for entry in sorted(os.listdir(db_dir)):
        if entry in ignored_rules or entry.startswith('.'):
            continue
        full_path = os.path.join(db_dir, entry)
        if not os.path.isfile(full_path):
            continue
        cp = configparser.ConfigParser(interpolation=None, strict=False)
        cp.optionxform = str
        try:
            cp.read(full_path, encoding='utf-8')
        except (configparser.Error, OSError):
            continue
        if cp.has_option('org/gnome/shell', 'enabled-extensions'):
            found = parse_str_list(cp.get('org/gnome/shell', 'enabled-extensions'))
    return found


def read_from_gdm_defaults():
    if not shutil.which('dconf'):
        return []
    greeter_defaults = '/usr/share/gdm/greeter-dconf-defaults'
    if os.path.isfile(greeter_defaults):
        tmp_path = None
        try:
            with tempfile.NamedTemporaryFile('w', encoding='utf-8', delete=False) as tf:
                tf.write(f'file-db:{greeter_defaults}\n')
                tmp_path = tf.name
            env = dict(os.environ, DCONF_PROFILE=tmp_path)
            res = subprocess.run(
                ['dconf', 'read', '/org/gnome/shell/enabled-extensions'],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            if res.returncode == 0 and res.stdout.strip():
                return parse_str_list(res.stdout)
        except OSError:
            pass
        finally:
            if tmp_path and os.path.exists(tmp_path):
                os.unlink(tmp_path)

    if os.path.isfile(profile_path):
        try:
            env = dict(os.environ, DCONF_PROFILE=profile_path)
            res = subprocess.run(
                ['dconf', 'read', '/org/gnome/shell/enabled-extensions'],
                env=env,
                capture_output=True,
                text=True,
                check=False,
            )
            if res.returncode == 0 and res.stdout.strip():
                return parse_str_list(res.stdout)
        except OSError:
            pass
    return []


existing = read_from_dconf_dir()
if existing is None:
    existing = read_from_gdm_defaults()

merged = []
for ext in existing:
    if ext not in merged:
        merged.append(ext)
if uuid not in merged:
    merged.append(uuid)

formatted = '[' + ', '.join("'" + ext.replace('\\', '\\\\').replace("'", "\\'") + "'" for ext in merged) + ']'
with open(rule_path, 'w', encoding='utf-8') as f:
    f.write('[org/gnome/shell]\n')
    f.write('disable-user-extensions=false\n')
    f.write(f'enabled-extensions={formatted}\n')
PY
    chmod 0644 "${DCONF_RULE}"
    rm -f "${LEGACY_DCONF_RULE}"

    dconf update
    echo "Installed ${UUID} for GDM in ${EXT_DIR}."
}

uninstall_gdm() {
    require_root "uninstall"

    rm -rf "${EXT_DIR}"
    rm -f "${DCONF_RULE}" "${LEGACY_DCONF_RULE}"

    if [[ -d "${DCONF_DB_DIR}" ]] && [[ -z "$(ls -A "${DCONF_DB_DIR}")" ]]; then
        rmdir "${DCONF_DB_DIR}"
        rm -f "${DCONF_DB_FILE}"
    fi

    if [[ -f "${DCONF_PROFILE}" ]] && python3 - "${DCONF_PROFILE}" "${DCONF_DB_DIR}" <<'PY'
import os
import sys

profile_path, db_dir = sys.argv[1], sys.argv[2]
with open(profile_path, 'r', encoding='utf-8') as f:
    lines = [line.strip() for line in f if line.strip()]

has_marker = '# created-by: osk-joy' in lines
has_other_db_rules = os.path.isdir(db_dir) and bool(os.listdir(db_dir))
sys.exit(0 if (has_marker and not has_other_db_rules) else 1)
PY
    then
        rm -f "${DCONF_PROFILE}"
    fi

    dconf update
    echo "Uninstalled ${UUID} from GDM (${EXT_DIR})."
}

main() {
    if [[ "$#" -ne 1 ]]; then
        usage
    fi

    case "$1" in
        install)
            install_gdm
            ;;
        uninstall)
            uninstall_gdm
            ;;
        *)
            usage
            ;;
    esac
}

main "$@"
