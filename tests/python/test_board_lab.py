"""Test Lab on the REAL room (edge/board_lab.py): simulated readings go in, the real board reacts.

FakeBoard plays the ESP32: it owns the alarm, the buzzer and the fan, exactly like the firmware.
"""
import json
import queue
import shutil
from datetime import datetime, timezone
from types import SimpleNamespace

import pytest

from edge import config
from edge.actuators import Actuators
from edge.board_lab import BoardControl
from edge.config import TOPICS
from edge.run_esp32 import LiveRoom, back_to_real
from edge.run_lab import clean_order
from edge.safety import SafetyMonitor
from edge.scenario import load_scenario

REAL = {"temp_c": 28.6, "rh_pct": 45, "noise_db": 48.0, "voice_ratio": 0.1, "window_open": True, "gas_rs_r0": 9.6}


class Done(Exception):
    pass


class FakeBoard:
    """`orders` = [(simulated second, what the page sends)]. {"real": {...}} changes a real reading."""
    online = True

    def __init__(self, orders, minutes, fan_on=False):
        self.inbox, self.sent, self.board_said = queue.Queue(), [], []
        self.orders, self.minutes, self.sim_s, self.silent = list(orders), minutes, 0, False
        self.real, self.act = dict(REAL), Actuators()
        self.act.fan_on = fan_on
        self.safety = SafetyMonitor(self.act, publish=lambda t, p: self.say("safety", p) or True)
        self.say("esp32", self.real), self.say_fan()

    def say(self, kind, payload):
        payload = {"room": config.ROOM_ID, **payload}
        self.board_said.append((TOPICS[kind], {"ts": datetime.now(timezone.utc).isoformat(), **payload}))
        self.inbox.put((TOPICS[kind], payload))

    def say_fan(self):
        self.say("actuators", self.act.snapshot())

    def publish(self, topic, payload):
        json.dumps(payload, allow_nan=False)
        self.sent.append((topic, payload))
        if topic == TOPICS["cmd_fan"]:
            self.order_fan(payload)
        elif topic == TOPICS["cmd_sim"] and payload["gas_rs_r0"] is not None:
            for _ in range(2):                                   # the rule on the board: 2 samples in a row
                self.safety.on_gas_sample(min(payload["gas_rs_r0"], self.real["gas_rs_r0"]), self.sim_s)
            self.say_fan()
        elif topic == TOPICS["telemetry"]:
            self.next_orders()
        return True

    def order_fan(self, payload):
        self.inbox.put((TOPICS["cmd_fan"], payload))             # the broker repeats it to everyone
        self.act.set_fan(payload["on"], source="x")
        self.say_fan()

    def next_orders(self):
        while self.orders and self.orders[0][0] <= self.sim_s:
            order = self.orders.pop(0)[1]
            if "fan" in order:
                self.order_fan(order["fan"])
            elif "real" in order:
                self.real.update(order["real"])
            elif "silent" in order:
                self.silent = True
            else:
                self.inbox.put((TOPICS["lab_cmd"], order))
        if not self.silent:
            self.say("esp32", self.real)
        self.sim_s += 5
        if self.sim_s >= self.minutes * 60:
            raise Done

    def of(self, kind):
        return [p for t, p in self.sent if t == TOPICS[kind]]


def play(first, orders=(), minutes=6, **kw):
    """The real room gets its first order while it shows the real sensors."""
    board = FakeBoard(orders, minutes, **kw)
    live = LiveRoom(load_scenario("live/esp32_live"))
    live.on_message("esp32", board.real)
    live.fan_on = board.act.fan_on
    control = BoardControl(board, speed=0, snapshot=lambda photo, scenario: {"file": "x.jpg", "people_count": 3, "faces_blurred": 3})
    board.control = control
    control.attach(live)
    board.ended = False
    if control.first_order(first):
        try:
            control.run(log=lambda *a, **k: None)
            board.ended = True
        except Done:
            pass
    return board


