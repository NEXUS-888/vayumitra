"""Tests for the Air Audit: measuring the room's real fresh-air rate from CO2 decay."""
import math
import random

import pytest

from edge import air_audit as A
from edge import config
from edge.room_model import Drivers, RoomModel

OUT = config.OUTDOOR_CO2_PPM
DT = config.TELEMETRY_PERIOD_S


def decay_series(ach, start=1400.0, minutes=5.0, noise=0.0, source_ppm_min=0.0, seed=3):
    """CO2 every 5 s in a room with `ach` air changes per hour (+ an optional hidden CO2 source)."""
    rng = random.Random(seed)
    lam = ach / 60.0
    c, out = start, []
    for _ in range(int(minutes * 60 / DT)):
        out.append(round(c + rng.gauss(0, noise)))
        for _ in range(25):                                   # fine steps for accuracy
            c += (source_ppm_min - lam * (c - OUT)) * (DT / 60 / 25)
    return out


# --- The maths: a straight line through ln(C - C_out) ---

def test_exact_decay_gives_the_true_air_change_rate():
    r = A.decay_ach(decay_series(2.0), DT, OUT)
    assert r["ach"] == pytest.approx(2.0, rel=0.01)


def test_noisy_sensor_still_within_5_percent():
    # SCD40-like noise (8 ppm, 1 ppm steps), a weak fan
    r = A.decay_ach(decay_series(1.9, noise=8.0), DT, OUT)
    assert r is not None
    assert r["ach"] == pytest.approx(1.9, rel=0.05)
    assert r["precision_pct"] <= 10


def test_too_little_signal_is_refused():
    # CO2 already close to outdoor: the log of tiny differences is mostly noise
    assert A.decay_ach(decay_series(4.5, start=OUT + 40, noise=8.0), DT, OUT) is None


def test_ventilation_changing_mid_test_is_refused():
    # A door opens half-way: the two halves decay at clearly different rates -> not a clean test
    first = decay_series(1.5, start=1500, minutes=2.5)
    second = decay_series(6.0, start=first[-1], minutes=2.5)
    assert A.decay_ach(first + second, DT, OUT) is None


# --- The audit loop: when does a test run, and what does it learn? ---

def feed(audit, series, voice_empty=True, window_open=False, fan_on=True):
    results = []
    for c in series:
        r = audit.update(c, voice_empty=voice_empty, window_open=window_open, fan_on=fan_on)
        if r:
            results.append(r)
    return results


def test_empty_room_with_fan_on_measures_the_fan():
    audit = A.AirAudit(co2_out=OUT)
    true_ach = config.ACH_CLOSED + 0.35 * config.ACH_FAN     # fan secretly at 35%
    results = feed(audit, decay_series(true_ach, minutes=6, noise=8.0))
    assert len(results) == 1
    r = results[0]
    assert r["fan_pct"] == pytest.approx(35, abs=5)
    assert r["ach_assumed"] == pytest.approx(config.ACH_CLOSED + config.ACH_FAN)
    # ...and VayuMitra now uses the measured fan for its forecasts and head count
    assert audit.ach_for(False, True) == pytest.approx(true_ach, rel=0.06)


def test_healthy_fan_reads_about_100_percent():
    audit = A.AirAudit(co2_out=OUT)
    r = feed(audit, decay_series(config.ACH_CLOSED + config.ACH_FAN, start=1600, minutes=6, noise=8.0))[0]
    assert r["fan_pct"] == pytest.approx(100, abs=8)


def test_no_test_while_people_are_heard():
    audit = A.AirAudit(co2_out=OUT)
    assert feed(audit, decay_series(2.0, minutes=8), voice_empty=False) == []
    assert not audit.in_progress


def test_changing_the_ventilation_restarts_the_test():
    audit = A.AirAudit(co2_out=OUT)
    s = decay_series(2.0, minutes=8)
    feed(audit, s[:40], fan_on=True)
    assert audit.in_progress
    assert feed(audit, s[40:70], fan_on=False) == []     # only 30 samples since the change
    assert audit.ach_for(False, True) == config.ACH_CLOSED + config.ACH_FAN   # nothing learned yet


def test_fan_off_or_window_open_does_not_rate_the_fan():
    audit = A.AirAudit(co2_out=OUT)
    r = feed(audit, decay_series(config.ACH_WINDOW + config.ACH_CLOSED, minutes=6), window_open=True, fan_on=False)
    assert r and r[0]["fan_pct"] is None
    assert audit.ach_for(False, True) == config.ACH_CLOSED + config.ACH_FAN


def test_fan_hold_only_during_a_fan_test_and_only_once_per_empty_spell():
    audit = A.AirAudit(co2_out=OUT)
    s = decay_series(2.0, start=1800, minutes=12)
    feed(audit, s[:10])
    assert audit.wants_fan_hold()
    feed(audit, s[10:A.TEST_SAMPLES])                     # first fan test completes
    assert not audit.wants_fan_hold()                     # no endless hold
    feed(audit, s[A.TEST_SAMPLES:A.TEST_SAMPLES + 5], voice_empty=False)   # people come back
    feed(audit, s[A.TEST_SAMPLES + 5:A.TEST_SAMPLES + 10])
    assert audit.wants_fan_hold()                         # a new empty spell may test again


# --- The physics knows a truth VayuMitra does not ---

def test_room_model_fan_efficiency_slows_the_decay():
    def co2_after(eff):
        room = RoomModel(co2_ppm=1500)
        d = Drivers(fan_efficiency=eff)
        for _ in range(int(600 / DT)):
            room.step(d, fan_on=True, dt_s=DT)
        return room.co2_ppm
    assert co2_after(0.35) > co2_after(1.0) + 200


def test_no_test_while_something_may_be_burning():
    # A flame makes CO2 too: with smoke or gas in the air, the decay is not people-free
    audit = A.AirAudit(co2_out=OUT)
    assert feed_src(audit, decay_series(4.0, minutes=8), other_co2_source=True) == []
    assert not audit.in_progress


def feed_src(audit, series, other_co2_source):
    return [r for c in series
            if (r := audit.update(c, voice_empty=True, window_open=True, fan_on=False,
                                  other_co2_source=other_co2_source))]


def test_feature_engine_blocks_the_audit_on_smoke_or_gas():
    from edge.features import FeatureEngine
    eng = FeatureEngine()
    base = {"ts": "t", "room": "room1", "temp_c": 25.0, "rh_pct": 50.0, "pm25": 20, "pm10": 28,
            "noise_db": 32.0, "voice_ratio": 0.0, "window_open": True}
    for c in decay_series(4.0, minutes=8, noise=5.0):
        out = eng.update({**base, "co2_ppm": c, "gas_rs_r0": 6.0}, fan_on=False)   # smoke in the air
    assert out["audit_ach_measured"] is None and not out["audit_running"]
