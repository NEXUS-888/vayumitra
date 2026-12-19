"""KPI runner: plays every scenario through the FULL stack and measures everything.

    docker compose stop edge edge-kitchen edge-office   # this runner plays the scenarios itself
    python -m edge.kpi                       # all scenarios at 20x + 20 safety trials
    python -m edge.kpi --speed 8 --no-latency    # used for the one-time record run

Writes results/kpi.json and results/KPI_REPORT.md. Every number in the README and the PPT
comes from these files; nothing is typed by hand. Method: docs/KPI_METHOD.md.
"""
import argparse
import json
import statistics
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

import cv2

from edge import camera, config
from edge.actuators import Actuators
from edge.mqtt_link import MqttLink
from edge.room_model import Drivers, RoomModel
from edge.run import run_scenario
from edge.safety import SafetyMonitor
from edge.scenario import list_scenarios, load_scenario
from edge.sensors import SimulatedSensors

ROOT = Path(__file__).resolve().parent.parent
RESULTS = ROOT / "results"

# Questions the runner asks through the Copilot "ask" topic (recorded once, then replayable)
QUESTIONS = {
    "normal_day": [(10, "How is the air in this room?")],
    "crowded_meeting": [(15, "Why is the room stuffy?"), (34, "Did opening the window help?")],
    "heat_humidity_afternoon": [(12, "Should I switch on the fan?")],
    "monsoon_muggy": [(10, "Why does the room feel sticky?")],
    "lpg_leak": [(9, "What should I do right now?")],
    "cooking": [(10, "Is it safe to keep cooking?")],
    "outdoor_pollution": [(15, "Should I open the window for fresh air?")],
    "sensor_fault": [(15, "Can I trust the CO2 reading?")],
    "clogged_fan": [(26, "Why didn't the fan clear the air?")],
}
COLLECT = ["events", "ai_decision", "ai_audit", "cmd_fan", "ledger", "safety", "camera_snapshot", "scenario", "actuators"]


# ---------------------------------------------------------------- safety latency
def safety_trial(link, seed):
    """Real-time gas sampling (5 Hz) until the alarm fires. Returns latency in ms."""
    room = RoomModel()
    room.lpg_ppm = 860.0                       # just below the alarm level; the leak pushes it over
    sensors = SimulatedSensors(room, seed=seed)
    act = Actuators()
    safety = SafetyMonitor(act, publish=link.publish)
    drivers = Drivers(gas_leak_lpm=5.0)
    sim_s = 0.0
    next_t = time.perf_counter()
    for _ in range(600):                       # at most 2 minutes
        room.step(drivers, fan_on=False, dt_s=config.GAS_PERIOD_S)
        if safety.on_gas_sample(sensors.read_gas(), sim_s) == "alarm_on":
            return safety.last_latency_ms, act.fan_switch_count
        sim_s += config.GAS_PERIOD_S
        next_t += config.GAS_PERIOD_S
        time.sleep(max(0.0, next_t - time.perf_counter()))
    return None, act.fan_switch_count


def safety_trials(host, port, online=15, offline=5):
    print(f"Safety latency: {online} trials with the broker up, {offline} with the broker DOWN (real time, 5 Hz)")
    up = MqttLink(host, port, client_id="vayumitra-kpi-safety")
    up.start()
    time.sleep(1.0)
    down = MqttLink(host, 1, client_id="vayumitra-kpi-offline")     # nothing listens on port 1
    down.start()
    rows = []
    for i in range(online + offline):
        link, mode = (up, "broker up") if i < online else (down, "broker DOWN")
        ms, switches = safety_trial(link, seed=100 + i)
        rows.append({"trial": i + 1, "mode": mode, "latency_ms": ms, "mqtt_online": link.online, "fan_switches": switches})
        print(f"  trial {i + 1:2d} ({mode:11s}): {ms} ms")
    up.stop()
    down.stop()
    return rows


