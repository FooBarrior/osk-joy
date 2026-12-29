UUID := osk-joy@example.org
DIST_DIR := dist
BUNDLE := $(DIST_DIR)/$(UUID).shell-extension.zip
INSTALL_DIR := $(HOME)/.local/share/gnome-shell/extensions/$(UUID)

.PHONY: test schemas pack install clean

test:
	gjs -m tests/test_core.mjs

schemas:
	glib-compile-schemas schemas

pack: schemas
	mkdir -p $(DIST_DIR)
	gnome-extensions pack . --force --out-dir=$(DIST_DIR) --extra-source=src --extra-source=prefs.js --schema=schemas/org.gnome.shell.extensions.osk-joy.gschema.xml
	zip -q "$(BUNDLE)" schemas/gschemas.compiled

install: pack
	rm -rf "$(INSTALL_DIR)"
	mkdir -p "$(INSTALL_DIR)"
	unzip -q "$(BUNDLE)" -d "$(INSTALL_DIR)"

clean:
	rm -rf $(DIST_DIR)
