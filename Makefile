COMPOSE := docker compose
ANDROID := $(COMPOSE) run --rm android
NODE    := $(COMPOSE) run --rm node
OCR     := $(COMPOSE) run --rm ocr
HERMES  := $(COMPOSE) run --rm hermes
OUT     := daten/messlauf
PARTS   := 12
SEED    ?= 0
# Adresse des Macs im WLAN, für Handy-URLs; überschreibbar: make serve-apk LAN_IP=…
LAN_IP  ?= $(shell ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null)
export LAN_IP

.PHONY: help images install icons signatur apk serve-apk lan-ip typecheck test test-kotlin test-archiv klein hermes training nachlernen gpu-abgleich

help: ## Befehle anzeigen
	@awk -F':.*## ' '/^[a-z-]+:.*## / { printf "  make %-18s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)

images: ## Docker-Images bauen
	$(COMPOSE) build

install: ## npm-Abhängigkeiten der App installieren
	$(ANDROID) npm ci

icons: ## App-Icons und Ladeanimation aus app/assets/svg/ als PNG erzeugen
	$(COMPOSE) run --rm svg sh /work/buildenv/icons.sh

signatur: ## Release-Schlüssel einmalig anlegen (~/.config/blutdruck); mitsichern: ohne ihn kein Update
	$(ANDROID) sh -c 'test ! -e /signatur/release.keystore || { echo "Schlüssel existiert schon"; exit 1; }; \
	  head -c 24 /dev/urandom | base64 > /signatur/passwort && chmod 600 /signatur/passwort \
	  && keytool -genkeypair -keystore /signatur/release.keystore -storetype PKCS12 -storepass:file /signatur/passwort \
	       -alias release -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=Blood Pressure Archive"'

apk: ## Release-APK bauen: app/dist/blutdruck-<version>-<hash>.apk
	$(COMPOSE) run --rm -e GIT_HASH=$$(git rev-parse --short HEAD) android /work/buildenv/build-apk.sh

serve-apk: lan-ip ## APK im WLAN anbieten; zeigt die URL fürs Handy, Ende mit Ctrl+C
	@echo "Auf dem Handy öffnen: http://$(LAN_IP):8000/$$(basename app/dist/blutdruck-*.apk)"
	@$(COMPOSE) run --rm -p 8000:8000 -w /work/app/dist node npx --yes http-server -p 8000 -c-1

lan-ip:
	@test -n "$(LAN_IP)" || { echo "WLAN-Adresse des Macs nicht gefunden; setze LAN_IP=…"; exit 1; }

typecheck: ## TypeScript prüfen
	$(NODE) npx tsc --noEmit

test: typecheck test-kotlin ## Unit- und Oberflächentests (künstliche Daten, ohne Fotos)
	$(NODE) sh -c 'npx --yes tsx --test tests/*.test.ts'
	$(NODE) npx jest

test-kotlin: ## Kotlin des Lern-Modus ohne Android testen (JUnit)
	$(COMPOSE) run --rm kotlin gradle test --no-daemon --quiet --project-cache-dir /tmp/gradle

gpu-abgleich: ## GPU-Training gegen den CPU-Weg in Chrome am Mac: http://localhost:8100/abgleich.html, Ende mit Ctrl+C
	$(COMPOSE) run --rm -p 127.0.0.1:8100:8100 node sh -c 'mkdir -p /tmp/abgleich && cp trainingsseite/abgleich.html /tmp/abgleich/ \
	  && npx --no esbuild trainingsseite/abgleich.ts --bundle --format=iife --target=chrome120 --loader:.wgsl=text --log-level=warning --outfile=/tmp/abgleich/abgleich.js \
	  && npx --yes http-server /tmp/abgleich -p 8100 -c-1'

klein: ## Fotos aus daten/ verkleinert ablegen, Eingabe für test-archiv
	$(OCR) python export_klein.py

test-archiv: klein ## Erkennung am Fotoarchiv messen; schlägt fehl, wenn die Qualität sinkt
	$(NODE) sh -c 'rm -rf /work/$(OUT)/ts && mkdir -p /work/$(OUT)/ts \
	  && for i in $$(seq 0 $$(($(PARTS) - 1))); do \
	       npx --yes tsx tools/messlauf.ts /work/$(OUT)/klein $$i $(PARTS) /work/$(OUT)/ts/teil$$i.csv & done; wait'
	$(OCR) python auswertung_ts.py --pruefen

hermes: klein ## Erkennung unter Hermes wie auf dem Handy messen, Stichprobe aus 20 Fotos; Node zum Vergleich
	$(HERMES) tools/hermes-lauf.sh /work/$(OUT)/klein /work/$(OUT)/hermes 20

training: test-archiv ## Ziffernleser in TypeScript am Archiv trainieren und messen (40 Epochen, SEED=…)
	$(OCR) python zeiten.py
	$(NODE) sh -c 'rm -rf /work/$(OUT)/zellen && mkdir -p /work/$(OUT)/zellen \
	  && for i in $$(seq 0 $$(($(PARTS) - 1))); do \
	       npx --yes tsx tools/zellen.ts /work/$(OUT)/klein $$i $(PARTS) /work/$(OUT)/zellen & done; wait'
	$(NODE) npx --yes tsx tools/training.ts $(SEED)

nachlernen: ## Fotos der App aus daten/fotos.db (Download der Trainingsseite) nach daten/nachlernen/, ohne Archivfotos
	$(OCR) python nachlernen.py
