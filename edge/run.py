"""Edge main loop: simulated room -> sensors -> safety rule + features -> MQTT.

Examples (run from the repo root):
    python -m edge.run --scenario lpg_leak --speed 20 --no-mqtt
    python -m edge.run --scenario crowded_meeting --speed 20
    python -m edge.run --scenario tour --loop          (all scenarios, forever; used by Docker)

--speed 20 means 1 real second = 20 simulated seconds. Event logic uses simulated time,
so speed-up doesn't change the results. The alarm latency is real wall-clock time.
"""
import argparse
import os
import threading
import time
from datetime import datetime, timedelta, timezone

from edge import camera, config
from edge.actuators import Actuators
from edge.features import FeatureEngine
from edge.mqtt_link import MqttLink, NullLink
from edge.room_model import RoomModel
from edge.safety import SafetyMonitor
from edge.scenario import list_scenarios, load_scenario
from edge.sensors import SimulatedSensors

GAS_TICKS_PER_PUBLISH = round(config.GAS_PUBLISH_PERIOD_S / config.GAS_PERIOD_S)   # 5
GAS_TICKS_PER_TELEMETRY = round(config.TELEMETRY_PERIOD_S / config.GAS_PERIOD_S)   # 25


def iso(origin, sim_s):
    return (origin + timedelta(seconds=sim_s)).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def mmss(sim_s):
    return f"{int(sim_s // 60):02d}:{int(sim_s % 60):02d}"


def _snapshot(link, scenario, origin, sim_s, log):
    """Take a photo, blur faces on the device, publish only the blurred file name."""
    try:
        snap = camera.take_snapshot(scenario.photo, scenario=scenario.name)
    except Exception as err:                       # a camera problem must never stop the edge
        log(f"camera error: {err}")
        return
    link.publish(config.TOPICS["camera_snapshot"], {"ts": iso(origin, sim_s), "room": config.ROOM_ID, **snap})
    log(f"[{mmss(sim_s)}] photo taken: {snap['faces_blurred']} face(s) blurred on device -> {snap['file']}")