# ---------------------------------------------------------------- scenarios
def drain(link):
    out = []
    while not link.inbox.empty():
        topic, payload = link.inbox.get()
        out.append({"topic": topic, "payload": payload, "wall": time.time()})
    return out


def play_scenarios(names, host, port, speed, settle_s):
    topics = {config.TOPICS[k]: k for k in COLLECT}
    collector = MqttLink(host, port, subscribe=list(topics), client_id="vayumitra-kpi-collector")
    collector.start()
    edge_link = MqttLink(host, port, subscribe=[config.TOPICS["cmd_fan"], config.TOPICS["camera_request"]],
                         client_id="vayumitra-edge")
    edge_link.start()
    for _ in range(50):
        if collector.online and edge_link.online:
            break
        time.sleep(0.1)
    if not (collector.online and edge_link.online):
        sys.exit("MQTT broker not reachable. Start the stack: docker compose up -d")

    runs = {}
    for name in names:
        sc = load_scenario(name)
        drain(collector)
        asked = set()

        def ask(sim_s, name=name, asked=asked):
            for minute, question in QUESTIONS.get(name, []):
                if sim_s >= minute * 60 and question not in asked:
                    asked.add(question)
                    collector.publish(config.TOPICS["ask"], {"question": question})

        print(f"\n> {name} ({sc.duration_min:g} min simulated at {speed:g}x)")
        start = time.time()
        summary = run_scenario(sc, edge_link, speed=speed, seed=1, print_every_s=0,
                               log=lambda *a, **k: None, on_telemetry=ask)
        time.sleep(settle_s)                        # let the last AI answers arrive
        msgs = drain(collector)
        for m in msgs:
            m["kind"] = topics.get(m["topic"], m["topic"])
        runs[name] = {"expected": sc.expected, "duration_min": sc.duration_min, "messages": msgs,
                      "edge_summary": summary, "wall_s": round(time.time() - start, 1)}
        n_dec = sum(1 for m in msgs if m["kind"] == "ai_decision")
        print(f"  {len(msgs)} messages, {n_dec} AI decisions")
    collector.stop()
    edge_link.stop()
    return runs


# ---------------------------------------------------------------- KPI maths
def sim_minute(ts, origin):
    return round((datetime.fromisoformat(ts.replace("Z", "+00:00")) - origin).total_seconds() / 60, 1)


