"""The Test Lab room (edge/run_lab.py): orders from the page change the room, never the safety rule."""
import inspect
import json
import queue

import pytest

from edge import config, run_esp32
from edge.config import TOPICS, topics_for
from edge.run_lab import LabControl, clean_order, run
from edge.scenario import list_scenarios


class Done(Exception):
    pass


class LabLink:
    """A fake broker. `orders` = [(simulated second, order)], sent as the page would send them."""
    online = True

    def __init__(self, orders, minutes):
        self.inbox, self.sent = queue.Queue(), []
        self.orders, self.minutes, self.sim_s = list(orders), minutes, 0

    def publish(self, topic, payload):
        json.dumps(payload, allow_nan=False)
        self.sent.append((topic, payload))
        if topic == TOPICS["telemetry"]:
            while self.orders and self.orders[0][0] <= self.sim_s:
                kind, order = "lab_cmd", self.orders.pop(0)[1]
                if "fan" in order:
                    kind, order = "cmd_fan", order["fan"]
                elif "ask_photo" in order:
                    kind = "camera_request"
                elif "board" in order:              # the real board reports its fan
                    self.inbox.put((topics_for("room9")["actuators"], {"fan_on": order["board"]}))
                    continue
                self.inbox.put((TOPICS[kind], order))
            self.sim_s += 5
            if self.sim_s >= self.minutes * 60:
                raise Done
        return True

    def of(self, kind):
        return [p for t, p in self.sent if t == TOPICS[kind]]


def fake_photo(photo, scenario):
    return {"file": "x.jpg", "people_count": 9, "faces_blurred": 9}


def lab(orders, minutes=10):
    """Play orders at full speed (the photo is faked: blurring a real one takes longer than the whole test)."""
    link = LabLink(orders, minutes)
    with pytest.raises(Done):
        run(LabControl(link, speed=0, snapshot=fake_photo), link, log=lambda *a, **k: None)
    return link


def test_play_starts_another_story():
    link = lab([(60, {"play": "lpg_leak"})], minutes=3)
    names = [p["name"] for p in link.of("scenario")]
    assert names[0] == "normal_day" and "lpg_leak" in names


def test_changing_the_situation_changes_the_readings():
    link = lab([(30, {"set": {"people": 10, "window": False}})], minutes=8)
    tel = link.of("telemetry")
    assert tel[-1]["scenario"] == "custom" and tel[-1]["window_open"] is False
    assert tel[-1]["co2_ppm"] > tel[0]["co2_ppm"] + 300


def test_a_hand_made_story_never_reuses_recorded_ai_answers():
    assert "custom" not in list_scenarios()          # recorded/ is looked up by story name


def test_a_change_continues_from_the_air_that_is_in_the_room():
    link = lab([(0, {"play": "crowded_meeting"}), (600, {"set": {"people": 6}})], minutes=14)
    tel = link.of("telemetry")
    i = next(i for i, t in enumerate(tel) if i and t["scenario"] == "custom")
    assert abs(tel[i]["co2_ppm"] - tel[i - 1]["co2_ppm"]) < 60


def test_a_forced_reading_is_reached_without_a_false_sensor_fault():
    want = {"co2_ppm": 1800, "temp_c": 33, "rh_pct": 80, "pm25": 200, "noise_db": 70}
    link = lab([(30, {"hold": want})], minutes=6)
    last = link.of("telemetry")[-1]
    for key, value in want.items():
        assert last[key] == pytest.approx(value, rel=0.15), key
    assert all(f["fault_jump"] == [] and f["fault_flatline"] == [] for f in link.of("features"))


def test_a_released_reading_follows_physics_again():
    link = lab([(0, {"hold": {"co2_ppm": 2500}}), (240, {"hold": {"co2_ppm": None}})], minutes=20)
    assert link.of("telemetry")[-1]["co2_ppm"] < 1500            # window open: fresh air clears it