def run_scenario(scenario, link, speed=20.0, seed=1, print_every_s=30.0, log=print, on_telemetry=None):
    """Play one scenario. Returns a small summary (used by the KPI runner later).

    `log` prints progress; pass `lambda *a, **k: None` to run silently.
    `on_telemetry(sim_s)` is called every 5 s (the KPI runner uses it to ask questions).
    """
    first = scenario.drivers_at(0)
    init = scenario.initial
    room = RoomModel(co2_ppm=init.get("co2_ppm", first.outdoor_co2_ppm),
                     temp_c=init.get("temp_c", first.outdoor_temp_c),
                     rh_pct=init.get("rh_pct", first.outdoor_rh_pct),
                     pm25=init.get("pm25", 20.0))
    sensors = SimulatedSensors(room, seed=seed)    # finale: RealSensors()
    act = Actuators()
    engine = FeatureEngine(co2_out=first.outdoor_co2_ppm)
    origin = datetime.now(timezone.utc)
    run_id = f"{scenario.name}-{origin.strftime('%H%M%S%f')}"

    def publish_safety(topic, payload):
        """Safety messages get the same ts + room fields as every other message."""
        return link.publish(topic, {"ts": iso(origin, payload["sim_time_s"]), "room": config.ROOM_ID, **payload})

    safety = SafetyMonitor(act, publish=publish_safety)
    dt = config.GAS_PERIOD_S
    total_ticks = int(scenario.duration_min * 60 / dt)
    offline_s = 0.0
    fan_off_at_s = None
    holding = False                # fan timer waiting for an Air Audit to finish
    last_phase = -1
    last_act = None
    latencies = []
    air_audits = []                # every finished Air Audit (for the KPI report)
    features = {}
    wall_start = time.perf_counter()

    # New story: clear any alarm state left on the broker by a previous run (retained topic)
    link.publish(config.TOPICS["safety"], {"ts": iso(origin, 0), "room": config.ROOM_ID, "alarm": False,
                                           "fan_locked": False, "reason": "new scenario"})

    log(f"\n=== Scenario: {scenario.name} ({scenario.duration_min:g} min simulated, speed {speed:g}x) ===")
    log(f"    {scenario.description}", flush=True)

    for tick in range(total_ticks):
        sim_s = tick * dt
        t_min = sim_s / 60
        drivers = scenario.drivers_at(t_min)
        sensors.drivers = drivers

        # Announce a new phase of the story
        phase = scenario.phase_index(t_min)
        if phase != last_phase:
            last_phase = phase
            label = scenario.phase_label(t_min)
            log(f"[{mmss(sim_s)}] phase: {label}", flush=True)
            link.publish(config.TOPICS["scenario"], {"ts": iso(origin, sim_s), "room": config.ROOM_ID,
                                                     "name": scenario.name, "phase": phase, "label": label})

        # 1) Physics
        room.step(drivers, fan_on=act.fan_on, dt_s=dt)

        # 2) SAFETY FIRST: every 200 ms gas sample goes straight to the local rule
        gas = sensors.read_gas()
        result = safety.on_gas_sample(gas, sim_s)
        if result == "alarm_on":
            latencies.append(safety.last_latency_ms)
            log(f"[{mmss(sim_s)}] *** GAS ALARM *** gas Rs/R0 {gas:.2f} < {config.GAS_ALARM_RS_R0}. "
                  f"Buzzer ON {safety.last_latency_ms:.1f} ms after the first sample past the threshold "
                  f"(wall clock, speed {speed:g}x). Fan LOCKED (left {'on' if act.fan_on else 'off'}).", flush=True)
            for step in config.SAFETY_STEPS:
                log(f"        - {step}")
        elif result == "alarm_off":
            log(f"[{mmss(sim_s)}] alarm cleared: air clean for {config.GAS_CLEAR_HOLD_S:g} s. Fan unlocked.", flush=True)

        if tick % GAS_TICKS_PER_PUBLISH == 0:
            link.publish(config.TOPICS["gas"], {"ts": iso(origin, sim_s), "room": config.ROOM_ID,
                                                "gas_rs_r0": gas, "alarm": safety.alarm_active})

        # 3) Commands from Node-RED (the edge still refuses fan commands while locked)
        while not link.inbox.empty():
            topic, msg = link.inbox.get()
            if topic == config.TOPICS["cmd_fan"] and isinstance(msg.get("on"), bool):
                accepted = act.set_fan(msg["on"], source=str(msg.get("source", "node-red")))
                duration = msg.get("duration_min")
                if accepted and msg["on"] and isinstance(duration, (int, float)) and duration > 0:
                    fan_off_at_s = sim_s + duration * 60
                log(f"[{mmss(sim_s)}] fan command on={msg['on']}: {'done' if accepted else 'REFUSED (fan locked)'}")
            elif topic == config.TOPICS["camera_request"] and scenario.photo:
                # Blur runs in a background thread: the safety loop never waits for the camera
                threading.Thread(target=_snapshot, args=(link, scenario, origin, sim_s, log), daemon=True).start()
        if fan_off_at_s is not None and sim_s >= fan_off_at_s:
            if engine.audit.wants_fan_hold():
                # An Air Audit is measuring the fan right now (empty room, so this only flushes
                # stale air). Let it finish (at most 5 min), then the timer switches the fan off.
                if not holding:
                    holding = True
                    log(f"[{mmss(sim_s)}] fan timer reached, but an Air Audit is running: fan held on to finish it")
            elif act.set_fan(False, source="fan_timer"):    # refused while locked; retried next tick
                fan_off_at_s = None
                holding = False

        # 4) Telemetry + features every 5 s
        offline_s = 0.0 if link.online else offline_s + dt
        if tick % GAS_TICKS_PER_TELEMETRY == 0:
            telemetry = {"ts": iso(origin, sim_s), "room": config.ROOM_ID, "scenario": scenario.name,
                         **sensors.read_telemetry(), "gas_rs_r0": gas}
            features = engine.update(telemetry, fan_on=act.fan_on)
            features["scenario"] = scenario.name
            features["run_id"] = run_id     # same scenario played again = a new story for Node-RED
            if features["audit_new"]:
                air_audits.append({**engine.audit.last, "sim_min": round(t_min, 1)})
                fan = features["audit_fan_pct"]
                log(f"[{mmss(sim_s)}] AIR AUDIT: empty room, CO2 decay measured {features['audit_ach_measured']} "
                    f"air changes/h (assumed {features['audit_ach_assumed']})"
                    + (f": the fan moves {fan}% of its rated air" if fan is not None else ""), flush=True)
            link.publish(config.TOPICS["telemetry"], telemetry)
            link.publish(config.TOPICS["features"], features)
            safety.check_offline_fallback(telemetry["co2_ppm"], offline_s, sim_s)
            if on_telemetry:
                on_telemetry(sim_s)

            if print_every_s and round(sim_s) % round(print_every_s) == 0:
                log(f"[{mmss(sim_s)}] CO2 {telemetry['co2_ppm']:>5} ppm ({features['co2_slope']:+.0f}/min)  "
                      f"T {telemetry['temp_c']:.1f} C  RH {telemetry['rh_pct']:.0f}%  "
                      f"PM2.5 {telemetry['pm25']:>3}  noise {telemetry['noise_db']:.0f} dB  "
                      f"gas {gas:.2f}  people~{features['occ_co2']}  "
                      f"window {'open' if telemetry['window_open'] else 'shut'}  "
                      f"fan {'on' if act.fan_on else 'off'}{' LOCKED' if act.fan_locked else ''}"
                      f"{'  faults: ' + ','.join(features['fault_flatline'] + features['fault_jump']) if features['fault_flatline'] or features['fault_jump'] else ''}",
                      flush=True)

        # 5) Actuator state to MQTT whenever it changes (and every 5 s, so charts stay continuous)
        snap = act.snapshot()
        if snap != last_act or tick % GAS_TICKS_PER_TELEMETRY == 0:
            last_act = snap
            link.publish(config.TOPICS["actuators"], {"ts": iso(origin, sim_s), "room": config.ROOM_ID, **snap})

        # 6) Keep pace with the requested speed (speed 0 = as fast as possible)
        if speed > 0:
            target = wall_start + (tick + 1) * dt / speed
            delay = target - time.perf_counter()
            if delay > 0:
                time.sleep(delay)

    summary = {"scenario": scenario.name, "alarms": safety.alarm_count, "latencies_ms": latencies,
               "fan_refused": sum(1 for e in act.history if e["name"] == "fan_refused"),
               "air_audits": air_audits}
    log(f"=== End of {scenario.name}: {summary['alarms']} gas alarm(s)"
          f"{', latency ' + ', '.join(f'{x:.1f} ms' for x in latencies) if latencies else ''} ===", flush=True)
    return summary