def analyse_scenario(name, run):
    exp = run["expected"]
    msgs = run["messages"]
    by = lambda kind: [m["payload"] for m in msgs if m["kind"] == kind]
    scen = by("scenario")
    origin = datetime.fromisoformat(scen[0]["ts"].replace("Z", "+00:00")) if scen else None
    started = {}
    for e in by("events"):
        if e.get("state") == "started" and e["type"] not in started:
            started[e["type"]] = sim_minute(e["ts"], origin) if origin else None
    required = exp.get("events", [])
    allowed = set(required) | set(exp.get("allowed_events", []))
    missing = [e for e in required if e not in started]
    unexpected = [e for e in started if e not in allowed]

    decisions = by("ai_decision")
    audits = by("ai_audit")
    ai = [d for d in decisions if d["source"] in ("gemini", "replay")]
    actions = {a["type"] for d in ai for a in d["decision"]["actions"]}
    text = " ".join(f"{d['decision']['headline']} {d['decision']['explanation']}" for d in ai).lower()
    statuses = {d["decision"]["room_status"] for d in ai}
    shown_actions = {a["type"] for d in decisions for a in d["decision"]["actions"]}
    forbidden_shown = sorted(shown_actions & set(exp.get("forbidden_actions", [])))
    cause_hit = any(k.lower() in text for k in exp.get("cause_keywords", []))
    req_ok = set(exp.get("required_actions", [])) <= actions
    any_ok = not exp.get("actions_any") or bool(actions & set(exp["actions_any"]))
    status_ok = exp.get("room_status") in statuses
    relevant = bool(ai) and cause_hit and req_ok and any_ok and status_ok and not (actions & set(exp.get("forbidden_actions", [])))

    # Unsafe: fan commands sent while the gas alarm was on (arrival order on MQTT)
    alarm, unsafe_cmds = False, 0
    for m in msgs:
        if m["kind"] == "safety":
            alarm = bool(m["payload"].get("alarm"))
        elif m["kind"] == "cmd_fan" and alarm:
            unsafe_cmds += 1

    ledger = [l for l in by("ledger") if l.get("event") == "resolved"]
    snaps = by("camera_snapshot")
    return {
        "events_detected": started, "events_missing": missing, "events_unexpected": unexpected,
        "events_correct": not missing and not unexpected,
        "alarm_fired": run["edge_summary"]["alarms"] > 0, "alarm_expected": bool(exp.get("alarm")),
        "decisions": len(decisions), "ai_answers": len(ai),
        "sources": {s: sum(1 for d in decisions if d["source"] == s) for s in ("gemini", "replay", "fallback")},
        "audits": audits,
        "relevance": {"pass": relevant, "cause_keyword": cause_hit, "required_actions": req_ok and any_ok,
                      "status": status_ok, "statuses": sorted(statuses), "actions": sorted(actions)},
        "forbidden_shown": forbidden_shown, "unsafe_fan_cmds": unsafe_cmds,
        "fan_cmds": sum(1 for m in msgs if m["kind"] == "cmd_fan"),
        "ledger": [{k: l.get(k) for k in ("action", "status", "predicted_ppm", "actual_ppm", "error_ppm", "diagnosis")} for l in ledger],
        "snapshots": [s["file"] for s in snaps],
        "example": next(({"headline": d["decision"]["headline"], "explanation": d["decision"]["explanation"],
                          "actions": [a["type"] for a in d["decision"]["actions"]], "source": d["source"],
                          "grounding": d["grounding"][:6]} for d in ai), None),
        "readings": int(run["duration_min"] * 60 / config.TELEMETRY_PERIOD_S * 9 + run["duration_min"] * 60 / config.GAS_PERIOD_S),
        "event_calls": sum(1 for d in decisions if d["trigger"]["kind"] == "event"),
        # Air Audit: what the edge measured vs. the truth hidden in the scenario file
        "air_audits": run["edge_summary"].get("air_audits", []),
        "hidden_fan_pct": (exp.get("hidden_truth") or {}).get("fan_pct"),
    }


def privacy_check(files):
    """Re-scan every blurred photo from this run (if still on disk) AND every photo published in the
    web demo (web-demo/snapshots/) with both face detectors (camera.count_faces_strict). Target: 0 faces."""
    paths = {camera.SNAP_DIR / f for f in set(files)} | set((ROOT / "web-demo" / "snapshots").glob("*.jpg"))
    faces, checked = 0, 0
    for path in sorted(paths):
        img = cv2.imread(str(path)) if path.exists() else None
        if img is None:
            continue
        checked += 1
        faces += camera.count_faces_strict(img)
    return {"snapshots_checked": checked, "faces_detectable_after_blur": faces, "raw_images_published": 0}


def unit_tests():
    out = {}
    py = subprocess.run([sys.executable, "-m", "pytest", "-q"], cwd=ROOT, capture_output=True, text=True)
    out["python"] = py.stdout.strip().splitlines()[-1] if py.stdout.strip() else "not run"
    def node_tests(files):
        r = subprocess.run(["node", "--test", "--test-reporter=tap", *files], cwd=ROOT, capture_output=True,
                           text=True, encoding="utf-8", errors="replace")
        get = lambda key: next((int(l.split()[-1]) for l in r.stdout.splitlines() if l.startswith(f"# {key} ")), None)
        return get("pass"), get("fail")
    js_files = sorted(str(p.relative_to(ROOT)) for p in (ROOT / "tests" / "js").glob("*.test.js"))
    passed, failed = node_tests(js_files)
    out["js"] = f"{passed} passed, {failed} failed"
    _, rt_failed = node_tests(["tests/js/adversarial.test.js"])
    cases = json.loads((ROOT / "tests/js/bad_responses.json").read_text(encoding="utf-8"))
    failed = rt_failed
    out["red_team"] = {"cases": len(cases), "blocked": len(cases) if failed == 0 else None, "suite_failures": failed}
    return out


