"""Builds the zero-install web demo (GitHub Pages) into web-demo/site/.

    python tools/build_web_demo.py          (no dependencies; GitHub Actions runs it on every push)

It copies the REAL Copilot pages from node-red/public/ unchanged, except one line: the script tag
that loads mqtt.js loads web-demo/demo-player.js instead, which plays web-demo/stream.json (a
recording of the real stack made by `python -m edge.record_building`).
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "node-red" / "public"
DEMO = ROOT / "web-demo"
SITE = DEMO / "site"
MQTT_TAG = '<script src="vendor/mqtt.min.js"></script>'
PLAYER_TAG = '<script src="demo-player.js"></script>'


def main():
    if not (DEMO / "stream.json").exists():
        sys.exit("web-demo/stream.json is missing: run `python -m edge.record_building` with the stack up.")
    if SITE.exists():
        shutil.rmtree(SITE)
    copilot = SITE / "copilot"
    shutil.copytree(SRC, copilot, ignore=shutil.ignore_patterns("sw.js", "vendor", "lab*"))
    for page in ("index.html", "room.html"):
        html = (copilot / page).read_text(encoding="utf-8")
        if MQTT_TAG not in html:
            sys.exit(f"{page}: mqtt.js script tag not found; update MQTT_TAG in this script")
        (copilot / page).write_text(html.replace(MQTT_TAG, PLAYER_TAG), encoding="utf-8", newline="\n")
    shutil.copy2(DEMO / "demo-player.js", copilot / "demo-player.js")
    # The pages register a service worker; in the demo it does nothing (no offline cache needed)
    (copilot / "sw.js").write_text("// Web demo: no offline cache.\n", encoding="utf-8", newline="\n")
    shutil.copy2(DEMO / "stream.json", SITE / "stream.json")
    if (DEMO / "snapshots").exists():
        shutil.copytree(DEMO / "snapshots", SITE / "snapshots")
    shots = SITE / "screenshots"
    shots.mkdir()
    for name in ("grafana.png", "nodered.png"):
        if (ROOT / "results" / "screenshots" / name).exists():
            shutil.copy2(ROOT / "results" / "screenshots" / name, shots / name)
    (SITE / "index.html").write_text(
        '<!doctype html><meta charset="utf-8"><title>VayuMitra demo</title>'
        '<meta http-equiv="refresh" content="0; url=copilot/"><a href="copilot/">Open the VayuMitra demo</a>\n',
        encoding="utf-8", newline="\n")
    (SITE / ".nojekyll").write_text("", encoding="utf-8")
    size = sum(f.stat().st_size for f in SITE.rglob("*") if f.is_file()) / 1e6
    print(f"Built {SITE} ({size:.1f} MB). Open web-demo/site/index.html through a local web server, e.g.\n"
          f"  python -m http.server -d web-demo/site 8000   ->   http://localhost:8000/")


if __name__ == "__main__":
    main()
