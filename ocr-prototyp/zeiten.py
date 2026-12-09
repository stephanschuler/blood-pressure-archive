"""Aufnahmezeit je Foto aus EXIF nach /out/zeiten.csv (datei,zeit,versatz). Ausgabe nur die Anzahl."""
import csv, os, re
from PIL import Image

SRC = "/daten/Quelle/Blutdruck Fotos/"

with open("/out/zeiten.csv", "w", newline="") as f:
    out = csv.writer(f)
    out.writerow(["datei", "zeit", "versatz"])
    names = sorted(n for n in os.listdir(SRC) if n.lower().endswith(".jpg"))
    for n in names:
        exif = Image.open(SRC + n).getexif()
        e = exif.get_ifd(0x8769)
        zeit = (e.get(36867) or exif.get(306) or "").strip("\x00 ")
        if not zeit:  # wie taken_at im Prototyp: Zeit aus dem Dateinamen
            m = re.search(r"(\d{4})\D?(\d\d)\D?(\d\d)\D(\d\d)\D?(\d\d)\D?(\d\d)", n)
            zeit = "{}:{}:{} {}:{}:{}".format(*m.groups()) if m else ""
        out.writerow([n, zeit, e.get(36881, "")])
print(len(names))
