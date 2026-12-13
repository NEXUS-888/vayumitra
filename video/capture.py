"""Records the Copilot UI while a scenario plays, for the demo video (Remotion) and the PPT.

    pip install playwright && python -m playwright install ffmpeg     # once (uses your installed Edge/Chrome)
    docker compose up -d && docker compose stop edge
    python video/capture.py --scenario crowded_meeting --speed 20 --shots 30,60,90

The scenario's questions (edge/kpi.py QUESTIONS) are asked at the same SIMULATED minute as in the
recording run, so the replayed real answer passes its checks against the same live numbers.

Output: video/assets/<scenario>.webm (1920x1080) and video/assets/<scenario>_<second>s.png.
The scenario runs through the real stack (replay mode answers with recorded real Gemini output).
"""
import argparse
import shutil
import sys
import threading
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))
from edge import config                      # noqa: E402
from edge.mqtt_link import MqttLink          # noqa: E402
from edge.run import run_scenario            # noqa: E402
from edge.scenario import load_scenario      # noqa: E402
from edge.kpi import QUESTIONS               # noqa: E402

OUT = ROOT / "video" / "assets"


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenario", required=True)
    ap.add_argument("--speed", type=float, default=20)
    ap.add_argument("--shots", default="", help="comma-separated seconds after start for screenshots")
    ap.add_argument("--url", default="http://localhost:1880/copilot/room.html?room=room1")
    ap.add_argument("--theme", default="light", choices=["light", "dark"])
    ap.add_argument("--width", type=int, default=1920)
    ap.add_argument("--height", type=int, default=1080)
    ap.add_argument("--browser", default="msedge", help="installed browser channel: msedge or chrome")
    ap.add_argument("--no-questions", action="store_true", help="don't ask the scenario's recorded questions")
    args = ap.parse_args()
    OUT.mkdir(parents=True, exist_ok=True)
    shots = sorted(float(s) for s in args.shots.split(",") if s)

    link = MqttLink("localhost", 1883, subscribe=[config.TOPICS["cmd_fan"], config.TOPICS["camera_request"]], client_id="vayumitra-edge")
    link.start()
    time.sleep(1.5)
    sc = load_scenario(args.scenario)

    with sync_playwright() as p:
        browser = p.chromium.launch(channel=args.browser)
        ctx = browser.new_context(viewport={"width": args.width, "height": args.height}, color_scheme=args.theme,
                                  record_video_dir=str(OUT / "_raw"), record_video_size={"width": args.width, "height": args.height})
        page = ctx.new_page()
        page.goto(args.url)
        page.wait_for_timeout(2500)
        # Questions: sent at the exact simulated minute (from the edge thread), and typed into the
        # Ask box by the main thread so the video shows them (Playwright is not thread-safe).
        to_ask = [] if args.no_questions else list(QUESTIONS.get(args.scenario, []))
        shown = []

        def ask(sim_s):
            while to_ask and sim_s >= to_ask[0][0] * 60:
                _, q = to_ask.pop(0)
                link.publish(config.TOPICS["ask"], {"question": q})
                shown.append(q)

        runner = threading.Thread(target=run_scenario, args=(sc, link),
                                  kwargs={"speed": args.speed, "print_every_s": 0, "on_telemetry": ask}, daemon=True)
        start = time.time()
        runner.start()
        clear_at = None
        while runner.is_alive() or shots:
            el = time.time() - start
            if shots and el >= shots[0]:
                page.screenshot(path=str(OUT / f"{args.scenario}_{int(shots[0])}s.png"))
                print(f"screenshot at {int(shots[0])} s")
                shots.pop(0)
            if shown:
                page.fill("#ask-input", shown.pop(0))
                clear_at = time.time() + 3
            if clear_at and time.time() >= clear_at:
                page.fill("#ask-input", "")
                clear_at = None
            if not runner.is_alive() and not shots:
                break
            time.sleep(0.2)
        page.wait_for_timeout(4000)
        video = page.video.path()
        ctx.close()
        browser.close()
    target = OUT / f"{args.scenario}.webm"
    shutil.move(video, target)
    shutil.rmtree(OUT / "_raw", ignore_errors=True)
    link.stop()
    print(f"video: {target}")


if __name__ == "__main__":
    main()
