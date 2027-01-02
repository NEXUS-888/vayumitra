"""Records one full loop of the demo building from the REAL running stack, for two uses:

  1. web-demo/stream.json: every MQTT message the pages need, with its time. The web demo
     (web-demo/, GitHub Pages) plays it back through the SAME Copilot pages, no install needed.
  2. results/building_kpi.json: did the building-level correlation do the right thing in each act?

    docker compose up -d                      (replay mode: answers are the recorded real Gemini ones)
    python -m edge.record_building            (restarts the 3 edge devices so the loop starts at act 1)

During the loop it asks each scenario's question (the same ones as the KPI runner), so the recording
includes real question-and-answer exchanges. Nothing in the recording is written by hand.
"""
import argparse
import json
import shutil
import subprocess
import threading
import time
from collections import defaultdict
from pathlib import Path

import paho.mqtt.client as mqtt

from edge.building import load_building
from edge.kpi import QUESTIONS
from edge.scenario import load_scenario

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "web-demo"
SNAPS = ROOT / "shared" / "snapshots"
RESULTS = ROOT / "results"
SHARED_TYPES = ["outdoor_pollution", "poor_ventilation", "heat_discomfort", "muggy_air"]   # node-red/lib/building.js

# Only the fields the pages read (keeps the web demo small). Everything else stays in the live stack.
KEEP = {
    "telemetry": ["ts", "room", "scenario", "co2_ppm", "temp_c", "rh_pct", "pm25", "noise_db", "window_open", "outdoor_pm25"],
    "features": ["ts", "room", "scenario", "run_id", "co2_slope", "occ_co2", "heat_index_c", "temp_slope", "dew_point_c",
                 "rh_slope", "pm25_slope", "noise_avg5", "occ_voice", "gas_slope", "fan_on", "audit_ach_measured",
                 "audit_fan_pct", "audit_ach_assumed", "audit_precision_pct", "audit_running"],
    "ai/decision": ["ts", "room", "scenario", "trigger", "source", "model", "decision", "grounding", "checks",
                    "gemini_latency_ms", "photo", "note", "note_avoid"],
    "ai/audit": ["ts", "room", "scenario", "mode", "quota", "source", "checks", "key"],
}
DROP = {"camera/request", "ask", "gas"}     # gas is handled separately (thinned)


def capture(host, port, restart, timeout_min):
    """Subscribe to everything, restart the edges, record until the loop comes back to act 1."""
    msgs = []
    lock = threading.Lock()
    state = {"t0": None, "acts_seen": set(), "done": False}

    def on_message(client, userdata, m):
        try:
            payload = json.loads(m.payload)
        except (ValueError, UnicodeDecodeError):
            return
        now = time.time()
        with lock:
            if state["t0"] is None:
                if not state.get("armed"):
                    return                          # retained messages from before the restart
                state["t0"] = now
            kind = "/".join(m.topic.split("/")[2:])
            if kind == "scenario" and isinstance(payload, dict) and payload.get("act"):
                if payload["act"] == 1 and len(state["acts_seen"]) > 1:
                    state["done"] = True            # the loop started again: one full loop recorded
                    return
                state["acts_seen"].add(payload["act"])
            if kind == "camera/snapshot" and isinstance(payload, dict) and payload.get("file"):
                src = SNAPS / Path(payload["file"]).name
                if src.exists():                    # copy now: the edge only keeps the latest few photos
                    (OUT / "snapshots").mkdir(parents=True, exist_ok=True)
                    shutil.copy2(src, OUT / "snapshots" / src.name)
            msgs.append((round((now - state["t0"]) * 1000), m.topic, payload))

    client = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id="vayumitra-recorder")
    client.on_message = on_message
    client.connect(host, port)
    client.subscribe("vayumitra/#")
    client.loop_start()
    time.sleep(2)
    if restart:
        subprocess.run(["docker", "compose", "restart", "edge", "edge-kitchen", "edge-office"], cwd=ROOT, check=True,
                       capture_output=True)
    with lock:
        state["armed"] = True
    print("Recording one loop of the demo building (about 10 minutes at speed 20)...", flush=True)

    asked = set()
    run_start = {}
    deadline = time.time() + timeout_min * 60
    while not state["done"] and time.time() < deadline:
        time.sleep(0.5)
        with lock:
            recent = msgs[-400:]
        # Ask each scenario's recorded questions at their minute (sim time from the features' ts)
        for _, topic, p in recent:
            if not topic.endswith("/features") or not isinstance(p, dict):
                continue
            room, run, scen = topic.split("/")[1], p.get("run_id"), p.get("scenario")
            t = time.mktime(time.strptime(p["ts"][:19], "%Y-%m-%dT%H:%M:%S"))
            run_start.setdefault(run, t)
            for minute, q in QUESTIONS.get(scen, []):
                if t - run_start[run] >= minute * 60 and (run, q) not in asked:
                    asked.add((run, q))
                    client.publish(f"vayumitra/{room}/ask", json.dumps({"question": q}))
                    print(f"  asked {room} ({scen}): {q}", flush=True)
    time.sleep(3)                                   # let the last answers arrive
    client.loop_stop()
    client.disconnect()
    if not state["done"]:
        print("Warning: timed out before the loop came back to act 1.")
    return msgs


