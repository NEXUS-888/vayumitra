"""Tests for the feature engine (BUILD_PLAN 4.3), checked against published reference values."""
import pytest

from edge import features as F


def f_to_c(f):
    return (f - 32) * 5 / 9


# --- Heat index (NOAA) ---

def test_heat_index_matches_noaa_table():
    # NOAA heat index chart: 90 F at 70% RH -> 106 F
    assert F.heat_index_c(f_to_c(90), 70) == pytest.approx(f_to_c(106), abs=0.4)


def test_heat_index_mild_weather_is_close_to_air_temp():
    # Below ~80 F NOAA uses its simple formula; 20 C at 50% feels like ~19.4 C
    assert F.heat_index_c(20.0, 50) == pytest.approx(19.4, abs=0.2)


def test_heat_index_low_humidity_adjustment_lowers_value():
    # NOAA adjustment: RH < 13% and 80-112 F subtracts a correction
    raw = F.heat_index_c(f_to_c(100), 13)
    adjusted = F.heat_index_c(f_to_c(100), 8)
    assert adjusted < raw


# --- Dew point (Magnus) ---

def test_dew_point_reference_value():
    assert F.dew_point_c(30.0, 70.0) == pytest.approx(23.9, abs=0.1)


def test_dew_point_equals_temp_at_saturation():
    assert F.dew_point_c(25.0, 100.0) == pytest.approx(25.0, abs=0.01)


# --- Slope ---

def test_slope_of_straight_line_is_exact():
    values = [400 + 10 * i for i in range(60)]          # +10 ppm every 5 s
    assert F.slope_per_min(values, interval_s=5) == pytest.approx(120.0)


def test_slope_of_constant_is_zero():
    assert F.slope_per_min([800.0] * 60, interval_s=5) == pytest.approx(0.0)


def test_slope_needs_two_points():
    assert F.slope_per_min([800.0], interval_s=5) == 0.0


# --- Occupancy from CO2 mass balance ---

def test_occupancy_four_people_closed_room():
    # V = 30 m3, closed room, C ~= outdoor, CO2 rising 40 ppm/min -> 4 people
    n = F.estimate_occupancy(co2_ppm=420, co2_slope_ppm_min=40, ach_per_h=0.5, volume_m3=30, co2_out=420)
    assert n == 4


def test_occupancy_counts_ventilation_removal():
    # Steady CO2 (slope 0) but well above outdoor with a window open:
    # people must be producing what the window removes. 4 ACH, 1170 ppm -> 5 people
    n = F.estimate_occupancy(co2_ppm=1170, co2_slope_ppm_min=0, ach_per_h=4.0, volume_m3=30, co2_out=420)
    assert n == 5


def test_occupancy_never_negative():
    n = F.estimate_occupancy(co2_ppm=500, co2_slope_ppm_min=-80, ach_per_h=4.0, volume_m3=30, co2_out=420)
    assert n == 0


def test_air_changes_per_hour():
    assert F.air_changes_per_hour(window_open=False, fan_on=False) == 0.5
    assert F.air_changes_per_hour(window_open=True, fan_on=False) == 4.0
    assert F.air_changes_per_hour(window_open=True, fan_on=True) == 8.0


# --- Voice occupancy ---

def test_voice_occupancy_levels():
    assert F.voice_occupancy([0.6] * 24) == "present"
    assert F.voice_occupancy([0.1] * 24) == "likely_present"
    assert F.voice_occupancy([0.0] * 24) == "empty"


# --- Sensor fault detection ---

def test_flatline_detected_for_frozen_sensor():
    assert F.is_flatline([812.0] * 12, noise_floor=1.0)


def test_flatline_not_flagged_for_normal_jitter():
    values = [800, 806, 795, 811, 802, 790, 804, 809, 797, 801, 812, 799]
    assert not F.is_flatline(values, noise_floor=1.0)