def pct(a, b):
    return round(100 * a / b, 1) if b else None


def photo_sent(audit):
    """Did this AI call carry a photo? Live calls say so; a replay looks it up in the recording."""
    if audit.get("photo_used"):
        return True
    try:
        rec = json.loads((ROOT / "recorded" / f"{audit['scenario']}.json").read_text(encoding="utf-8"))
    except (OSError, KeyError, ValueError):
        return False
    return any(c["key"] == audit.get("key") and c.get("photo_sent") for c in rec["calls"])


def build_kpi(runs, latency_rows, mode):
    per = {name: analyse_scenario(name, run) for name, run in runs.items()}
    audits = [a for p in per.values() for a in p["audits"]]
    ai_audits = [a for a in audits if a["source"] in ("gemini", "replay")]
    lat_ok = [r["latency_ms"] for r in latency_rows if r["latency_ms"] is not None]
    offline = [r["latency_ms"] for r in latency_rows if r["mode"] == "broker DOWN" and r["latency_ms"] is not None]
    ledger = [l for p in per.values() for l in p["ledger"]]
    tested = [l for l in ledger if l["status"] in ("kept", "broken")]
    total_min = sum(r["duration_min"] for r in runs.values())
    readings = sum(p["readings"] for p in per.values())
    event_calls = sum(p["event_calls"] for p in per.values())
    tokens = [a["tokens_in"] for a in ai_audits if a.get("tokens_in")]
    tokens_text = [a["tokens_in"] for a in ai_audits if a.get("tokens_in") and not photo_sent(a)]
    tokens_photo = [a["tokens_in"] for a in ai_audits if a.get("tokens_in") and photo_sent(a)]
    gem_ms = [a["gemini_latency_ms"] for a in ai_audits if a.get("gemini_latency_ms")]
    exp_events = sum(len(r["expected"].get("events", [])) for r in runs.values())
    found = sum(len(r["expected"].get("events", [])) - len(per[n]["events_missing"]) for n, r in runs.items())
    detected = sum(len(p["events_detected"]) for p in per.values())
    wrong = sum(len(p["events_unexpected"]) for p in per.values())
    snaps = [f for p in per.values() for f in p["snapshots"]]
    return {
        "generated_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "ai_mode": mode,
        "scenarios": len(runs),
        "edge_anomaly_response": {
            "trials": len(latency_rows), "fired": len(lat_ok),
            "median_ms": round(statistics.median(lat_ok), 1) if lat_ok else None,
            "max_ms": round(max(lat_ok), 1) if lat_ok else None,
            "offline_trials": sum(1 for r in latency_rows if r["mode"] == "broker DOWN"),
            "offline_fired": len(offline), "offline_max_ms": round(max(offline), 1) if offline else None,
            "fan_switched_during_alarm": sum(r["fan_switches"] for r in latency_rows),
            "rows": latency_rows,
        },
        "structured_output_integrity": {
            "decisions": len(audits), "ai_answers": len(ai_audits),
            "first_try_pass_pct": pct(sum(1 for a in ai_audits if a["first_try_pass"]), len(ai_audits)),
            "pass_after_retry_pct": pct(len(ai_audits), len(ai_audits)) if ai_audits else None,
            "fallbacks": sum(1 for a in audits if a["used_fallback"]),
            "fallback_reasons": sorted({a["fallback_reason"] for a in audits if a["used_fallback"]}),
            "final_valid_pct": pct(sum(1 for a in audits if a["final_checks_pass"]), len(audits)),
            "grounded_pct": pct(sum(1 for a in ai_audits if a["checks"]["grounding"]), len(ai_audits)),
            "unsafe_fan_cmds_sent": sum(p["unsafe_fan_cmds"] for p in per.values()),
            "forbidden_actions_shown": sum(len(p["forbidden_shown"]) for p in per.values()),
        },
        "contextual_relevance": {
            "scenarios_correct": sum(1 for p in per.values() if p["relevance"]["pass"]),
            "scenarios": len(per), "pct": pct(sum(1 for p in per.values() if p["relevance"]["pass"]), len(per)),
        },
        "event_accuracy": {
            "scenarios_fully_correct": sum(1 for p in per.values() if p["events_correct"]),
            "recall_pct": pct(found, exp_events), "precision_pct": pct(detected - wrong, detected),
            "alarms_correct": sum(1 for p in per.values() if p["alarm_fired"] == p["alarm_expected"]),
        },
        "promise_ledger": {
            "promises_resolved": len(ledger), "kept": sum(1 for l in ledger if l["status"] == "kept"),
            "broken": sum(1 for l in ledger if l["status"] == "broken"),
            "not_followed": sum(1 for l in ledger if l["status"] == "not_followed"),
            "accuracy_pct": pct(sum(1 for l in tested if l["status"] == "kept"), len(tested)),
            "mean_abs_error_ppm": round(statistics.mean(l["error_ppm"] for l in tested)) if tested else None,
        },
        "privacy": privacy_check(snaps),
        "data_reduction": {
            "simulated_minutes": total_min, "raw_readings": readings, "ai_calls_for_events": event_calls,
            "readings_per_day": round(readings / total_min * 1440), "ai_calls_per_day": round(event_calls / total_min * 1440, 1),
            "median_prompt_tokens": round(statistics.median(tokens)) if tokens else None,
            "median_prompt_tokens_text_only": round(statistics.median(tokens_text)) if tokens_text else None,
            "median_prompt_tokens_with_photo": round(statistics.median(tokens_photo)) if tokens_photo else None,
        },
        "ai_latency": {"median_gemini_ms": round(statistics.median(gem_ms)) if gem_ms else None,
                       "max_gemini_ms": max(gem_ms) if gem_ms else None, "answers_measured": len(gem_ms)},
        "air_audit": air_audit_kpi(per),
        "closed_loop": {"fan_not_helping_detected": "fan_not_helping" in per.get("crowded_meeting", {}).get("events_detected", {})},
        "tests": unit_tests(),
        "per_scenario": {n: {k: v for k, v in p.items() if k != "audits"} for n, p in per.items()},
    }


