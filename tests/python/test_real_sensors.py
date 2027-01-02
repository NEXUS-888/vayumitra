"""The finale room: real ESP32 readings + simulated CO2 / PM2.5 (edge/sensors.py RealSensors, edge/run_esp32.py)."""
import json

from edge.features import FeatureEngine
from edge.room_model import Drivers, RoomModel
from edge.run_esp32 import LiveRoom
from edge.scenario import load_scenario
from edge.sensors import DHT11_STEPS, RealSensors


class Clock:
    def __init__(self):
        self.t = 1000.0

    def __call__(self):
        return self.t


def esp32_msg(**over):
    return {"room": "room1", "temp_c": 28.0, "rh_pct": 51, "noise_db": 48.0, "voice_ratio": 0.1,
            "window_open": False, "gas_rs_r0": 9.8, "gas_warming_up": False, **over}


def sensors(clock):
    s = RealSensors(RoomModel(co2_ppm=900), clock=clock)
    s.drivers = Drivers()
    return s


def test_real_values_pass_through_and_simulated_ones_are_labelled():
    clock = Clock()
    s = sensors(clock)
    s.on_message(esp32_msg(temp_c=27.4, rh_pct=60, window_open=True))
    r = s.read_telemetry()
    assert (r["temp_c"], r["rh_pct"], r["window_open"]) == (27.4, 60, True)
    assert abs(r["co2_ppm"] - 900) < 60                       # from the room model
    assert r["simulated"] == ["co2_ppm", "pm25", "pm10", "outdoor_pm25"]      # the UI shows exactly this
    assert s.missing() == []


def test_one_failed_dht_read_is_bridged_but_a_dead_sensor_is_reported():
    clock = Clock()
    s = sensors(clock)
    s.on_message(esp32_msg(temp_c=27.4))
    clock.t += 5
    s.on_message(esp32_msg(temp_c=None))                      # DHT11 misses a read now and then
    assert s.read_telemetry()["temp_c"] == 27.4 and s.missing() == []
    for _ in range(7):
        clock.t += 5
        s.on_message(esp32_msg(temp_c=None))
    assert s.missing() == ["temp"]


def test_gas_warm_up_is_not_a_fault_but_an_unplugged_mq2_is():
    clock = Clock()
    s = sensors(clock)
    s.on_message(esp32_msg(gas_rs_r0=None, gas_warming_up=True))
    clock.t += 60
    s.on_message(esp32_msg(gas_rs_r0=None, gas_warming_up=True))
    assert s.missing() == [] and s.read_gas() == 9.8
    s.on_message(esp32_msg(gas_rs_r0=None, gas_warming_up=False))
    clock.t += 40
    s.on_message(esp32_msg(gas_rs_r0=None, gas_warming_up=False))
    assert "gas" in s.missing()


def test_silent_esp32_means_offline():
    clock = Clock()
    s = sensors(clock)
    assert not s.online()
    s.on_message(esp32_msg())
    assert s.online()
    clock.t += 20
    assert not s.online()


def test_steady_dht11_is_not_a_frozen_sensor_and_one_step_is_not_a_trend():
    engine = FeatureEngine(coarse_steps=DHT11_STEPS)
    for i in range(60):                                       # 5 min; the display flips once by one step
        f = engine.update({"ts": "t", "room": "room1", "co2_ppm": 900 + 5 * i + i % 2, "temp_c": 28.0 if i < 30 else 29.0,
                           "rh_pct": 51 if i < 30 else 50, "pm25": 20 + i % 3, "pm10": 30, "noise_db": 48 + i % 3,
                           "voice_ratio": 0.1, "gas_rs_r0": 9.8, "window_open": False}, fan_on=False)
    assert f["fault_flatline"] == []
    assert f["temp_slope"] == 0 and f["rh_slope"] == 0
    assert f["co2_slope"] > 0


def test_a_real_temperature_rise_still_shows_as_a_trend():
    engine = FeatureEngine(coarse_steps=DHT11_STEPS)
    for i in range(60):
        f = engine.update({"ts": "t", "room": "room1", "co2_ppm": 900, "temp_c": 26.0 + i // 15, "rh_pct": 51,
                           "pm25": 20, "pm10": 30, "noise_db": 48, "voice_ratio": 0.1, "gas_rs_r0": 9.8,
                           "window_open": False}, fan_on=False)
    assert f["temp_slope"] > 1.0


def live_room(clock):
    return LiveRoom(load_scenario("live/esp32_live"), clock=clock)


def test_live_room_waits_for_the_esp32_then_publishes_valid_json():
    clock = Clock()
    room = live_room(clock)
    assert room.tick() is None                                # nothing real yet: publish nothing
    room.on_message("esp32", esp32_msg())
    telemetry, features = room.tick()
    json.dumps([telemetry, features], allow_nan=False)
    assert telemetry["source"] == "esp32" and features["fault_missing"] == []


def run_minutes(room, clock, minutes, **msg):
    out = None
    for _ in range(int(minutes * 12)):
        clock.t += 5
        room.on_message("esp32", esp32_msg(**msg))
        out = room.tick()
    return out


def test_real_window_and_real_fan_change_the_simulated_co2():
    clock = Clock()
    shut = live_room(clock)
    t_shut, f_shut = run_minutes(shut, clock, 6)
    clock2 = Clock()
    opened = live_room(clock2)
    opened.on_message("actuators", {"fan_on": True, "fan_locked": False})
    t_open, f_open = run_minutes(opened, clock2, 6, window_open=True)
    assert f_shut["co2_slope"] > 0 and f_shut["co2_avg1"] >= 1000     # stale air builds up
    assert f_open["co2_slope"] < 0 and t_open["co2_ppm"] < t_shut["co2_ppm"] - 100
    assert f_open["fan_on"] is True and f_open["window_open"] is True


# Recorded from the real DHT11 on 27 December 2026 when it was warmed and breathed on: one value every 5 s.
BREATH_RH = [47, 72, 76, 79, 81, 83, 85, 83, 78, 72, 67, 61, 57, 54, 52, 50, 48, 47]
BREATH_T = [28.6, 29.1, 29.6, 30.1, 30.5, 30.9, 31.2, 31.4, 31.6, 31.6, 31.7, 31.6, 31.6, 31.6, 31.6, 31.5, 31.5, 31.4]


def jumps(readings):
    clock = Clock()
    room = LiveRoom(load_scenario("live/esp32_live"), clock=clock)
    found = []
    for t, rh in readings:
        clock.t += 5
        room.on_message("esp32", esp32_msg(temp_c=t, rh_pct=rh))
        found += room.tick()[1]["fault_jump"]
    return found


def test_breathing_on_the_dht11_is_not_a_sensor_fault():
    assert jumps(zip(BREATH_T, BREATH_RH)) == []


def test_a_broken_dht11_reading_is_still_a_fault():
    assert jumps([(28.6, 47), (0.0, 47), (28.6, 47)]) == ["temp", "temp"]


def test_a_value_the_board_has_not_sent_yet_is_labelled_simulated():
    s = sensors(Clock())
    assert {"temp_c", "rh_pct", "noise_db", "voice_ratio"} <= set(s.read_telemetry()["simulated"])
    s.on_message(esp32_msg())
    assert "temp_c" not in s.read_telemetry()["simulated"]
