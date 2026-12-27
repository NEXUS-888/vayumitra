"""Test Lab room: a simulated room you control from a web page (node-red/public/lab.html).

    docker compose -f docker-compose.yml -f docker-compose.lab.yml up -d --build
    then open http://localhost:1880/copilot/lab.html

The page sends orders over MQTT (vayumitra/<room>/lab/cmd). Any mix of these in one message:
    {"play": "lpg_leak"}                      play one of the stories in scenarios/
    {"set": {"people": 8, "window": false}}   change what is happening in the room
    {"hold": {"co2_ppm": 1800}}               force a reading and keep it there (null = let go)
    {"camera_people": 1}                      what the camera counts
    {"speed": 20}                             simulated seconds per real second
    {"fresh": true}                           start from a clean, normal room first
    {"act_on": "room1"}                       let a real room's fan copy this room's fan (null = stop)
    {"live": true}                            real room only: back to the real sensors

Only the INPUT is under your control. The gas alarm, the features, the rules, the AI checks and
the fan lock are the same code as always, and no order can switch the alarm off.
A room changed by hand plays as the story "custom": it has no recorded AI answers, so nothing old
is ever shown as if it belonged to your values.
A test room may ask a real board to switch its FAN, with the same command Node-RED uses. The board
still refuses while its own gas alarm has the fan locked. Simulating on the real room: board_lab.py.
"""
import argparse
import math
import os
import re
import threading
import time
from dataclasses import asdict

from edge import camera, config
from edge.mqtt_link import MqttLink
from edge.room_model import Drivers, saturation_vapour_g_m3
from edge.run import iso, run_scenario
from edge.scenario import list_scenarios, load_scenario

CUSTOM = "custom"
START_STORY = "normal_day"
SPEEDS = (1, 5, 20, 60)
PHOTO = "small_group.jpg"
REAL_FAN_MIN, REAL_FAN_REPEAT_S = 10, 240     # the real fan's own timer, renewed while it copies us

# What can be set by hand: lowest and highest value
SET_LIMITS = {
    "people": (0, 15), "talking": (0, 1), "speech_db": (45, 80), "heat_load_w": (0, 3000),
    "gas_leak_lpm": (0, 10), "fan_efficiency": (0.1, 1), "outdoor_temp_c": (5, 48),
    "outdoor_rh_pct": (10, 100), "outdoor_pm25": (0, 500),
}
SWITCHES = ("window", "cooking", "fire")
FAULT_SENSORS, FAULT_KINDS = ("co2", "temp", "rh", "pm25"), ("freeze", "spike")

# What can be forced: lowest value, highest value, and how much the room may change per second.
# The speed limit keeps a forced value believable: a jump would (rightly) count as a broken sensor.
HOLD_LIMITS = {
    "co2_ppm": (400, 5000, 40), "temp_c": (10, 45, 0.2), "rh_pct": (10, 100, 1),
    "pm25": (0, 1000, 40), "noise_db": (30, 100, 1000), "lpg_ppm": (0, 10000, 200),
}


def _number(value, low, high):
    """The value inside its limits, or None if it is not a normal number."""
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        return None
    return min(high, max(low, value))