def test_forced_gas_rings_the_real_alarm_and_nobody_can_switch_the_fan():
    link = lab([(30, {"hold": {"lpg_ppm": 3000}}), (120, {"fan": {"on": True, "duration_min": 10}})], minutes=4)
    assert any(s["alarm"] for s in link.of("safety"))
    assert link.of("actuators")[-1] == {**link.of("actuators")[-1], "buzzer": True, "fan_locked": True, "fan_on": False}


def test_playing_a_story_clears_everything_set_by_hand():
    link = lab([(0, {"hold": {"co2_ppm": 3000}}), (60, {"play": "normal_day"})], minutes=4)
    state = link.of("lab_state")[-1]
    assert state["mode"] == "story" and state["hold"] == {}
    assert link.of("telemetry")[-1]["co2_ppm"] < 900


def test_camera_count_is_marked_as_test_lab():
    link = lab([(30, {"fresh": True, "set": {"people": 8, "window": False}, "camera_people": 1})], minutes=20)
    snap = link.of("camera_snapshot")[-1]
    assert snap["people_count"] == 1 and snap["source"] == "test_lab"


@pytest.mark.parametrize("bad", [
    {"play": "../../etc/passwd"}, {"play": 5}, {"set": {"people": "ten"}}, {"set": {"people": float("nan")}},
    {"set": {"people": True}}, {"set": {"window": "yes"}}, {"set": {"nonsense": 1}}, {"set": [1]},
    {"set": {"faults": {"co2": "explode"}}}, {"set": {"faults": {"gas": "freeze"}}}, {"set": {"faults": "co2"}},
    {"hold": {"co2_ppm": "high"}}, {"hold": {"alarm": 0}}, {"speed": 0}, {"speed": 9999}, {"speed": [1]},
    {"camera_people": -3}, {"camera_people": "x"}, {}, {"alarm": False}, {"play": ["normal_day"]},
])
def test_bad_orders_are_ignored(bad):
    assert clean_order(bad) == {}


def test_numbers_are_kept_inside_safe_limits():
    order = clean_order({"set": {"people": 500, "gas_leak_lpm": -2}, "hold": {"co2_ppm": 10 ** 9}})
    assert order["set"]["people"] == 15 and order["set"]["gas_leak_lpm"] == 0
    assert order["hold"]["co2_ppm"] == 5000


def test_only_the_board_can_raise_or_clear_the_real_rooms_alarm():
    """The programs on the laptop never publish safety, gas or fan state for the real board."""
    source = inspect.getsource(run_esp32)
    assert not [k for k in ("safety", "gas", "actuators") if f'publish(config.TOPICS["{k}"]' in source]


def test_the_page_gets_the_list_of_stories_with_what_should_happen():
    info = lab([], minutes=1).of("lab_info")[-1]
    assert {s["name"] for s in info["stories"]} == set(list_scenarios())
    leak = next(s for s in info["stories"] if s["name"] == "lpg_leak")
    assert leak["expected"]["events"] == ["lpg_leak"] and leak["expected"]["alarm"] is True


def test_two_quick_changes_are_both_kept():
    link = lab([(30, {"set": {"people": 9}}), (30, {"set": {"window": False}}), (30, {"hold": {"pm25": 90}})], minutes=2)
    state = link.of("lab_state")[-1]
    assert state["values"]["people"] == 9 and state["values"]["window"] is False and state["hold"] == {"pm25": 90}


def test_a_change_right_after_play_starts_from_that_story():
    link = lab([(30, {"play": "crowded_meeting"}), (30, {"set": {"people": 7}})], minutes=2)
    state = link.of("lab_state")[-1]
    assert state["mode"] == "custom" and state["values"]["people"] == 7 and state["values"]["window"] is False


def test_a_second_photo_keeps_the_count_set_by_hand():
    link = lab([(30, {"fresh": True, "camera_people": 1}), (300, {"ask_photo": True})], minutes=40)
    snaps = link.of("camera_snapshot")
    assert len(snaps) >= 2 and {(p["people_count"], p["source"]) for p in snaps} == {(1, "test_lab")}