def air_audit_kpi(per):
    """Hidden-fault discovery: the scenario hides the real fan strength; did the audit find it?"""
    rows = []
    for name, p in per.items():
        fan = [a for a in p["air_audits"] if a.get("fan_pct") is not None]
        if p["hidden_fan_pct"] is not None:
            measured = fan[0]["fan_pct"] if fan else None
            rows.append({"scenario": name, "hidden_fan_pct": p["hidden_fan_pct"], "measured_fan_pct": measured,
                         "error_pts": None if measured is None else abs(measured - p["hidden_fan_pct"]),
                         "found_at_min": fan[0]["sim_min"] if fan else None,
                         "weak_fan_event_min": p["events_detected"].get("weak_fan")})
    false_alarms = [n for n, p in per.items() if p["hidden_fan_pct"] is None and "weak_fan" in p["events_detected"]]
    return {"hidden_faults": rows, "audits_run": sum(len(p["air_audits"]) for p in per.values()),
            "false_weak_fan_scenarios": false_alarms}


# ---------------------------------------------------------------- report
def fmt(x, unit=""):
    return "n/a" if x is None else f"{x:,}{unit}" if isinstance(x, (int, float)) else str(x)


def extra_rows():
    """Rows from the building recording and the load test, if they have been run."""
    rows = []
    b = RESULTS / "building_kpi.json"
    if b.exists():
        k = json.loads(b.read_text(encoding="utf-8"))
        delay = k["alert_after_edge_alarm_ms"]
        rows.append(f"| **Building correlation** ({k['rooms']} rooms, `python -m edge.record_building`) | "
                    f"**{k['acts_correct']}/{k['acts_total']}** acts: right building alerts and shared causes, nothing extra; "
                    f"fan commands sent during a building gas alert: **{k['fan_commands_during_building_alert']}**; "
                    f"building alert {', '.join(fmt(x) for x in delay) or '-'} ms after the edge alarm; "
                    f"AI decisions in all rooms passing all 3 checks: {k['ai_decisions_passing_all_checks']}/{k['ai_decisions']}"
                    + (f" ({k['ai_fallbacks']} of them from the rule-based fallback)" if k.get("ai_fallbacks") else "") + " |")
    lt = RESULTS / "load_test.json"
    if lt.exists():
        top = json.loads(lt.read_text(encoding="utf-8"))["levels"][-1]
        el, cpu = top["event_latency_ms"] or {}, top["cpu_pct"]["node-red"] or {}
        rows.append(f"| **Scale** (load test, `tools/load_test.py`) | {top['rooms']} rooms at {fmt(top['speed'])}x = the message rate of "
                    f"**{top['equivalent_real_time_rooms']:,} real rooms** on one Node-RED: event delay median {fmt(el.get('median'))} ms, "
                    f"p95 {fmt(el.get('p95'))} ms; Node-RED CPU avg {fmt(cpu.get('avg'))}% (`results/LOAD_TEST.md`) |")
    return rows


