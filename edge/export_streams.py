"""Exports what the edge publishes for each scenario, as test fixtures for the JS correlation tests.

    python -m edge.export_streams            -> tests/js/fixtures/<scenario>.jsonl

Line 1 is {"topic": "expected", ...} (copied from the YAML). Every other line is
{"topic": "features" | "safety", "payload": {...}}, exactly as sent over MQTT.
The scenarios run through the real edge code (run_scenario) at full speed, with a fixed seed,
so the files are reproducible. Re-run this after changing the room model or a scenario.

Closed-loop scenarios: in the full stack, Node-RED switches the fan on when it sees poor
ventilation. Offline there is no Node-RED, so a scenario may declare
`test_assumptions: {pipeline_fan_on_at_min: 13}`; we then send the same fan command the
pipeline would send, at that minute. This only affects these test fixtures.
"""
import json
import queue
from pathlib import Path

from edge import config
from edge.run import run_scenario
from edge.scenario import list_scenarios, load_scenario

OUT_DIR = Path(__file__).resolve().parent.parent / "tests" / "js" / "fixtures"
KEEP = {config.TOPICS["features"]: "features", config.TOPICS["safety"]: "safety"}


class CaptureLink:
    """Pretends to be an MQTT link that is online; records what the edge publishes."""
    online = True

    def __init__(self, fan_on_at_min=None, fan_duration_min=30):
        self.inbox = queue.Queue()
        self.lines = []
        self.feature_count = 0
        self.fan_duration_min = fan_duration_min
        self.fan_on_at_count = None if fan_on_at_min is None else int(fan_on_at_min * 60 / config.TELEMETRY_PERIOD_S)

    def publish(self, topic, payload):
        if topic in KEEP:
            self.lines.append({"topic": KEEP[topic], "payload": payload})
        if topic == config.TOPICS["features"]:
            self.feature_count += 1
            if self.feature_count == self.fan_on_at_count:
                self.inbox.put((config.TOPICS["cmd_fan"], {"on": True, "duration_min": self.fan_duration_min, "source": "test_assumption"}))
        return True


def export(name):
    sc = load_scenario(name)
    fan_at = (sc.test_assumptions or {}).get("pipeline_fan_on_at_min")
    fan_min = (sc.test_assumptions or {}).get("pipeline_fan_duration_min", 30)
    link = CaptureLink(fan_on_at_min=fan_at, fan_duration_min=fan_min)
    summary = run_scenario(sc, link, speed=0, seed=1, print_every_s=0, log=lambda *a, **k: None)
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    path = OUT_DIR / f"{name}.jsonl"
    with open(path, "w", encoding="utf-8", newline="\n") as f:
        # First line: what the scenario expects, so the JS tests need no YAML parser
        f.write(json.dumps({"topic": "expected", "payload": sc.expected}, separators=(",", ":")) + "\n")
        for line in link.lines:
            f.write(json.dumps(line, separators=(",", ":")) + "\n")
    return path, len(link.lines), summary


def main():
    for name in list_scenarios():
        path, n, summary = export(name)
        print(f"{name:26s} {n:5d} messages, {summary['alarms']} alarm(s) -> {path.name}")


if __name__ == "__main__":
    main()