def test_only_the_forced_reading_is_simulated_the_others_stay_real():
    b = play({"hold": {"temp_c": 36}})
    last = b.of("telemetry")[-1]
    assert last["temp_c"] == pytest.approx(36, abs=0.5)
    assert (last["rh_pct"], last["noise_db"], last["window_open"]) == (45, 48.0, True)
    assert "temp_c" in last["simulated"] and "rh_pct" not in last["simulated"] and "noise_db" not in last["simulated"]
    assert last["source"] == "esp32" and last["lab"] is True


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
def test_forced_heat_is_reported_as_heat_not_as_the_rooms_own_stale_air_story():
    from test_lab_situations import RULES_JS, node
    b = play({"hold": {"temp_c": 36}}, minutes=10)
    assert b.of("telemetry")[-1]["co2_ppm"] < 800                # calm air: only the heat was changed
    assert set(node(RULES_JS, [m for m in b.sent if m[0] == TOPICS["features"]])) == {"heat_discomfort"}


def test_real_changes_still_come_through_next_to_a_forced_value():
    b = play({"hold": {"temp_c": 36}}, [(120, {"real": {"window_open": False, "rh_pct": 60, "noise_db": 66.0}})])
    last = b.of("telemetry")[-1]
    assert (last["rh_pct"], last["noise_db"], last["window_open"]) == (60, 66.0, False)


def test_forcing_and_releasing_never_looks_like_a_broken_sensor():
    b = play({"hold": {"temp_c": 45, "rh_pct": 90, "noise_db": 80}},
             [(200, {"hold": {"temp_c": None, "rh_pct": None, "noise_db": None}})], minutes=14)
    assert all(f["fault_jump"] == [] and f["fault_flatline"] == [] for f in b.of("features"))
    last = b.of("telemetry")[-1]
    assert (last["temp_c"], last["rh_pct"], last["noise_db"]) == (28.6, 45, 48.0)
    assert sorted(last["simulated"]) == ["co2_ppm", "outdoor_pm25", "pm10", "pm25"]


def test_after_an_order_for_another_story_the_old_one_sends_no_more_readings(monkeypatch):
    """That last reading would mix both stories, and could look like a frozen or jumping sensor."""
    mark = []

    def after_physics(self, dt_s, sim_s, real=BoardControl.after_physics):
        real(self, dt_s, sim_s)
        if round(sim_s, 1) == 300 and not mark:              # the order arrives in the same step as a reading
            self.link.inbox.put((TOPICS["lab_cmd"], {"play": "normal_day"}))
            mark.append(len(self.link.sent))
    monkeypatch.setattr(BoardControl, "after_physics", after_physics)
    b = play({"hold": {"co2_ppm": 3000}}, minutes=8)
    later = [p["scenario"] for t, p in b.sent[mark[0]:] if t == TOPICS["telemetry"]]
    assert later and set(later) == {"normal_day"}


def test_a_story_simulates_every_reading_and_says_so():
    b = play({"play": "heat_humidity_afternoon"})
    last = b.of("telemetry")[-1]
    assert last["scenario"] == "heat_humidity_afternoon"
    assert {"temp_c", "rh_pct", "noise_db", "window_open", "co2_ppm", "gas_rs_r0"} <= set(last["simulated"])


def test_the_laptop_never_speaks_for_the_board():
    b = play({"play": "lpg_leak"}, minutes=12)
    for kind in ("safety", "gas", "actuators"):
        assert b.of(kind) == [], kind


def test_simulated_gas_goes_to_the_board_which_raises_its_own_alarm():
    b = play({"hold": {"lpg_ppm": 3000}}, [(150, {"hold": {"lpg_ppm": None}})], minutes=30)
    assert min(p["gas_rs_r0"] for p in b.of("cmd_sim") if p["gas_rs_r0"]) < 0.8
    assert any(t == TOPICS["safety"] and p["alarm"] for t, p in b.board_said) and b.act.fan_locked
    assert b.of("cmd_sim")[-1]["gas_rs_r0"] is None          # gas gone: tell the board at once