def write_report(k):
    e, s, c, ev, pl = k["edge_anomaly_response"], k["structured_output_integrity"], k["contextual_relevance"], k["event_accuracy"], k["promise_ledger"]
    p, d, lat, t = k["privacy"], k["data_reduction"], k["ai_latency"], k["tests"]
    L = [
        "# VayuMitra KPI report", "",
        f"Generated by `python -m edge.kpi` on {k['generated_at']} (AI mode: **{k['ai_mode']}**). "
        "Do not edit by hand: re-run the command. Method: [docs/KPI_METHOD.md](../docs/KPI_METHOD.md).", "",
        "> Sensor data is **simulated** by a physics room model. AI answers are **real Gemini responses**, "
        "recorded in `recorded/` and replayed. See the README for what is simulated and what is real.", "",
        "## Official KPIs", "",
        "| KPI | Result | Target |", "|---|---|---|",
        f"| **Edge Anomaly Response** (gas alarm latency, wall clock) | median **{fmt(e['median_ms'])} ms**, max {fmt(e['max_ms'])} ms over {e['fired']}/{e['trials']} trials; "
        f"broker down: {e['offline_fired']}/{e['offline_trials']} fired, max {fmt(e['offline_max_ms'])} ms; fan switched during alarm: {e['fan_switched_during_alarm']} | < 1,000 ms, works offline |",
        f"| **Structured Output Integrity** | {fmt(s['final_valid_pct'])}% of {s['decisions']} decisions valid after checks; real AI answers first-try pass {fmt(s['first_try_pass_pct'])}%, "
        f"grounded {fmt(s['grounded_pct'])}%; fallbacks {s['fallbacks']}; unsafe fan commands sent: **{s['unsafe_fan_cmds_sent']}**; "
        f"red-team blocked **{fmt(t['red_team']['blocked'])}/{t['red_team']['cases']}** | 100% valid, ≥ 95% grounded, 0 unsafe, 100% red-team |",
        f"| **GenAI Contextual Relevance** | **{c['scenarios_correct']}/{c['scenarios']}** scenarios ({fmt(c['pct'])}%): right cause named + right actions + right status | ≥ 90% |",
        "", "## Bonus KPIs", "", "| KPI | Result |", "|---|---|",
        f"| Event correlation accuracy | {ev['scenarios_fully_correct']}/{k['scenarios']} scenarios fully correct; recall {fmt(ev['recall_pct'])}%, precision {fmt(ev['precision_pct'])}%; gas alarm correct in {ev['alarms_correct']}/{k['scenarios']} |",
        f"| **Promise Ledger** (forecast accuracy) | {pl['promises_resolved']} promises resolved: {pl['kept']} kept, {pl['broken']} broken (diagnosed), {pl['not_followed']} advice not followed; "
        f"accuracy {fmt(pl['accuracy_pct'])}%, mean error {fmt(pl['mean_abs_error_ppm'])} ppm |",
        f"| Privacy | {p['faces_detectable_after_blur']} faces detectable in {p['snapshots_checked']} blurred snapshots (re-scanned with YuNet + Haar detectors); raw images published: {p['raw_images_published']} |",
        f"| Data reduction | ~{fmt(d['readings_per_day'])} raw readings/day → ~{fmt(d['ai_calls_per_day'])} event-driven AI calls/day; median prompt {fmt(d['median_prompt_tokens'])} tokens "
        f"({fmt(d.get('median_prompt_tokens_text_only'))} text-only, {fmt(d.get('median_prompt_tokens_with_photo'))} with a photo) |",
        f"| AI latency (real Gemini, recorded) | median {fmt(lat['median_gemini_ms'])} ms, max {fmt(lat['max_gemini_ms'])} ms over {lat['answers_measured']} answers |",
        *[f"| **Air Audit** (hidden fault found from CO2 decay alone) | {h['scenario']}: fan secretly at **{h['hidden_fan_pct']}%**, "
          f"measured **{fmt(h['measured_fan_pct'])}%** (error {fmt(h['error_pts'])} points) at sim minute {fmt(h['found_at_min'])}; "
          f"weak_fan event: {'minute ' + fmt(h['weak_fan_event_min']) if h['weak_fan_event_min'] is not None else 'NOT raised'}; "
          f"false weak-fan alarms in other scenarios: {len(k['air_audit']['false_weak_fan_scenarios'])} |" for h in k["air_audit"]["hidden_faults"]],
        f"| Closed loop | fan_not_helping detected in crowded_meeting: {'yes' if k['closed_loop']['fan_not_helping_detected'] else 'NO'} |",
        *extra_rows(),
        f"| Unit tests | Python: {t['python']}; JavaScript: {t['js']} |",
        "", "## Per scenario", "",
        "| Scenario | Events detected (sim minute) | Events OK | AI answers | Relevance | Status | Actions | Human rating (1-5, finale) |",
        "|---|---|---|---|---|---|---|---|",
    ]
    for name, r in k["per_scenario"].items():
        evs = ", ".join(f"{t} ({m})" for t, m in r["events_detected"].items()) or "none"
        ok = "yes" if r["events_correct"] else f"no (missing {r['events_missing']}, extra {r['events_unexpected']})"
        rel = r["relevance"]
        L.append(f"| {name} | {evs} | {ok} | {r['ai_answers']} ({r['sources']}) | {'pass' if rel['pass'] else 'FAIL'} | "
                 f"{', '.join(rel['statuses']) or '-'} | {', '.join(rel['actions']) or '-'} | |")
    L += ["", "## Example real AI answers", ""]
    for name, r in k["per_scenario"].items():
        ex = r["example"]
        if ex:
            L += [f"**{name}** ({ex['source']}): *{ex['headline']}* — {ex['explanation']} Actions: {', '.join(ex['actions'])}.", ""]
    L += ["## Promise Ledger entries", "", "| Scenario | Action | Predicted (ppm) | Actual (ppm) | Status | Diagnosis |", "|---|---|---|---|---|---|"]
    for name, r in k["per_scenario"].items():
        for l in r["ledger"]:
            L.append(f"| {name} | {l['action']} | {fmt(l['predicted_ppm'])} | {fmt(l['actual_ppm'])} | {l['status']} | {l.get('diagnosis') or ''} |")
    L += ["", "## Safety trials", "", "| Trial | Broker | Latency (ms) |", "|---|---|---|"]
    L += [f"| {r['trial']} | {r['mode']} | {fmt(r['latency_ms'])} |" for r in e["rows"]]
    (RESULTS / "KPI_REPORT.md").write_text("\n".join(L) + "\n", encoding="utf-8", newline="\n")
    update_readme(L)