def clean_order(msg):
    """Keep only known, valid parts of an order. Anything else is ignored."""
    order = {}
    if isinstance(msg.get("play"), str) and msg["play"] in list_scenarios():
        order["play"] = msg["play"]
    for key in ("fresh", "live"):
        if msg.get(key) is True:
            order[key] = True

    changes = {}
    for key, value in (msg["set"] if isinstance(msg.get("set"), dict) else {}).items():
        if key in SWITCHES and isinstance(value, bool):
            changes[key] = value
        elif key in SET_LIMITS and _number(value, *SET_LIMITS[key]) is not None:
            number = _number(value, *SET_LIMITS[key])
            changes[key] = round(number) if key == "people" else number
        elif key == "faults" and isinstance(value, dict) and all(
                s in FAULT_SENSORS and k in FAULT_KINDS for s, k in value.items()):
            changes[key] = dict(value)
    if changes:
        order["set"] = changes

    hold = {}
    for key, value in (msg["hold"] if isinstance(msg.get("hold"), dict) else {}).items():
        if key in HOLD_LIMITS:
            number = _number(value, *HOLD_LIMITS[key][:2])
            if value is None or number is not None:
                hold[key] = number
    if hold:
        order["hold"] = hold

    if _number(msg.get("camera_people"), 0, 30) == msg.get("camera_people") is not None:
        order["camera_people"] = round(msg["camera_people"])
    real = msg.get("act_on", "")
    if real is None or (isinstance(real, str) and re.fullmatch(config.ROOM_ID_PATTERN, real)
                        and real not in (config.ROOM_ID, "building")):
        order["act_on"] = real
    if not isinstance(msg.get("speed"), (bool, list, dict)) and msg.get("speed") in SPEEDS:
        order["speed"] = msg["speed"]
    return order


class CustomStory:
    """A story written live by the page. Same interface as edge/scenario.py: Scenario."""
    name, description, photo, duration_min = CUSTOM, "Set by hand in the Test Lab.", PHOTO, 24 * 60

    def __init__(self, control, initial):
        self.control, self.initial = control, initial

    def drivers_at(self, t_min):
        return Drivers(**self.control.values)

    def phase_index(self, t_min):
        return self.control.changes                # every change is announced as a new phase

    def phase_label(self, t_min):
        return self.control.describe()


