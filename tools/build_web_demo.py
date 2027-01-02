"""Builds the zero-install web demo (GitHub Pages) into web-demo/site/.

    python tools/build_web_demo.py          (no dependencies; GitHub Actions runs it on every push)

It copies the REAL Copilot pages from node-red/public/ unchanged, except one line: the script tag
that loads mqtt.js loads web-demo/demo-player.js instead, which plays web-demo/stream.json (a
recording of the real stack made by `python -m edge.record_building`). It adds a start page
(start.html), the guided tour (tour.js) and "try to fool the checks" (fool.html), which runs the
real check code from node-red/lib/ in the browser.
"""
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "node-red" / "public"
DEMO = ROOT / "web-demo"
SITE = DEMO / "site"
MQTT_TAG = '<script src="vendor/mqtt.min.js"></script>'
PLAYER_TAG = ('<link rel="stylesheet" href="demo.css"><script src="tour.js"></script>'
              '<script src="demo-player.js"></script>')
DEMO_FILES = ("demo-player.js", "tour.js", "demo.css", "fool.html", "fool.js")
CHECK_FILES = ("node-red/lib/validate.js", "node-red/lib/grounding.js", "node-red/lib/policy.js", "tests/js/ai_fixtures.js", "tests/js/bad_responses.json")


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
    for name in DEMO_FILES:
        shutil.copy2(DEMO / name, copilot / name)
    (copilot / "checks").mkdir()
    for name in CHECK_FILES:
        shutil.copy2(ROOT / name, copilot / "checks" / Path(name).name)
    # The pages register a service worker; in the demo it does nothing (no offline cache needed)
    (copilot / "sw.js").write_text("// Web demo: no offline cache.\n", encoding="utf-8", newline="\n")
    shutil.copy2(DEMO / "stream.json", SITE / "stream.json")
    if (DEMO / "snapshots").exists():
        shutil.copytree(DEMO / "snapshots", SITE / "snapshots")
    shots = SITE / "screenshots"
    shots.mkdir()
    for name in ("grafana.png", "nodered.png", "hw_gas_test.gif"):
        if (ROOT / "results" / "screenshots" / name).exists():
            shutil.copy2(ROOT / "results" / "screenshots" / name, shots / name)
    shutil.copy2(DEMO / "start.html", SITE / "index.html")
    (SITE / ".nojekyll").write_text("", encoding="utf-8")
    size = sum(f.stat().st_size for f in SITE.rglob("*") if f.is_file()) / 1e6
    print(f"Built {SITE} ({size:.1f} MB). Open web-demo/site/index.html through a local web server, e.g.\n"
          f"  python -m http.server -d web-demo/site 8000   ->   http://localhost:8000/")


if __name__ == "__main__":
    main()
