"""Load test: how many rooms can one VayuMitra stack (one Node-RED, one broker) serve?

    docker compose up -d            (replay mode)
    python tools/load_test.py       (about 4 minutes) -> results/load_test.json + results/LOAD_TEST.md

Each fake room replays a REAL simulator stream (tests/js/fixtures/*.jsonl: features + gas-alarm
messages produced by the physics model and the edge feature engine) through the full stack:
broker -> Node-RED correlation -> AI pipeline (replayed real answers + 3 checks) -> Telegraf -> InfluxDB.
Rooms send at SPEED x real time, so N rooms at speed 20 is the same message rate as 20 x N rooms
reporting every 5 s in real life.

Measured: delay from a feature message to the event it starts (correlation latency), AI decisions
and their checks, and CPU / memory of every container (docker stats). Retained messages of the
fake rooms are deleted afterwards.
"""
import argparse
import json
import statistics
import subprocess
import threading
import time
from collections import defaultdict
from pathlib import Path

import paho.mqtt.client as mqtt

ROOT = Path(__file__).resolve().parent.parent
FIXTURES = ROOT / "tests" / "js" / "fixtures"
RESULTS = ROOT / "results"
RETAINED = ["safety", "scenario", "actuators", "active", "ai/decision"]


def load_streams():
    """scenario -> [(features payload, [gas-alarm messages sent just before it]), ...]"""
    streams = {}
    for f in sorted(FIXTURES.glob("*.jsonl")):
        steps, pending = [], []
        for line in f.read_text(encoding="utf-8").splitlines()[1:]:
            m = json.loads(line)
            if m["topic"] == "safety":
                pending.append(m["payload"])
            else:
                steps.append((m["payload"], pending))
                pending = []
        streams[f.stem] = steps
    return streams


def docker_stats(samples, stop):
    while not stop.is_set():
        r = subprocess.run(["docker", "stats", "--no-stream", "--format", "{{.Name}}|{{.CPUPerc}}|{{.MemUsage}}"],
                           capture_output=True, text=True)
        for line in r.stdout.splitlines():
            name, cpu, mem = line.split("|")
            service = name.replace("vayumitra-", "").rsplit("-", 1)[0]
            used = mem.split("/")[0].strip()
            mib = float(used[:-3]) * (1024 if used.endswith("GiB") else 1) if used[-3:] in ("MiB", "GiB") else 0.0
            samples[service].append((float(cpu.rstrip("%") or 0), mib))
        stop.wait(2)


def run_level(n_rooms, speed, seconds, host, port, streams):
    names = list(streams)
    sent_at = {}                     # (room, ts) -> wall time the features message was sent
    lat, events, decisions = [], defaultdict(int), []
    lock = threading.Lock()

    def on_message(c, u, m):
        now = time.perf_counter()
        room = m.topic.split("/")[1]
        if not room.startswith("load"):
            return
        try:
            p = json.loads(m.payload)
        except ValueError:
            return
        with lock:
            if m.topic.endswith("/events") and p.get("state") == "started":
                events[p["type"]] += 1
                t0 = sent_at.get((room, p.get("ts")))
                if t0:
                    lat.append((now - t0) * 1000)
            elif m.topic.endswith("/ai/decision"):
                c = p.get("checks") or {}
                decisions.append(bool(c.get("schema") and c.get("grounding") and c.get("policy")))

    listen = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"vm-load-listen-{n_rooms}")
    listen.on_message = on_message
    listen.connect(host, port)
    listen.subscribe([("vayumitra/+/events", 0), ("vayumitra/+/ai/decision", 0)])
    listen.loop_start()
    pub = mqtt.Client(mqtt.CallbackAPIVersion.VERSION2, client_id=f"vm-load-pub-{n_rooms}")
    pub.connect(host, port)
    pub.loop_start()

    rooms = [(f"load{i:03d}", names[i % len(names)]) for i in range(n_rooms)]
    for room, scen in rooms:
        pub.publish(f"vayumitra/{room}/scenario", json.dumps({"room": room, "room_name": f"Load {room[4:]}", "name": scen}))
    period = 5.0 / speed                              # one features message per room every 5 sim-seconds
    samples, stop = defaultdict(list), threading.Event()
    th = threading.Thread(target=docker_stats, args=(samples, stop), daemon=True)
    th.start()
    start = time.perf_counter()
    step, sent = 0, 0
    while time.perf_counter() - start < seconds:
        for room, scen in rooms:
            if step >= len(streams[scen]):
                continue                              # this room's story is over
            feat, alarms = streams[scen][step]
            for a in alarms:                          # gas-alarm messages go out just before their features
                pub.publish(f"vayumitra/{room}/safety", json.dumps(dict(a, room=room)))
            f = dict(feat, room=room, run_id=f"{scen}-{room}")
            with lock:
                sent_at[(room, f["ts"])] = time.perf_counter()
            pub.publish(f"vayumitra/{room}/features", json.dumps(f))
            sent += 1
        step += 1
        time.sleep(max(0, start + step * period - time.perf_counter()))
    elapsed = time.perf_counter() - start
    time.sleep(5)                                     # let the pipeline drain
    stop.set()
    th.join()
    listen.loop_stop()
    for room, _ in rooms:                             # delete the fake rooms' retained messages
        for kind in RETAINED:
            pub.publish(f"vayumitra/{room}/{kind}", b"", retain=True)
    time.sleep(1)
    pub.loop_stop()

    def stat(service, i):
        v = [s[i] for s in samples.get(service, [])]
        return {"avg": round(statistics.mean(v), 1), "max": round(max(v), 1)} if v else None

    lat.sort()
    return {
        "rooms": n_rooms, "speed": speed, "seconds": round(elapsed, 1),
        "equivalent_real_time_rooms": n_rooms * int(speed),
        "features_msgs_per_s": round(sent / elapsed, 1),
        "events_started": sum(events.values()),
        "event_latency_ms": {"median": round(statistics.median(lat), 1), "p95": round(lat[int(len(lat) * 0.95) - 1], 1),
                             "max": round(lat[-1], 1), "n": len(lat)} if lat else None,
        "ai_decisions": len(decisions), "ai_decisions_passing_checks": sum(decisions),
        "cpu_pct": {s: stat(s, 0) for s in ("node-red", "mosquitto", "telegraf", "influxdb")},
        "mem_mib": {s: stat(s, 1) for s in ("node-red", "mosquitto", "telegraf", "influxdb")},
    }