class LabControl:
    """Holds the orders. run_scenario() asks it what to do on every step."""

    def __init__(self, link, speed=20, snapshot=camera.take_snapshot):
        self.link, self.speed, self.snapshot = link, speed, snapshot
        self.story = load_scenario(START_STORY)
        self.values, self.hold, self.changes = {}, {}, 0
        self.next_story = None
        self.camera_people, self.photo_due = None, False       # head count set by hand, if any
        self.room, self.origin, self.sim_s, self.gases = None, None, 0.0, None
        self.fan_was_on = False
        self.act, self.real_room, self.real_on, self.real_at = None, None, False, 0.0
        self.fans, self.give_back = {}, None       # room -> fan as reported; the real fan before we took over
        self._state_at = self._info_at = -math.inf

    # ---- called by run_scenario() ----
    def begin(self, room, origin, act):
        self.room, self.origin, self.act, self.sim_s = room, origin, act, 0.0
        if self.gases:                             # same air as a moment ago: gas and smoke stay too
            room.lpg_ppm, room.smoke_ppm, room.pm10 = self.gases
        self._start_fan(act, going_on=self.gases is not None)
        self.gases = None

    def _start_fan(self, act, going_on):
        if going_on and self.fan_was_on:           # the fan keeps running, on a new timer
            act.set_fan(True, source="test_lab")
            self.link.inbox.put((config.TOPICS["cmd_fan"], {"on": True, "duration_min": 15, "source": "test_lab"}))

    def stop(self):
        """True when another story must start."""
        return self.next_story is not None

    def after_physics(self, dt_s, sim_s):
        self.sim_s = sim_s
        for key, target in self.hold.items():
            self._move(key, target, HOLD_LIMITS[key][2] * dt_s)
        self._copy_fan()
        if self.photo_due:                         # taken here, so it belongs to the new situation
            threading.Thread(target=self._photo, args=(self.camera_people,), daemon=True).start()
            self.photo_due = False
        self.publish_if_due()

    def wants(self, topic):
        """Lab orders, fan reports, and photo requests while the head count is set by hand."""
        return topic == config.TOPICS["lab_cmd"] or topic.endswith("/actuators") or (
            topic == config.TOPICS["camera_request"] and self.camera_people is not None)

    def on_message(self, topic, msg):
        if topic == config.TOPICS["camera_request"]:
            self.photo_due = True
            return
        if topic.endswith("/actuators"):           # a room reports its fan
            self.fans[topic.split("/")[1]] = msg.get("fan_on") is True
            return
        order = clean_order(msg)
        self.on_order(order)
        self.speed = order.get("speed", self.speed)
        if "act_on" in order and order["act_on"] != self.real_room:
            self._let_go()                         # of the old one first
            self.real_room = order["act_on"]
        if "play" in order:
            self.values, self.hold, self.camera_people = {}, {}, None
            self.next_story = load_scenario(order["play"])
        if "fresh" in order:
            self.camera_people = None
        if "camera_people" in order:
            self.camera_people, self.photo_due = order["camera_people"], True
        if order.keys() & {"fresh", "set", "hold", "camera_people"}:
            self._change(order)
        self.publish_state()

    # ---- changed by board_lab.py ----
    def on_order(self, order):
        pass

    def adjust(self, telemetry, engine):
        pass

    def extra_features(self):
        return {"lab_speed": self.speed}           # Node-RED: no live Gemini calls while time runs fast

    # ---- the real fan ----
    def _copy_fan(self):
        """The real fan does what this room's fan does. An order is sent only when something changes."""
        want = self.real_room is not None and self.act.fan_on
        if want != self.real_on or (want and time.monotonic() - self.real_at > REAL_FAN_REPEAT_S):
            self._switch_real(want)
        elif not want and self.story.name == START_STORY:
            self._let_go()                         # back to normal

    def _let_go(self):
        """Leave the real fan as we found it: its own room may need it."""
        self._switch_real(bool(self.give_back))
        self.real_on, self.give_back = False, None

    def _switch_real(self, on):
        if not (on or self.real_on):
            return                                 # never switch off a fan we did not switch on
        if self.give_back is None:
            self.give_back = self.fans.get(self.real_room, False)
        order = {"on": True, "duration_min": REAL_FAN_MIN} if on else {"on": False}
        self.link.publish(config.topics_for(self.real_room)["cmd_fan"], {**order, "source": "test_lab"})
        self.real_on, self.real_at = on, time.monotonic()

    # ---- helpers ----
    def _change(self, order):
        base = self.next_story or self.story       # a story ordered a moment ago counts already
        already_custom = base.name == CUSTOM and "fresh" not in order
        if "fresh" in order:
            base, self.hold = load_scenario(START_STORY), {}
        if not already_custom:                     # first change by hand: go on from this moment
            self.values = asdict(base.drivers_at(self.sim_s / 60 if base is self.story else 0))
            self.next_story = CustomStory(self, self._air_now() if base is self.story else base.initial)
        self.values.update(order.get("set", {}))
        for key, target in order.get("hold", {}).items():
            if target is None:
                self.hold.pop(key, None)
            else:
                self.hold[key] = target
        self.changes += 1

    def _air_now(self):
        r = self.room
        self.gases = (r.lpg_ppm, r.smoke_ppm, r.pm10)
        self.fan_was_on = self.act.fan_on
        return {"co2_ppm": r.co2_ppm, "temp_c": r.temp_c, "rh_pct": r.rh_pct, "pm25": r.pm25}

    def _move(self, key, target, step):
        """Move the room's air toward the forced value, at most `step` at a time, then keep it there."""
        now = getattr(self.room, key)
        value = now + max(-step, min(step, target - now))
        if key == "rh_pct":
            self.room.water_g_m3 = value / 100 * saturation_vapour_g_m3(self.room.temp_c)
        else:
            setattr(self.room, key, value)

    def _photo(self, people):
        """A real (stock) photo with faces blurred; only the head count is yours."""
        try:
            snap = self.snapshot("meeting_room.jpg", scenario=f"{config.ROOM_ID}_{CUSTOM}")
        except Exception as err:                   # a camera problem must never stop the room
            print(f"camera error: {err}")
            return
        self.link.publish(config.TOPICS["camera_snapshot"], {
            "ts": iso(self.origin, self.sim_s), "room": config.ROOM_ID, **snap,
            "people_count": people, "source": "test_lab"})

    def describe(self):
        v = {**asdict(Drivers()), **self.values}
        parts = [f"{v['people']} {'person' if v['people'] == 1 else 'people'}", f"window {'open' if v['window'] else 'shut'}"]
        parts += [word for key, word in (("cooking", "cooking"), ("fire", "pan fire")) if v[key]]
        if v["gas_leak_lpm"]:
            parts.append(f"gas leak {v['gas_leak_lpm']:g} L/min")
        parts += [f"{sensor.upper()} sensor {'frozen' if kind == 'freeze' else 'glitch'}" for sensor, kind in v["faults"].items()]
        names = {"co2_ppm": "CO2 {:g} ppm", "temp_c": "{:g} C", "rh_pct": "humidity {:g}%", "pm25": "PM2.5 {:g}",
                 "noise_db": "noise {:g} dBA", "lpg_ppm": "LPG {:g} ppm"}
        parts += ["forced to " + names[key].format(value) for key, value in self.hold.items()]
        if self.camera_people is not None:
            parts.append(f"camera counts {self.camera_people}")
        return "Test Lab, set by hand: " + ", ".join(parts)

    # ---- what the page shows ----
    def publish_if_due(self):
        if time.monotonic() - self._state_at >= 1:
            self.publish_state()

    def publish_state(self):
        now = time.monotonic()
        self._state_at = now
        self.link.publish(config.TOPICS["lab_state"], self.state())
        if now - self._info_at >= 10:              # repeated, so a restarted broker gets it back
            self._info_at = now
            self.link.publish(config.TOPICS["lab_info"], room_info())

    def state(self):
        story = self.next_story or self.story
        t_min = 0.0 if self.next_story else self.sim_s / 60
        by_hand = story.name == CUSTOM
        return {
            "room": config.ROOM_ID, "mode": "custom" if by_hand else "story", "story": story.name,
            "label": story.phase_label(t_min), "t_min": round(t_min, 1),
            "minutes": None if by_hand else story.duration_min,
            "finished": not by_hand and t_min >= story.duration_min,
            "speed": self.speed, "act_on": self.real_room, "values": asdict(story.drivers_at(t_min)), "hold": dict(self.hold)}


