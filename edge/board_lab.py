"""Test Lab on the REAL room: simulated readings go in, the real ESP32 board reacts.

run_esp32.py starts this when the Test Lab page sends an order for the real room, and goes back to
the real sensors on {"live": true}, when the board goes silent, or after 15 minutes without an order.

    forced by hand   only that reading is simulated, everything else stays real
    a story          every reading comes from the story

What stays real, always: the board's own gas alarm, buzzer, LED, fan and fan lock. Simulated gas is
SENT TO the board (cmd/sim), and its own rule decides. The board always counts the worse of real and
simulated gas, so a real leak can never be hidden. Every simulated reading is listed in "simulated",
and the pages label it.
"""
import time
from copy import copy
from types import SimpleNamespace

from edge import camera, config
from edge.run import run_scenario
from edge.run_lab import HOLD_LIMITS, START_STORY, LabControl
from edge.scenario import load_scenario
from edge.sensors import DHT11_MAX_STEP, DHT11_STEPS

ROOM, TOPICS = config.ROOM_ID, config.TOPICS
IDLE_S = 15 * 60                  # a forgotten simulation ends by itself
ALARM_WAIT_S = 45                 # the board keeps its alarm on for 30 s of clean air
MODEL_ONLY = {"co2_ppm", "pm25", "pm10", "outdoor_pm25"}                      # no sensor for these: always simulated
READINGS = ("temp_c", "rh_pct", "noise_db", "voice_ratio", "window_open", "gas_rs_r0")

# A cause changed by hand reaches these readings through physics, so they are simulated then too
CAUSES = {
    "temp_c": {"cooking", "fire", "heat_load_w", "outdoor_temp_c"},
    "rh_pct": {"cooking", "fire", "heat_load_w", "outdoor_temp_c", "outdoor_rh_pct"},
    "noise_db": {"talking", "speech_db"}, "voice_ratio": {"talking"}, "window_open": {"window"},
    "gas_rs_r0": {"cooking", "fire", "gas_leak_lpm"},
}
FAULTY = {"temp": "temp_c", "rh": "rh_pct"}
CLEAN_GAS = 9.7                   # Rs/R0 of clean air is 9.8: below this, gas or smoke is being simulated
REAL_STEPS = {**DHT11_STEPS, "noise_db": 0.0}     # a repeated real value is not a "frozen" sensor


class BoardLink:
    """The board publishes its own alarm, gas level and fan. Nothing simulated may speak for it."""
    BOARD_ONLY = {TOPICS[k] for k in ("safety", "gas", "actuators")}

    def __init__(self, link):
        self.link, self.inbox = link, link.inbox

    @property
    def online(self):
        return self.link.online

    def publish(self, topic, payload):
        if topic in self.BOARD_ONLY:
            return True
        if topic == TOPICS["scenario"]:
            payload = {**payload, "source": "esp32", "lab": True}
        return self.link.publish(topic, payload)


