"""Finale room: the REAL ESP32 node + simulated CO2 / PM2.5 -> the same telemetry and features as run.py.

    docker compose -f docker-compose.yml -f docker-compose.esp32.yml up -d --build
    (or natively: python -m edge.run_esp32)

What runs where:
  - The ESP32 reads the sensors, owns the gas alarm, the buzzer and the fan lock, and obeys
    cmd/fan by itself. This program never touches any of that: if it stops, the alarm still works.
  - This program listens to the ESP32, adds the two signals we have no sensor for (CO2, PM2.5,
    labelled "simulated"), and publishes telemetry + features. Rules, AI and UI stay unchanged.
  - The simulated CO2 reacts to the REAL window switch and the REAL fan.
  - The Test Lab page can simulate the other readings too, on request (board_lab.py).
"""
import argparse
import os
import threading
import time
from datetime import datetime, timezone

from edge import config
from edge.board_lab import BoardControl
from edge.features import FeatureEngine
from edge.mqtt_link import MqttLink
from edge.room_model import RoomModel
from edge.run import _snapshot, iso
from edge.scenario import load_scenario
from edge.sensors import DHT11_MAX_STEP, DHT11_STEPS, RealSensors


class LiveRoom:
    """Call on_message() for every ESP32 message and tick() every 5 seconds."""

    def __init__(self, scenario, clock=time.monotonic):
        self.scenario = scenario
        self.clock = clock
        self.origin = datetime.now(timezone.utc)
        self.started = self.last_tick = clock()
        self.run_id = f"{scenario.name}-{self.origin.strftime('%H%M%S%f')}"
        first = scenario.drivers_at(0)
        self.model = RoomModel(**{"co2_ppm": first.outdoor_co2_ppm, **scenario.initial})
        self.sensors = RealSensors(self.model, clock=clock)
        self.engine = FeatureEngine(co2_out=first.outdoor_co2_ppm, coarse_steps=DHT11_STEPS,
                                    max_step=DHT11_MAX_STEP)
        self.fan_on = False

    def elapsed_s(self):
        return self.clock() - self.started

    def on_message(self, kind, msg):
        if kind == "esp32":
            self.sensors.on_message(msg)
        elif kind == "actuators":
            self.fan_on = msg.get("fan_on") is True         # what the real fan is doing

    def tick(self):
        """Returns (telemetry, features), or None while the ESP32 is silent."""
        now = self.clock()
        dt, self.last_tick = min(now - self.last_tick, 30.0), now
        drivers = self.scenario.drivers_at(self.elapsed_s() / 60)
        drivers.window = self.sensors.window_open           # the real switch moves the simulated air
        self.sensors.drivers = drivers
        if not self.sensors.online():
            return None                                     # the UI then shows the room as offline
        self.model.step(drivers, fan_on=self.fan_on, dt_s=dt)
        telemetry = {"ts": iso(self.origin, self.elapsed_s()), "room": config.ROOM_ID, "scenario": self.scenario.name,
                     "source": "esp32", **self.sensors.read_telemetry(), "gas_rs_r0": self.sensors.read_gas()}
        features = self.engine.update(telemetry, fan_on=self.fan_on)
        features.update(scenario=self.scenario.name, run_id=self.run_id, fault_missing=self.sensors.missing())
        return telemetry, features


def back_to_real(scenario, before, lab):
    """The real sensors again, with the CO2 story from its start."""
    room = LiveRoom(scenario)
    room.sensors.continue_from(before.sensors)
    room.fan_on = lab.act.fan_on
    lab.attach(room)
    return room


def main():
    p = argparse.ArgumentParser(description="VayuMitra room with the real ESP32 node")
    p.add_argument("--scenario", default="live/esp32_live", help="story for the simulated CO2 / PM2.5")
    p.add_argument("--host", default=os.environ.get("MQTT_HOST", "localhost"))
    p.add_argument("--port", type=int, default=int(os.environ.get("MQTT_PORT", 1883)))
    args = p.parse_args()

    scenario = load_scenario(args.scenario)
    room = LiveRoom(scenario)
    topics = {config.TOPICS["esp32"]: "esp32", config.TOPICS["actuators"]: "actuators",
              config.TOPICS["camera_request"]: "camera", config.TOPICS["lab_cmd"]: "lab", config.TOPICS["cmd_fan"]: None}
    link = MqttLink(args.host, args.port, subscribe=list(topics), client_id=f"vayumitra-esp32-bridge-{config.ROOM_ID}")
    link.start()
    log = lambda text, **_: print(text, flush=True)
    log(f"Waiting for the ESP32 on {config.TOPICS['esp32']} (broker {args.host}:{args.port})")
    lab = BoardControl(link)
    lab.attach(room)

    announced, was_online, next_tick = False, None, time.monotonic()
    try:
        while True:
            while not link.inbox.empty():
                topic, msg = link.inbox.get()
                kind = topics.get(topic)
                if kind == "camera" and scenario.photo:
                    threading.Thread(target=_snapshot, args=(link, scenario, room.origin, room.elapsed_s(), log), daemon=True).start()
                elif kind == "lab":
                    if lab.first_order(msg):                # simulate on the real board until the page says stop
                        lab.run(log)
                        room = back_to_real(scenario, room, lab)
                        announced, was_online, next_tick = False, None, time.monotonic()
                elif kind:
                    room.on_message(kind, msg)
            lab.publish_if_due()
            if time.monotonic() >= next_tick:
                next_tick += config.TELEMETRY_PERIOD_S
                if not link.online:
                    announced = False                       # a restarted broker forgets the room name
                elif not announced:
                    announced = link.publish(config.TOPICS["scenario"], {
                        "ts": iso(room.origin, room.elapsed_s()), "room": config.ROOM_ID, "room_name": config.ROOM_NAME,
                        "name": scenario.name, "phase": 0, "label": scenario.phase_label(0), "source": "esp32"})
                out = room.tick()
                if (out is not None) != was_online:
                    was_online = out is not None
                    log("ESP32 online: publishing telemetry + features" if was_online else "ESP32 silent: nothing published")
                if out:
                    link.publish(config.TOPICS["telemetry"], out[0])
                    link.publish(config.TOPICS["features"], out[1])
            time.sleep(0.05)
    except KeyboardInterrupt:
        pass
    finally:
        link.stop()


if __name__ == "__main__":
    main()