def room_info():
    """The list of stories for the page, straight from scenarios/*.yaml."""
    stories = []
    for name in list_scenarios():
        s = load_scenario(name)
        stories.append({"name": name, "description": " ".join(s.description.split()), "minutes": s.duration_min,
                        "expected": {k: s.expected.get(k, d) for k, d in
                                     (("alarm", False), ("events", []), ("allowed_events", []))}})
    return {"room": config.ROOM_ID, "room_name": config.ROOM_NAME, "stories": stories, "speeds": list(SPEEDS),
            "set_limits": SET_LIMITS, "hold_limits": {k: v[:2] for k, v in HOLD_LIMITS.items()}}


def run(control, link, log=print):
    """Play stories forever. Each one keeps going after its end until the page orders another."""
    while True:
        run_scenario(control.story, link, seed=1, print_every_s=0, log=log, duration_min=24 * 60, control=control)
        control.story, control.next_story = control.next_story or control.story, None


def main():
    p = argparse.ArgumentParser(description="VayuMitra Test Lab room")
    p.add_argument("--host", default=os.environ.get("MQTT_HOST", "localhost"))
    p.add_argument("--port", type=int, default=int(os.environ.get("MQTT_PORT", 1883)))
    args = p.parse_args()
    link = MqttLink(args.host, args.port, client_id=f"vayumitra-edge-{config.ROOM_ID}",
                    subscribe=[config.TOPICS[k] for k in ("cmd_fan", "camera_request", "lab_cmd")]
                    + ["vayumitra/+/actuators"])
    link.start()
    try:
        run(LabControl(link), link)
    except KeyboardInterrupt:
        pass
    finally:
        link.stop()


if __name__ == "__main__":
    main()
