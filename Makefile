UUID := osk-joy@example.org
DIST_DIR := dist
BUNDLE := $(DIST_DIR)/$(UUID).shell-extension.zip
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

.PHONY: test schemas pack install install-gdm uninstall-gdm clean

test: schemas
	gjs -m tests/test_core.mjs

schemas:
	glib-compile-schemas --strict schemas

pack: schemas
	mkdir -p $(DIST_DIR)
	gnome-extensions pack . --force --out-dir=$(DIST_DIR) --extra-source=src --extra-source=LICENSE --schema=schemas/org.gnome.shell.extensions.osk-joy.gschema.xml

install: pack
	rm -rf "$(INSTALL_DIR)"
	mkdir -p "$(INSTALL_DIR)"
	unzip -q "$(BUNDLE)" -d "$(INSTALL_DIR)"
	glib-compile-schemas --strict "$(INSTALL_DIR)/schemas"

install-gdm:
	./scripts/install-gdm.sh install

uninstall-gdm:
	./scripts/install-gdm.sh uninstall

clean:
	rm -rf $(DIST_DIR) schemas/gschemas.compiled
