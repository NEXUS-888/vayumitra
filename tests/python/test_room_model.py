"""Sanity tests for the room physics model: it must behave like a real room."""
import pytest

from edge.room_model import Drivers, RoomModel, mq2_rs_r0


def run(model, drivers, minutes, fan_on=False, dt_s=1.0):
    for _ in range(int(minutes * 60 / dt_s)):
        model.step(drivers, fan_on=fan_on, dt_s=dt_s)


def test_four_people_raise_co2_about_40_ppm_per_minute():
    m = RoomModel(co2_ppm=420)
    run(m, Drivers(people=4), minutes=1)
    assert m.co2_ppm - 420 == pytest.approx(40, abs=2)


def test_ventilation_removes_co2():
    closed, opened = RoomModel(co2_ppm=1500), RoomModel(co2_ppm=1500)
    run(closed, Drivers(people=0, window=False), minutes=10)
    run(opened, Drivers(people=0, window=True), minutes=10)
    assert opened.co2_ppm < closed.co2_ppm < 1500


def test_fan_adds_ventilation():
    off, on = RoomModel(co2_ppm=1500), RoomModel(co2_ppm=1500)
    run(off, Drivers(people=0), minutes=10, fan_on=False)
    run(on, Drivers(people=0), minutes=10, fan_on=True)
    assert on.co2_ppm < off.co2_ppm


def test_mq2_matches_datasheet_points():
    # Points read from the MQ-2 datasheet LPG and smoke curves (see room_model.py)
    assert mq2_rs_r0(lpg_ppm=200) == pytest.approx(1.62, rel=0.01)
    assert mq2_rs_r0(lpg_ppm=10000) == pytest.approx(0.26, rel=0.01)
    assert mq2_rs_r0(smoke_ppm=200) == pytest.approx(3.4, rel=0.01)
    assert mq2_rs_r0() == pytest.approx(9.8)                 # clean air
    assert mq2_rs_r0(lpg_ppm=5000) < mq2_rs_r0(lpg_ppm=500)  # more gas -> lower Rs/R0


def test_lpg_leak_accumulates_and_ventilation_clears_it():
    m = RoomModel()
    run(m, Drivers(gas_leak_lpm=5.0), minutes=10)
    peak = m.lpg_ppm
    assert peak > 1000
    run(m, Drivers(gas_leak_lpm=0.0, window=True), minutes=20)
    assert m.lpg_ppm < peak * 0.5


def test_people_add_humidity():
    m = RoomModel(temp_c=28, rh_pct=50)
    run(m, Drivers(people=6, outdoor_temp_c=28, outdoor_rh_pct=50), minutes=10)
    assert m.rh_pct > 51


def test_cooking_adds_particles():
    m = RoomModel(pm25=15)
    run(m, Drivers(cooking=True), minutes=10)
    assert m.pm25 > 100


def test_talking_people_are_louder_than_empty_room():
    quiet, busy = RoomModel(), RoomModel()
    run(quiet, Drivers(people=0), minutes=1)
    run(busy, Drivers(people=5, talking=0.5), minutes=1)
    assert busy.noise_db > quiet.noise_db + 15
    assert busy.voice_ratio > 0.5 > quiet.voice_ratio