def thin(msgs, every=2):
    """Smaller stream for the web: fewer repeated readings, only the fields the pages use."""
    out, count, last = [], defaultdict(int), {}
    for t, topic, p in msgs:
        parts = topic.split("/")
        room, kind = parts[1], "/".join(parts[2:])
        if not isinstance(p, dict) or (kind in DROP and kind != "gas" and "note" not in p):       # notes stay: the page shows them
            continue
        if kind == "gas":                           # 1 in 5 readings, plus every alarm change
            count[(room, kind)] += 1
            if p.get("alarm") == last.get((room, "alarm")) and count[(room, kind)] % 5:
                continue
            last[(room, "alarm")] = p.get("alarm")
            out.append([t, topic, {k: p.get(k) for k in ("ts", "room", "gas_rs_r0", "alarm")}])
            continue
        if kind in ("telemetry", "features", "actuators"):
            count[(room, kind)] += 1
            state = {k: v for k, v in p.items() if k != "ts"} if kind == "actuators" else None
            changed = kind == "actuators" and state != last.get((room, "act"))
            if kind == "actuators":
                last[(room, "act")] = state
            if count[(room, kind)] % every and not changed:
                continue                            # every 2nd reading, but every fan/lock change
        if kind in KEEP and isinstance(p, dict):
            p = {k: p[k] for k in KEEP[kind] if k in p}
        out.append([t, topic, p])
    return out