class BoardControl(LabControl):
    def __init__(self, link, speed=20, snapshot=camera.take_snapshot):
        super().__init__(link, speed, snapshot)
        self.active, self.mixed, self.leave = False, True, False
        self.by_hand, self.returning, self.sim_count = set(), set(), {}
        self.locked, self.waiting, self.fan_off_at, self.engine = False, False, None, None
        self.gas_sent, self.gas_at, self.last_order_at = None, 0.0, 0.0

    # ---- start and end ----
    def attach(self, live):
        """The room now shows the real sensors (live = run_esp32.LiveRoom)."""
        self.live, self.board, self.story = live, live.sensors, live.scenario
        self.active, self.leave, self.next_story = False, False, None
        self.values, self.hold, self.camera_people = {}, {}, None

    def first_order(self, order):
        """An order while the real sensors are shown. True = a simulation starts."""
        if not self.board.online():
            self.publish_state()                                  # the page says "board offline"
            return False
        # CO2 and dust have no sensor: they start calm, so only what you change stands out
        self.story, self.leave, self.sim_s = load_scenario(START_STORY), False, 0.0
        self.room = copy(self.live.model)
        self.room.co2_ppm, self.room.pm25 = self.story.initial["co2_ppm"], self.story.initial["pm25"]
        for key in ("temp_c", "rh_pct", "noise_db"):              # go on from what the sensors say now
            if key in self.board.good:
                self._move(key, self.board.good[key], float("inf"))
        self.fan_before = self.live.fan_on
        self.fans[ROOM] = self.live.fan_on
        self.act = SimpleNamespace(fan_on=self.live.fan_on)
        self.mixed, self.by_hand, self.returning, self.sim_count = True, set(), set(), {}
        self.on_message(TOPICS["lab_cmd"], order)
        self.active = self.next_story is not None
        return self.active

    def run(self, log=print):
        """Play until the page wants the real sensors back."""
        link = BoardLink(self.link)
        while not self.leave:
            if self.gases is None:                                # a new story, not a change by hand
                self._wait_for_board()
            self.story, self.next_story = self.next_story or self.story, None
            run_scenario(self.story, link, seed=1, print_every_s=0, log=log, duration_min=24 * 60, control=self)
        self._simulate_gas(None)
        if self.fans.get(ROOM) and not self.fan_before:
            self._board_fan_off()
        self.active = False
        self.publish_state()

    def _wait_for_board(self):
        """After simulated gas the board's alarm (and its fan lock) stays on until the air was clean
        for 30 s. A story that starts now would find the fan locked, so wait for the board."""
        self._simulate_gas(None)
        if not self.locked:
            return
        until, self.waiting = time.monotonic() + ALARM_WAIT_S, True
        self.publish_state()
        while self.locked and not self.leave and time.monotonic() < until:
            while not self.link.inbox.empty():
                topic, msg = self.link.inbox.get()
                if self.wants(topic):
                    self.on_message(topic, msg)
            self.publish_if_due()
            time.sleep(0.05)
        self.waiting = False
        self.publish_state()

    def stop(self):
        if not self.board.online() or time.monotonic() - self.last_order_at > IDLE_S:
            self.leave = True
        return self.leave or super().stop()

    # ---- messages ----
    def wants(self, topic):
        return topic in (TOPICS["esp32"], TOPICS["cmd_fan"]) or super().wants(topic)

    def on_message(self, topic, msg):
        if topic == TOPICS["esp32"]:
            self.board.on_message(msg)
        elif topic == TOPICS["cmd_fan"]:                          # the board obeys it; we only watch the time
            minutes = msg.get("duration_min")
            timed = msg.get("on") is True and isinstance(minutes, (int, float))
            self.fan_off_at = self.sim_s + minutes * 60 if timed else None
        else:
            super().on_message(topic, msg)
        if topic == TOPICS["actuators"]:
            self.act.fan_on = self.fans[ROOM]                     # the real fan moves the simulated air
            self.locked = msg.get("fan_locked") is True

    def on_order(self, order):
        self.last_order_at = time.monotonic()
        order.pop("act_on", None)                                 # this room has the real fan already
        if order.get("live"):
            self.leave = True
        if "play" in order or "fresh" in order:                   # a story: every reading is simulated
            self.mixed, self.by_hand = False, set()
        self.by_hand |= set(order.get("set", {}))

    # ---- the real fan is the room's fan ----
    def _start_fan(self, act, going_on):
        if not going_on and self.fans.get(ROOM):
            self._board_fan_off()                                 # a new story starts with the fan off
        act.fan_on = self.fans.get(ROOM, False)
        self.fan_off_at = 15 * 60 if act.fan_on else None

    def _board_fan_off(self):
        self.link.publish(TOPICS["cmd_fan"], {"on": False, "source": "test_lab"})
        self.fans[ROOM], self.fan_off_at = False, None            # if the board refuses, it says so

    def _fan_timer(self, sim_s):
        """The board times its fan in real minutes. In a story that runs faster, we end it on time."""
        due = self.fan_off_at is not None and sim_s >= self.fan_off_at
        if due and not self.locked and not (self.engine and self.engine.audit.wants_fan_hold()):
            self._board_fan_off()
            self.act.fan_on = False

    # ---- readings ----
    def forced(self):
        """Readings that follow the page: forced themselves, or through a cause changed by hand."""
        out = {f for f, causes in CAUSES.items() if causes & self.by_hand}
        out |= {"gas_rs_r0" if key == "lpg_ppm" else key for key in self.hold}
        return out | {FAULTY[s] for s in self.values.get("faults", {}) if s in FAULTY}

    def simulated(self):
        """Every reading that does not come from a real sensor right now."""
        if not self.mixed:
            return MODEL_ONLY | set(READINGS)
        gas = {"gas_rs_r0"} if self.gas_sent is not None else set()
        return MODEL_ONLY | self.forced() | self.returning | gas

    def after_physics(self, dt_s, sim_s):
        if self.mixed:
            self._follow_sensors(dt_s)
        super().after_physics(dt_s, sim_s)
        self._fan_timer(sim_s)
        gas = self.room.gas_rs_r0
        self._simulate_gas(gas if gas < CLEAN_GAS else None)

    def _follow_sensors(self, dt_s):
        """Readings that are not simulated: the room's air is what the real sensors say. After a forced
        value is let go it moves back step by step, because a jump would look like a broken sensor."""
        if "window" not in self.by_hand:
            self.values["window"] = self.board.window_open
        forced = self.forced()
        if "gas_rs_r0" not in forced:                             # let go: the gas is gone in seconds
            self._move("lpg_ppm", 0, HOLD_LIMITS["lpg_ppm"][2] * dt_s)
        for key in ("temp_c", "rh_pct", "noise_db"):
            real = self.board.good.get(key)
            if key in forced:
                self.returning.add(key)
            elif real is not None:
                step = HOLD_LIMITS[key][2] * dt_s
                if key in self.returning and abs(real - getattr(self.room, key)) > step:
                    self._move(key, real, step)
                else:
                    self.returning.discard(key)
                    self._move(key, real, float("inf"))

    def adjust(self, telemetry, engine):
        """Put the real readings back where nothing is simulated, and label the rest."""
        self.engine, sim = engine, self.simulated()
        for key in READINGS:
            if key not in sim:
                real = self.board.window_open if key == "window_open" else self.board.good.get(key)
                telemetry[key] = telemetry[key] if real is None else real
        real_gas = self.board.read_gas()
        if self.mixed or real_gas < config.GAS_ALARM_RS_R0:       # a real leak counts in a story too
            telemetry["gas_rs_r0"] = min(telemetry["gas_rs_r0"], real_gas)
        telemetry.update(source="esp32", lab=True, simulated=sorted(sim))
        # The real sensors' limits, until a simulated reading has filled the "frozen sensor" window
        real_like = set()
        for key in REAL_STEPS:
            self.sim_count[key] = self.sim_count.get(key, 0) + 1 if key in sim else 0
            if self.mixed and self.sim_count[key] <= config.FLATLINE_SAMPLES:
                real_like.add(key)
        engine.coarse_steps = {k: v for k, v in REAL_STEPS.items() if k in real_like}
        engine.max_step = {**config.MAX_STEP_5S, **{k: v for k, v in DHT11_MAX_STEP.items() if k in real_like}}

    def extra_features(self):
        sim = self.simulated()
        real_sensors = {"temp": "temp_c", "rh": "rh_pct", "noise": "noise_db", "gas": "gas_rs_r0"}
        return {**super().extra_features(),
                "fault_missing": [s for s in self.board.missing() if real_sensors.get(s) not in sim]}

    def _simulate_gas(self, ratio):
        """Tell the board how much gas to pretend. Repeated, because the board forgets it after 5 s."""
        now = time.monotonic()
        if ratio is None:
            if self.gas_sent is None:
                return
        elif self.gas_sent is not None and abs(ratio - self.gas_sent) < 0.05 * self.gas_sent and now - self.gas_at < 1:
            return
        elif self.gas_sent is not None and self.speed and now - self.gas_at < 0.1:
            return                                                # at most 10 a second
        self.gas_sent, self.gas_at = ratio, now
        self.link.publish(TOPICS["cmd_sim"], {"gas_rs_r0": None if ratio is None else round(ratio, 3)})

    # ---- what the page shows ----
    def state(self):
        board = {"real_board": True, "board_online": self.board.online()}
        if self.active or self.next_story:
            return {**super().state(), **board, "waiting": self.waiting, "simulated": sorted(self.simulated())}
        live = self.live.scenario
        return {"room": ROOM, "mode": "live", **board, "story": live.name, "label": "Real sensors",
                "t_min": 0, "minutes": None, "finished": False, "speed": self.speed, "act_on": None,
                "values": {**vars(live.drivers_at(0)), "window": self.board.window_open}, "hold": {}, "simulated": sorted(MODEL_ONLY)}
