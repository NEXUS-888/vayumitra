"""Scenario files load cleanly, and scripted sensor faults behave like real faults."""
import pytest

from edge.room_model import Drivers, RoomModel
from edge.scenario import Scenario, list_scenarios, load_scenario
from edge.sensors import SimulatedSensors


@pytest.mark.parametrize("name", list_scenarios())
def test_every_scenario_file_loads(name):
    sc = load_scenario(name)
    assert sc.duration_min > 0
    assert sc.drivers_at(0) is not None
    assert "expected" in sc.__dict__


def test_phases_carry_over_and_outdoor_is_flattened():
    sc = Scenario({"name": "t", "duration_min": 10, "phases": [
        {"at_min": 0, "set": {"people": 2, "outdoor": {"pm25": 150}}},
        {"at_min": 5, "set": {"window": True}},
    ]})
    d = sc.drivers_at(6)
    assert d.people == 2 and d.window is True and d.outdoor_pm25 == 150


def test_unknown_driver_is_rejected():
    with pytest.raises(ValueError):
        Scenario({"name": "t", "duration_min": 1, "phases": [{"at_min": 0, "set": {"peeple": 2}}]})


def test_frozen_sensor_repeats_value_and_spike_happens_once():
    room = RoomModel(co2_ppm=800)
    s = SimulatedSensors(room, seed=3)
    s.drivers = Drivers(people=4, faults={"co2": "freeze", "temp": "spike"})
    first = s.read_telemetry()
    room.step(s.drivers, fan_on=False, dt_s=60)
    second = s.read_telemetry()
    assert first["co2_ppm"] == second["co2_ppm"]           # stuck
    assert first["temp_c"] - second["temp_c"] > 10         # spike only on the first reading
    s.drivers = Drivers(people=4)                           # fault removed
    readings = {s.read_telemetry()["co2_ppm"] for _ in range(5)}
    assert len(readings) > 1                                # jitters again
