"""Fotos der App aus einer heruntergeladenen fotos.db nach /daten/nachlernen/ (<id>.jpg) plus werte.csv.
Hochgeladene Archivfotos (mit Dateinamen) fehlen, sie liegen schon in /daten/Quelle/. Ausgabe nur Anzahlen."""
import csv, glob, os, sqlite3

DB = "/daten/fotos.db"
DST = "/daten/nachlernen/"

os.makedirs(DST, exist_ok=True)
# Abbild der fotos.db: Reste eines älteren Laufs würden in werte.csv fehlen.
for f in glob.glob(DST + "*.jpg"):
    os.remove(f)

db = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
archiv = db.execute("SELECT COUNT(*) FROM foto WHERE datei IS NOT NULL").fetchone()[0]
fotos = mit_werten = 0
with open(DST + "werte.csv", "w", newline="") as f:
    out = csv.writer(f)
    out.writerow(["datei", "zeit", "sys", "dia", "puls"])
    for id, zeit, sys, dia, puls, jpeg in db.execute(
        "SELECT id, zeit, sys, dia, puls, jpeg FROM foto WHERE datei IS NULL ORDER BY id"
    ):
        name = f"{id}.jpg"
        with open(DST + name, "wb") as j:
            j.write(jpeg)
        out.writerow([name, zeit, sys, dia, puls])
        fotos += 1
        mit_werten += sys is not None
print(f"{fotos} Fotos, davon {mit_werten} mit Werten; {archiv} Archivfotos ausgelassen")
