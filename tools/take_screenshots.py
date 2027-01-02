"""Retakes the page screenshots in results/screenshots/ from the web demo's recording.

    python tools/build_web_demo.py && python tools/take_screenshots.py     (needs Playwright and Chrome)

So the pictures in the README and the slides always show the same run as the numbers next to them.
"""
import functools
import http.server
import threading
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "results" / "screenshots"
DESKTOP, WIDE, PHONE = (1360, 860), (1440, 810), (390, 844)
ROOM = "room.html?room=room1&t="

# file, page (t = moment in the recording, ms), window size, part of the page (None = the window)
SHOTS = [
    ("copilot", ROOM + "538500", DESKTOP, None),
    ("copilot_answer", ROOM + "26500", DESKTOP, ".card:has(> #explanation), .card:has(#explanation)"),
    ("copilot_ledger", ROOM + "506000", DESKTOP, ".card:has(#ledger-score)"),
    ("copilot_audit", ROOM + "538500", DESKTOP, "#audit"),
    ("copilot_note", ROOM + "596000", DESKTOP, None),
    ("copilot_phone", ROOM + "538500", PHONE, None),
    ("room_building_alert", ROOM + "164000", DESKTOP, None),
    ("building", "index.html?t=56000", WIDE, None),
    ("building_gas_alert", "index.html?t=164000", WIDE, None),
    ("building_smog", "index.html?t=300000", WIDE, None),
    ("building_phone", "index.html?t=164000", PHONE, None),
]


class Quiet(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *args):
        pass


def main():
    handler = functools.partial(Quiet, directory=str(ROOT / "web-demo" / "site"))
    server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    with sync_playwright() as p:
        browser = p.chromium.launch(channel="chrome")
        for name, url, (w, h), part in SHOTS:
            page = browser.new_page(viewport={"width": w, "height": h}, device_scale_factor=1.5)
            page.goto(f"http://127.0.0.1:{server.server_port}/copilot/{url}")
            page.add_style_tag(content=".dp-bar { display: none !important; }")
            page.wait_for_timeout(900)
            target = page.locator(part).first if part else page
            target.screenshot(path=str(OUT / f"{name}.png"))
            page.close()
            print(name)
        browser.close()


if __name__ == "__main__":
    main()