def building_kpi(msgs, building):
    """Per act: which building events SHOULD start (from the scenario files) and which did."""
    acts = building["acts"]
    act_start = {}
    for t, topic, p in msgs:
        if topic.endswith("/scenario") and isinstance(p, dict) and p.get("act") and p["act"] not in act_start:
            act_start[p["act"]] = t
    bounds = sorted(act_start.items())
    def act_at(t):
        a = None
        for n, s in bounds:
            if t >= s:
                a = n
        return a

    started = defaultdict(set)
    alert_windows, open_alert = [], None
    alarm_at, alert_delay = {}, []
    fan_cmds_during_alert = 0
    decisions = checks_ok = fallbacks = 0
    for t, topic, p in msgs:
        kind = "/".join(topic.split("/")[2:])
        if topic == "vayumitra/building/events":
            if p["state"] == "started":
                started[act_at(t)].add(p["type"])
            if p["type"] == "building_gas_alert":
                if p["state"] == "started":
                    open_alert = t
                    first_alarm = min((a for a in alarm_at.values() if a <= t), default=None)
                    if first_alarm is not None:
                        alert_delay.append(t - first_alarm)
                elif p["state"] == "ended" and open_alert is not None:
                    alert_windows.append((open_alert, t))
                    open_alert = None
        elif kind == "safety" and p.get("alarm") is True:
            alarm_at[topic] = t
        elif kind == "safety" and p.get("alarm") is False:
            alarm_at.pop(topic, None)
        elif kind == "cmd/fan" and (open_alert is not None or any(a <= t <= b for a, b in alert_windows)):
            fan_cmds_during_alert += 1
        elif kind == "ai/decision":
            decisions += 1
            c = p.get("checks") or {}
            checks_ok += bool(c.get("schema") and c.get("grounding") and c.get("policy"))
            fallbacks += p.get("source") == "fallback"

    rows = []
    for i, act in enumerate(acts, start=1):
        names = list(act["rooms"].values())
        exp = set()
        if any(load_scenario(n).expected.get("alarm") for n in names):
            exp.add("building_gas_alert")
        for typ in SHARED_TYPES:
            if sum(typ in (load_scenario(n).expected.get("events") or []) for n in names) >= 2:
                exp.add(f"shared_{typ}")
        got = started.get(i, set())
        rows.append({"act": i, "label": act["label"], "rooms": act["rooms"], "expected": sorted(exp),
                     "detected": sorted(got), "correct": exp == got})
    return {
        "acts": rows,
        "acts_correct": sum(r["correct"] for r in rows),
        "acts_total": len(rows),
        "rooms": len(building["rooms"]),
        "fan_commands_during_building_alert": fan_cmds_during_alert,
        "alert_after_edge_alarm_ms": sorted(alert_delay),
        "ai_decisions": decisions,
        "ai_decisions_passing_all_checks": checks_ok,
        "ai_fallbacks": fallbacks,
        "messages_recorded": len(msgs),
    }


def main():
    ap = argparse.ArgumentParser(description="Record one loop of the demo building")
    ap.add_argument("--host", default="localhost")
    ap.add_argument("--port", type=int, default=1883)
    ap.add_argument("--building", default="demo")
    ap.add_argument("--no-restart", action="store_true", help="don't restart the edge containers first")
    ap.add_argument("--timeout-min", type=float, default=16)
    args = ap.parse_args()

    if (OUT / "snapshots").exists():
        shutil.rmtree(OUT / "snapshots")
    msgs = capture(args.host, args.port, not args.no_restart, args.timeout_min)
    building = load_building(args.building)

    stream = thin(msgs)
    OUT.mkdir(exist_ok=True)
    meta = {"building": building["name"], "rooms": building["rooms"], "acts": [a["label"] for a in building["acts"]],
            "act_starts_ms": {}, "recorded_at": time.strftime("%Y-%m-%d %H:%M"), "duration_ms": stream[-1][0] if stream else 0,
            "note": "Recorded from the real VayuMitra stack (simulated sensors, replayed real Gemini answers)."}
    for t, topic, p in stream:
        if topic.endswith("/scenario") and isinstance(p, dict) and p.get("act"):
            meta["act_starts_ms"].setdefault(str(p["act"]), t)
    (OUT / "stream.json").write_text(json.dumps({"meta": meta, "messages": stream}, separators=(",", ":")),
                                     encoding="utf-8", newline="\n")

    kpi = building_kpi(msgs, building)
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "building_kpi.json").write_text(json.dumps(kpi, indent=2) + "\n", encoding="utf-8", newline="\n")
    size = (OUT / "stream.json").stat().st_size / 1e6
    print(f"\nRecorded {len(msgs)} messages, kept {len(stream)} ({size:.1f} MB) -> web-demo/stream.json")
    print(f"Building correlation: {kpi['acts_correct']}/{kpi['acts_total']} acts correct; "
          f"fan commands during a building alert: {kpi['fan_commands_during_building_alert']}; "
          f"AI decisions passing all checks: {kpi['ai_decisions_passing_all_checks']}/{kpi['ai_decisions']}")
    for r in kpi["acts"]:
        print(f"  act {r['act']}: expected {r['expected']} detected {r['detected']} {'OK' if r['correct'] else 'MISMATCH'}")


if __name__ == "__main__":
    main()