def main():
    ap = argparse.ArgumentParser(description="VayuMitra load test")
    ap.add_argument("--levels", default="10,50,100", help="numbers of rooms to try")
    ap.add_argument("--speed", type=float, default=20)
    ap.add_argument("--seconds", type=float, default=60)
    ap.add_argument("--host", default="localhost")
    ap.add_argument("--port", type=int, default=1883)
    args = ap.parse_args()
    streams = load_streams()
    cpus = subprocess.run(["docker", "info", "--format", "{{.NCPU}} CPUs, {{.MemTotal}} bytes"], capture_output=True, text=True).stdout.strip()
    rows = []
    for n in [int(x) for x in args.levels.split(",")]:
        print(f"{n} rooms at {args.speed:g}x for {args.seconds:g} s...", flush=True)
        r = run_level(n, args.speed, args.seconds, args.host, args.port, streams)
        rows.append(r)
        print(f"  {r['features_msgs_per_s']} msg/s, events {r['events_started']}, latency {r['event_latency_ms']}, "
              f"Node-RED CPU {r['cpu_pct']['node-red']}", flush=True)
        subprocess.run(["docker", "compose", "restart", "node-red"], cwd=ROOT, capture_output=True)   # forget fake rooms
        time.sleep(8)
    out = {"generated_at": time.strftime("%Y-%m-%d %H:%M"), "docker_host": cpus, "levels": rows}
    RESULTS.mkdir(exist_ok=True)
    (RESULTS / "load_test.json").write_text(json.dumps(out, indent=2) + "\n", encoding="utf-8", newline="\n")
    L = ["# VayuMitra load test", "",
         f"Generated by `python tools/load_test.py` on {out['generated_at']}; Docker host: {cpus}. Do not edit by hand.", "",
         "Each fake room replays a real simulator stream through the whole stack at "
         f"{args.speed:g}x real time, so N rooms = the message rate of {args.speed:g} x N real rooms.", "",
         "| Rooms sent | = real-time rooms | Feature msgs/s | Events | Event delay median / p95 / max (ms) | AI decisions (all 3 checks passed) | Node-RED CPU avg / max | Node-RED memory max |",
         "|---|---|---|---|---|---|---|---|"]
    for r in rows:
        el, cpu, mem = r["event_latency_ms"] or {}, r["cpu_pct"]["node-red"] or {}, r["mem_mib"]["node-red"] or {}
        L.append(f"| {r['rooms']} | {r['equivalent_real_time_rooms']} | {r['features_msgs_per_s']} | {r['events_started']} | "
                 f"{el.get('median', '-')} / {el.get('p95', '-')} / {el.get('max', '-')} | {r['ai_decisions']} ({r['ai_decisions_passing_checks']}) | "
                 f"{cpu.get('avg', '-')}% / {cpu.get('max', '-')}% | {mem.get('max', '-')} MiB |")
    (RESULTS / "LOAD_TEST.md").write_text("\n".join(L) + "\n", encoding="utf-8", newline="\n")
    print("\n".join(L))


if __name__ == "__main__":
    main()