def test_without_simulated_gas_the_board_gets_no_gas_order():
    assert play({"hold": {"co2_ppm": 1800}}).of("cmd_sim") == []


def test_real_gas_is_never_hidden_by_the_lab():
    b = play({"hold": {"co2_ppm": 1800}}, [(60, {"real": {"gas_rs_r0": 0.4}})])
    assert b.of("telemetry")[-1]["gas_rs_r0"] == 0.4


def test_a_story_starts_with_the_fan_off_but_a_change_by_hand_leaves_it():
    assert play({"play": "normal_day"}, minutes=2, fan_on=True).of("cmd_fan")[0]["on"] is False
    assert play({"hold": {"co2_ppm": 1800}}, minutes=2, fan_on=True).of("cmd_fan") == []


def test_the_real_fan_moves_the_simulated_air_and_stops_when_the_stories_timer_ends():
    b = play({"play": "crowded_meeting"}, [(480, {"fan": {"on": True, "duration_min": 10, "source": "ai"}})], minutes=25)
    on = [i * 5 for i, f in enumerate(b.of("features")) if f["fan_on"]]
    assert 480 <= on[0] <= 495 and 1080 <= on[-1] <= 1095      # 10 minutes of the story, not of the clock
    assert b.act.fan_on is False


def test_after_simulated_gas_the_next_story_waits_until_the_board_unlocks_its_fan(monkeypatch):
    from edge import board_lab
    slept = []

    def sleep(seconds):                                      # 30 s of clean air on the board
        slept.append(seconds)
        if len(slept) == 20:
            BOARD[0].act.unlock_fan()
            BOARD[0].say_fan()
    BOARD = []
    monkeypatch.setattr(board_lab.time, "sleep", sleep)
    monkeypatch.setattr(FakeBoard, "next_orders", lambda self, real=FakeBoard.next_orders: (BOARD or BOARD.append(self), real(self)))
    b = play({"play": "lpg_leak"}, [(600, {"play": "clogged_fan"})], minutes=20)
    assert len(slept) >= 20
    waiting = [s for s in b.of("lab_state") if s.get("waiting")]
    assert waiting and waiting[-1]["story"] == "clogged_fan"
    assert b.of("cmd_sim")[-1]["gas_rs_r0"] is None and b.of("telemetry")[-1]["scenario"] == "clogged_fan"


def test_back_to_the_real_sensors():
    b = play({"play": "lpg_leak"}, [(500, {"live": True})], minutes=30)
    assert b.ended and b.of("cmd_sim")[-1]["gas_rs_r0"] is None
    assert b.of("lab_state")[-1]["mode"] == "live"


def test_the_fan_is_left_as_it_was_found():
    on_by_lab = [(60, {"real": {}}), (100, {"live": True})]
    b = FakeBoard([], 1)
    assert play({"play": "normal_day"}, on_by_lab, minutes=30).act.fan_on is False
    kept = play({"hold": {"co2_ppm": 1500}}, [(100, {"live": True})], minutes=30, fan_on=True)
    assert kept.ended and kept.act.fan_on is True and b.act.fan_on is False


def test_a_silent_board_ends_the_simulation():
    b = play({"hold": {"co2_ppm": 1800}}, [(60, {"silent": True})], minutes=400)
    b.control.board.clock = lambda: 10 ** 9                 # 15 s without a word
    assert not b.control.board.online()
    assert b.control.stop()


def test_no_simulation_without_a_board():
    board = FakeBoard([], 1)
    control = BoardControl(board, speed=0)
    control.attach(LiveRoom(load_scenario("live/esp32_live")))    # the board has not said anything yet
    assert control.first_order({"play": "lpg_leak"}) is False
    assert board.of("lab_state")[-1]["mode"] == "live" and board.of("lab_state")[-1]["board_online"] is False