def test_a_story_uses_its_own_photo_again():
    control = LabControl(LabLink([], 1), speed=0, snapshot=fake_photo)
    control.camera_people = 1
    control.on_message(TOPICS["lab_cmd"], {"play": "normal_day"})
    assert control.camera_people is None


def test_a_typed_camera_count_counts_as_set_by_hand():
    state = lab([(30, {"camera_people": 4})], minutes=2).of("lab_state")[-1]
    assert state["mode"] == "custom" and "camera counts 4" in state["label"]


# ---- the real fan copies the test room ----
REAL_FAN = topics_for("room9")["cmd_fan"]
FAN_ON, FAN_OFF = {"fan": {"on": True, "duration_min": 10}}, {"fan": {"on": False}}


def real_orders(link):
    return [p["on"] for t, p in link.sent if t == REAL_FAN]


def test_the_real_fan_copies_the_test_room():
    link = lab([(10, {"act_on": "room9"}), (30, FAN_ON), (90, FAN_OFF)], minutes=3)
    assert real_orders(link) == [True, False]
    first = next(p for t, p in link.sent if t == REAL_FAN)
    assert first["source"] == "test_lab" and 0 < first["duration_min"] <= 10     # stops by itself if we vanish


def test_the_real_fan_is_left_alone_unless_asked():
    assert real_orders(lab([(30, FAN_ON), (90, FAN_OFF)], minutes=3)) == []
    assert real_orders(lab([(10, {"act_on": "room9"})], minutes=3)) == []        # nothing happened: no order at all


def test_letting_go_or_starting_another_story_stops_the_real_fan():
    assert real_orders(lab([(10, {"act_on": "room9"}), (30, FAN_ON), (60, {"act_on": None})], minutes=3)) == [True, False]
    assert real_orders(lab([(10, {"act_on": "room9"}), (30, FAN_ON), (60, {"play": "normal_day"})], minutes=3)) == [True, False]


def test_a_real_fan_that_was_already_running_is_given_back():
    start = [(5, {"act_on": "room9"}), (10, {"board": True}), (30, {"play": "crowded_meeting"}), (40, FAN_ON), (90, FAN_OFF)]
    assert real_orders(lab(start, minutes=3)) == [True, False]                                # story still going
    assert real_orders(lab([*start, (120, {"play": "normal_day"})], minutes=4)) == [True, False, True]
    assert real_orders(lab([*start, (120, {"act_on": None})], minutes=4)) == [True, False, True]


def test_picking_another_room_leaves_a_running_real_fan_running():
    # The board reported its fan before the page chose this room; this room's own fan is on too
    link = lab([(5, {"board": True}), (10, {"play": "crowded_meeting"}), (20, FAN_ON), (60, {"act_on": "room9"}), (70, {"act_on": None})], minutes=3)
    assert real_orders(link)[-1] is True


def test_a_real_fan_that_was_off_stays_off_afterwards():
    link = lab([(5, {"act_on": "room9"}), (10, {"board": False}), (30, FAN_ON), (90, FAN_OFF), (120, {"play": "normal_day"})], minutes=4)
    assert real_orders(link) == [True, False]


def test_a_test_room_can_only_send_fan_orders_to_the_real_room():
    link = lab([(0, {"act_on": "room9"}), (30, FAN_ON), (60, {"hold": {"lpg_ppm": 3000}})], minutes=3)
    assert {t for t, _ in link.sent if "/room9/" in t} == {REAL_FAN}
    assert real_orders(link) == [True]              # simulated gas freezes the fan: no switching


def test_a_change_by_hand_keeps_a_running_fan_running_with_a_timer():
    link = lab([(30, FAN_ON), (60, {"set": {"people": 5}})], minutes=25)
    states = [a["fan_on"] for a in link.of("actuators")]
    on = states.index(True)
    assert all(states[on:on + 60])                  # no gap when the change came in
    assert states[-1] is False                      # and still never on forever


@pytest.mark.parametrize("bad", ["room9/cmd", "+", "#", "", 5, True, ["room9"], config.ROOM_ID])
def test_bad_or_own_room_names_are_ignored(bad):
    assert "act_on" not in clean_order({"act_on": bad})