def main():
    p = argparse.ArgumentParser(description="VayuMitra edge simulator")
    p.add_argument("--scenario", default=os.environ.get("SCENARIO", "tour"),
                   help=f"scenario name or 'tour' (all). Available: {', '.join(list_scenarios())}")
    p.add_argument("--speed", type=float, default=float(os.environ.get("SPEED", 20)),
                   help="simulated seconds per real second (0 = as fast as possible)")
    p.add_argument("--no-mqtt", action="store_true", help="run without a broker (prints only)")
    p.add_argument("--host", default=os.environ.get("MQTT_HOST", "localhost"))
    p.add_argument("--port", type=int, default=int(os.environ.get("MQTT_PORT", 1883)))
    p.add_argument("--seed", type=int, default=1, help="random seed for sensor noise")
    p.add_argument("--loop", action="store_true", help="repeat forever")
    p.add_argument("--print-every", type=float, default=30.0, help="print a reading every N simulated seconds")
    args = p.parse_args()

    names = list_scenarios() if args.scenario == "tour" else [args.scenario]
    scenarios = [load_scenario(n) for n in names]

    if args.no_mqtt:
        link = NullLink()
    else:
        link = MqttLink(args.host, args.port,
                        subscribe=[config.TOPICS["cmd_fan"], config.TOPICS["camera_request"]])
        link.start()
        for _ in range(30):                   # wait up to 3 s for the broker, then carry on anyway
            if link.online:
                break
            time.sleep(0.1)
        print(f"MQTT {args.host}:{args.port} {'connected' if link.online else 'NOT reachable (running offline; safety still works)'}")

    try:
        while True:
            for sc in scenarios:
                run_scenario(sc, link, speed=args.speed, seed=args.seed, print_every_s=args.print_every)
            if not args.loop:
                break
    except KeyboardInterrupt:
        print("\nStopped.")
    finally:
        link.stop()


if __name__ == "__main__":
    main()