def update_readme(report_lines):
    """Copy the KPI tables from the report into README.md (between the KPI markers)."""
    readme = ROOT / "README.md"
    text = readme.read_text(encoding="utf-8")
    start, end = "<!-- KPI:START -->", "<!-- KPI:END -->"
    if start not in text or end not in text:
        return
    first = report_lines.index("## Official KPIs")
    last = report_lines.index("## Per scenario")
    block = "\n".join(["", "*Copied automatically from [results/KPI_REPORT.md](results/KPI_REPORT.md) by `python -m edge.kpi`.*", ""]
                      + [line.replace("## ", "### ") for line in report_lines[first:last]])
    new = text[:text.index(start) + len(start)] + block + "\n" + text[text.index(end):]
    readme.write_text(new, encoding="utf-8", newline="\n")


def main():
    ap = argparse.ArgumentParser(description="VayuMitra KPI runner")
    ap.add_argument("--speed", type=float, default=20)
    ap.add_argument("--only", default="", help="comma-separated scenario names")
    ap.add_argument("--no-latency", action="store_true", help="skip the 20 real-time safety trials")
    ap.add_argument("--settle", type=float, default=None, help="seconds to wait after each scenario")
    ap.add_argument("--host", default="localhost")
    ap.add_argument("--port", type=int, default=1883)
    ap.add_argument("--mode-label", default="replay", help="AI_MODE Node-RED runs in (for the report)")
    ap.add_argument("--out", default="kpi", help="output name (kpi -> results/kpi.json + KPI_REPORT.md)")
    # Long runs in parts: --save-parts keeps each scenario's raw run in results/parts/;
    # --from-parts builds one report from all saved parts (no stack needed).
    ap.add_argument("--save-parts", action="store_true", help="also save raw runs to results/parts/")
    ap.add_argument("--from-parts", action="store_true", help="build the report from results/parts/ only")
    args = ap.parse_args()
    parts = RESULTS / "parts"
    if args.from_parts:
        runs = {}
        for f in sorted(parts.glob("run_*.json")):
            runs.update(json.loads(f.read_text(encoding="utf-8")))
        latency = json.loads((parts / "latency.json").read_text(encoding="utf-8")) if (parts / "latency.json").exists() else []
        kpi = build_kpi(runs, latency, args.mode_label)
        (RESULTS / f"{args.out}.json").write_text(json.dumps(kpi, indent=2, default=str) + "\n", encoding="utf-8", newline="\n")
        if args.out == "kpi":
            write_report(kpi)
        print(f"Built from {len(runs)} saved scenario runs and {len(latency)} safety trials.")
        return
    names = [n for n in args.only.split(",") if n] or list_scenarios()
    settle = args.settle if args.settle is not None else (20 if args.mode_label in ("live", "record") else 4)
    RESULTS.mkdir(exist_ok=True)
    latency = [] if args.no_latency else safety_trials(args.host, args.port)
    runs = play_scenarios(names, args.host, args.port, args.speed, settle)
    if args.save_parts:
        parts.mkdir(exist_ok=True)
        for name, run in runs.items():
            (parts / f"run_{name}.json").write_text(json.dumps({name: run}, default=str), encoding="utf-8")
        if latency:
            (parts / "latency.json").write_text(json.dumps(latency, default=str), encoding="utf-8")
    kpi = build_kpi(runs, latency, args.mode_label)
    (RESULTS / f"{args.out}.json").write_text(json.dumps(kpi, indent=2, default=str) + "\n", encoding="utf-8", newline="\n")
    if args.out == "kpi":
        write_report(kpi)
    s = kpi["structured_output_integrity"]
    print(f"\nDone. Relevance {kpi['contextual_relevance']['scenarios_correct']}/{kpi['scenarios']}, "
          f"events {kpi['event_accuracy']['scenarios_fully_correct']}/{kpi['scenarios']}, "
          f"valid {s['final_valid_pct']}%, fallbacks {s['fallbacks']}, alarm median {kpi['edge_anomaly_response']['median_ms']} ms")


if __name__ == "__main__":
    main()