def test_flatline_needs_enough_samples():
    assert not F.is_flatline([812.0] * 5, noise_floor=1.0)


def test_impossible_jump():
    assert F.is_jump(prev=800, cur=1200, max_step=300)      # +400 ppm in 5 s
    assert F.is_jump(prev=26.0, cur=41.0, max_step=2.0)     # +15 C in 5 s
    assert not F.is_jump(prev=800, cur=850, max_step=300)
    assert not F.is_jump(prev=None, cur=850, max_step=300)


# --- Feature engine end to end ---

def make_telemetry(i, co2, temp=26.0, rh=55.0, pm25=20.0, window_open=False):
    jitter = (-1) ** i * 0.05 * (1 + i % 3)                   # small sensor noise
    return {
        "ts": f"2026-12-12T10:00:{i:02d}Z", "room": "room1",
        "co2_ppm": co2, "temp_c": temp + jitter, "rh_pct": rh + jitter * 4,
        "pm25": pm25 + jitter * 10, "pm10": pm25 * 1.4, "noise_db": 35 + jitter * 10,
        "voice_ratio": 0.5, "gas_rs_r0": 9.8, "window_open": window_open,
    }


def test_engine_estimates_four_people_from_rising_co2():
    eng = F.FeatureEngine()
    out = None
    for i in range(60):                                       # 5 minutes
        out = eng.update(make_telemetry(i, co2=420 + 40 * (i * 5 / 60)), fan_on=False)
    assert out["co2_slope"] == pytest.approx(40.0, abs=0.5)
    assert out["occ_co2"] == 4
    assert out["occ_voice"] == "present"
    assert out["fault_flatline"] == []
    assert out["fault_jump"] == []
    for key in ("co2_avg1", "co2_avg5", "temp_slope", "rh_slope", "pm25_slope",
                "heat_index_c", "dew_point_c", "noise_avg5", "co2_z", "pm25_z", "ach"):
        assert key in out


def test_engine_flags_frozen_co2_sensor():
    eng = F.FeatureEngine()
    out = None
    for i in range(30):
        co2 = 700 + (i % 4) * 7 if i < 15 else 812.0           # freezes after 15 samples
        out = eng.update(make_telemetry(i, co2=co2), fan_on=False)
    assert "co2" in out["fault_flatline"]
    assert "temp" not in out["fault_flatline"]


def test_engine_flags_temperature_spike():
    eng = F.FeatureEngine()
    for i in range(10):
        eng.update(make_telemetry(i, co2=600 + (i % 3) * 5), fan_on=False)
    out = eng.update(make_telemetry(10, co2=605, temp=41.0), fan_on=False)
    assert "temp" in out["fault_jump"]


def test_engine_z_score_rises_on_sudden_pm_change():
    eng = F.FeatureEngine()
    for i in range(60):
        eng.update(make_telemetry(i, co2=600 + (i % 3) * 5), fan_on=False)
    out = eng.update(make_telemetry(60, co2=605, pm25=150.0), fan_on=False)
    assert out["pm25_z"] > 3


def test_occupancy_holds_steady_while_ventilation_changes():
    # The mass balance assumes ventilation didn't change during the slope window.
    # Right after the window opens, the estimate must not jump to a silly number.
    eng = F.FeatureEngine()
    co2 = 1000.0
    for i in range(60):                      # 4 people, window shut: CO2 +40 ppm/min (minus leaks)
        co2 += (4 * 10 - 0.5 / 60 * (co2 - 420)) * 5 / 60
        before = eng.update(make_telemetry(i, co2=co2), fan_on=False)
    assert before["occ_co2"] == 4
    for i in range(60, 72):                  # window opens, same 4 people
        co2 += (4 * 10 - 4.0 / 60 * (co2 - 420)) * 5 / 60
        out = eng.update(make_telemetry(i, co2=co2, window_open=True), fan_on=False)
        assert out["occ_co2"] == 4
