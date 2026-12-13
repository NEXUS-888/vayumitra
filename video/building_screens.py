"""Screenshots of the building views (README, PPT), taken from the real running building.

    docker compose up -d                  (the 3 rooms play buildings/demo.yaml in a loop)
    python video/building_screens.py      (waits for the right moments: up to one loop, ~10 min)

It only listens to MQTT and takes screenshots; it never sends anything.
"""
import json
import queue
import time
from pathlib import Path

import paho.mqtt.client as mqtt
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "results" / "screenshots"
BASE = "http://localhost:1880/copilot/"


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    q = queue.Queue()
    c = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="vayumitra-building-screens")
    c.on_message = lambda cl, u, m: q.put((m.topic, json.loads(m.payload)))
    c.connect("localhost", 1883)
    c.subscribe([("vayumitra/building/events", 0), ("vayumitra/+/scenario", 0)])
    c.loop_start()
    want = {"busy": "building.png", "gas": "building_gas_alert.png", "smog": "building_smog.png"}
    done = set()
    with sync_playwright() as p:
        b = p.chromium.launch(channel="msedge")
        desk = b.new_page(viewport={"width": 1920, "height": 1080})
        phone = b.new_page(viewport={"width": 390, "height": 844}, device_scale_factor=2)
        desk.goto(BASE)
        phone.goto(BASE)
        busy_at = None
        deadline = time.time() + 13 * 60
        while len(done) < len(want) and time.time() < deadline:
            try:
                topic, m = q.get(timeout=1)
            except queue.Empty:
                topic, m = None, None
            if topic and topic.endswith("/scenario") and m.get("act") == 1 and m.get("phase") == 1 and "busy" not in done:
                busy_at = busy_at or time.time() + 45             # mid act 1: every room has something going on
            if busy_at and time.time() >= busy_at and "busy" not in done:
                desk.screenshot(path=str(OUT / want["busy"]))
                phone.screenshot(path=str(OUT / "building_phone.png"), full_page=True)
                done.add("busy")
                print("building.png")
            if topic == "vayumitra/building/events" and m["state"] == "started":
                key = "gas" if m["type"] == "building_gas_alert" and "Gas" in m["label"] else "smog" if m["type"] == "shared_outdoor_pollution" else None
                if key and key not in done:
                    time.sleep(4)                                   # let the AI answers arrive
                    desk.screenshot(path=str(OUT / want[key]))
                    if key == "gas":                                # what the classroom sees during the kitchen leak
                        room = b.new_page(viewport={"width": 1920, "height": 1080})
                        room.goto(BASE + "room.html?room=room1")
                        time.sleep(5)
                        room.screenshot(path=str(OUT / "room_building_alert.png"))
                        room.close()
                    done.add(key)
                    print(want[key])
        b.close()
    c.loop_stop()
    missing = set(want) - done
    print("done" if not missing else f"missing: {missing}")


if __name__ == "__main__":
    main()
