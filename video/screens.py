"""Makes the screenshots used by the README and the PPT (results/screenshots/).

    docker compose up -d && docker compose stop edge edge-kitchen edge-office   # replay mode; this script plays room1
    python video/screens.py

Every image comes from the real running stack: the Copilot UI while a scenario plays (replayed real
Gemini answers), Grafana, the Node-RED flow, a blurred camera snapshot, and the architecture diagram
from the README. Nothing is drawn by hand.
"""
import json
import re
import sys
import threading
import time
from pathlib import Path

import cv2
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from edge import config                      # noqa: E402
from edge.kpi import QUESTIONS               # noqa: E402
from edge.mqtt_link import MqttLink          # noqa: E402
from edge.run import run_scenario            # noqa: E402
from edge.scenario import load_scenario      # noqa: E402

OUT = ROOT / "results" / "screenshots"
UI = "http://localhost:1880/copilot/room.html?room=room1"   # one room; the building page has its own script


def play(link, name, speed=20):
    """Start a scenario in the background; its recorded questions are asked at the recorded minute."""
    todo = list(QUESTIONS.get(name, []))

    def ask(sim_s):
        while todo and sim_s >= todo[0][0] * 60:
            link.publish(config.TOPICS["ask"], {"question": todo.pop(0)[1]})

    t = threading.Thread(target=run_scenario, args=(load_scenario(name), link),
                         kwargs={"speed": speed, "print_every_s": 0, "log": lambda *a, **k: None, "on_telemetry": ask},
                         daemon=True)
    t.start()
    return time.time()


def at(start, seconds):
    time.sleep(max(0, start + seconds - time.time()))


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    link = MqttLink("localhost", 1883, subscribe=[config.TOPICS["cmd_fan"], config.TOPICS["camera_request"]],
                    client_id="vayumitra-edge")
    link.start()
    time.sleep(1.5)
    with sync_playwright() as p:
        b = p.chromium.launch(channel="msedge")
        desk = b.new_page(viewport={"width": 1920, "height": 1080})
        phone = b.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2)

        # 1. Crowded meeting: the Promise Ledger with kept and not-followed promises
        desk.goto(UI)
        desk.wait_for_timeout(2000)
        start = play(link, "crowded_meeting")
        at(start, 78)
        desk.locator(".card.ledger").screenshot(path=str(OUT / "copilot_ledger.png"))
        print("copilot_ledger.png")
        at(start, 140)

        # 2. Clogged fan: full page, the checked AI answer, the Air Audit, and the phone view
        for pg in (desk, phone):
            pg.goto(UI)
        desk.wait_for_timeout(2000)
        start = play(link, "clogged_fan")
        at(start, 92)
        desk.screenshot(path=str(OUT / "copilot.png"))
        desk.locator(".card.answer").screenshot(path=str(OUT / "copilot_answer.png"))
        desk.locator("#audit").screenshot(path=str(OUT / "copilot_audit.png"))
        phone.screenshot(path=str(OUT / "copilot_phone.png"))
        print("copilot.png, copilot_answer.png, copilot_audit.png, copilot_phone.png")
        at(start, 100)

        # 3. Grafana dashboard and the Node-RED flow
        desk.goto("http://localhost:3000/d/vayumitra-room1?var-room=room1")
        desk.wait_for_timeout(8000)
        # Only overwrite the image if Grafana serves the CURRENT dashboard (an old Grafana volume can
        # keep a stale copy whose panels all say "No data")
        current = json.loads((ROOT / "grafana" / "provisioning" / "dashboards" / "vayumitra.json").read_text(encoding="utf-8"))
        if "Failed to load dashboard" in desk.content() or current["title"] not in desk.title().split(" - ")[0:1]:
            print(f"Grafana is not serving the current '{current['title']}' dashboard: kept the old grafana.png")
        else:
            desk.screenshot(path=str(OUT / "grafana.png"))
        desk.goto("http://localhost:1880/")
        desk.wait_for_timeout(6000)
        desk.screenshot(path=str(OUT / "nodered.png"))
        print("grafana.png, nodered.png")

        # 4. Architecture diagram: the Mermaid block in docs/ARCHITECTURE.md, rendered
        page = (ROOT / "docs" / "ARCHITECTURE.md").read_text(encoding="utf-8")
        diagram = re.search(r"```mermaid\n(.*?)```", page, re.S).group(1)
        arch = b.new_page(viewport={"width": 1600, "height": 900}, device_scale_factor=2)
        arch.set_content(
            "<html><body style='margin:0;background:#fff'><pre class='mermaid'>" + diagram + "</pre>"
            "<script src='https://cdn.jsdelivr.net/npm/mermaid@10.9.1/dist/mermaid.min.js'></script>"
            "<script>mermaid.initialize({startOnLoad:true, theme:'neutral'});</script></body></html>")
        arch.wait_for_selector(".mermaid svg", timeout=20000)
        arch.wait_for_timeout(1000)
        arch.locator(".mermaid svg").screenshot(path=str(OUT / "architecture.png"))
        print("architecture.png")
        b.close()
    link.stop()

    # 5. A blurred snapshot exactly as the edge saved it (only blurred copies ever exist)
    snaps = sorted((ROOT / "shared" / "snapshots").glob("*clogged_fan_*.jpg"), key=lambda f: f.stat().st_mtime)
    if snaps:
        cv2.imwrite(str(OUT / "snapshot_blurred.png"), cv2.imread(str(snaps[-1])))
        print("snapshot_blurred.png")


if __name__ == "__main__":
    main()