def test_afterwards_the_real_room_starts_its_story_again():
    b = play({"play": "lpg_leak"}, [(100, {"live": True})], minutes=30)
    before = b.control.live
    room = back_to_real(before.scenario, before, b.control)
    room.last_tick -= 5
    telemetry, features = room.tick()
    assert telemetry["temp_c"] == 28.6 and telemetry["simulated"] == ["co2_ppm", "pm25", "pm10", "outdoor_pm25"]
    assert features["run_id"] != before.run_id and features["fault_missing"] == []
    assert b.control.state()["mode"] == "live"


def test_the_program_itself_simulates_and_then_returns_to_the_real_sensors(monkeypatch):
    """run_esp32.main() as it runs in the container; only the broker and the clock are fake."""
    from edge import run_esp32
    board = FakeBoard([(30, {"live": True})], minutes=60)
    board.start = board.stop = lambda: None
    monkeypatch.setattr(run_esp32, "MqttLink", lambda *a, **k: board)
    monkeypatch.setattr(run_esp32.argparse.ArgumentParser, "parse_args",
                        lambda self: SimpleNamespace(scenario="live/esp32_live", host="x", port=1))
    monkeypatch.setattr(config, "TELEMETRY_PERIOD_S", 0.02)
    monkeypatch.setattr(run_esp32.BoardControl, "publish_if_due", lambda self: None)
    board.inbox.put((TOPICS["lab_cmd"], {"play": "lpg_leak", "speed": 60}))
    real_publish = board.publish

    def publish(topic, payload):                             # stop after a few real readings at the end
        real_publish(topic, payload)
        names = [t["scenario"] for t in board.of("telemetry")]
        if "lpg_leak" in names and names[-1] == "esp32_live":
            raise KeyboardInterrupt
        return True
    board.publish = publish
    run_esp32.main()
    names = [t["scenario"] for t in board.of("telemetry")]
    assert "lpg_leak" in names and names[-1] == "esp32_live"
    assert board.of("scenario")[-1]["name"] == "esp32_live"   # the pages are told, too


def test_a_forgotten_simulation_ends_by_itself():
    b = play({"hold": {"co2_ppm": 1800}}, minutes=2)
    assert not b.control.stop()
    b.control.last_order_at -= 16 * 60
    assert b.control.stop()


def test_a_speed_change_alone_does_not_start_a_simulation():
    assert play({"speed": 60}).sent and play({"speed": 60}).of("telemetry") == []


@pytest.mark.parametrize("bad", [{"live": 1}, {"live": "yes"}, {"live": False}])
def test_only_a_real_yes_means_live(bad):
    assert "live" not in clean_order(bad)


@pytest.mark.skipif(not shutil.which("node"), reason="needs Node.js")
@pytest.mark.parametrize("name,minutes", [("heat_humidity_afternoon", 6), ("sensor_fault", 14), ("lpg_leak", 12),
                                          ("kitchen_smoke", 10), ("monsoon_muggy", 6), ("normal_day", 20)])
def test_stories_cause_the_same_events_as_in_a_simulated_room(name, minutes):
    from test_lab_situations import RULES_JS, node
    b = play({"play": name}, minutes=minutes)
    expected = load_scenario(name).expected
    lines = [m for m in b.sent if m[0] == TOPICS["features"]]
    alarms = [m for m in b.board_said if m[0] == TOPICS["safety"] and m[1]["alarm"]]
    if alarms:                                             # the board's alarm arrives while the gas is there
        at = next(i for i, m in enumerate(lines) if m[1]["gas_rs_r0"] < 0.8)
        lines.insert(at + 1, alarms[0])
    seen = set(node(RULES_JS, lines))
    assert set(expected["events"]) <= seen <= set(expected["events"]) | set(expected.get("allowed_events", []))
    assert bool(alarms) is expected["alarm"]
