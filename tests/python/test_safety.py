"""Tests for the gas safety rule (BUILD_PLAN 4.4). This is the one rule the AI can never touch."""
import pytest

from edge import config
from edge.actuators import Actuators
from edge.safety import SafetyMonitor

CLEAN = 9.8      # Rs/R0 in clean air
LEAK = 0.5       # well below the alarm threshold
STEP_S = config.GAS_PERIOD_S


class FakeClock:
    """A wall clock we control, in nanoseconds."""

    def __init__(self):
        self.ns = 0

    def __call__(self):
        return self.ns

    def advance_ms(self, ms):
        self.ns += int(ms * 1_000_000)


class Harness:
    """Feeds gas samples every 200 ms (sim time and wall time move together)."""

    def __init__(self, publish=None, fan_on=False):
        self.clock = FakeClock()
        self.act = Actuators()
        if fan_on:
            self.act.set_fan(True, source="test")
        self.published = []
        self.mon = SafetyMonitor(self.act, publish=publish or self._record, clock_ns=self.clock)
        self.sim_s = 0.0

    def _record(self, topic, payload):
        self.published.append((topic, payload))

    def feed(self, value, count=1):
        results = []
        for _ in range(count):
            results.append(self.mon.on_gas_sample(value, self.sim_s))
            self.sim_s += STEP_S
            self.clock.advance_ms(STEP_S * 1000)
        return results


def test_alarm_triggers_within_one_second():
    h = Harness()
    h.feed(CLEAN, 10)
    h.feed(LEAK, 5)
    assert h.mon.alarm_active
    assert h.act.buzzer and h.act.led and h.act.fan_locked
    assert h.mon.last_latency_ms is not None
    assert h.mon.last_latency_ms < 1000


def test_needs_two_samples_in_a_row():
    h = Harness()
    h.feed(CLEAN, 5)
    h.feed(LEAK, 1)
    assert not h.mon.alarm_active
    h.feed(LEAK, 1)
    assert h.mon.alarm_active


def test_single_sample_spike_does_not_trigger():
    h = Harness()
    for _ in range(20):
        h.feed(CLEAN, 3)
        h.feed(LEAK, 1)        # one noisy sample, then clean again
    assert not h.mon.alarm_active
    assert not h.act.buzzer


@pytest.mark.parametrize("fan_on", [True, False])
def test_fan_relay_left_exactly_as_it_was(fan_on):
    h = Harness(fan_on=fan_on)
    switches_before = h.act.fan_switch_count
    h.feed(CLEAN, 5)
    h.feed(LEAK, 5)
    assert h.mon.alarm_active
    assert h.act.fan_on == fan_on               # no switching during a leak (spark risk)
    assert h.act.fan_switch_count == switches_before


def test_fan_command_ignored_while_locked():
    h = Harness(fan_on=False)
    h.feed(LEAK, 3)
    assert h.act.fan_locked
    accepted = h.act.set_fan(True, source="ai")
    assert accepted is False
    assert h.act.fan_on is False


def test_actions_happen_in_order_buzzer_led_lock_then_publish():
    h = Harness()
    h.feed(LEAK, 3)
    names = [e["name"] for e in h.act.history]
    assert names.index("buzzer") < names.index("led") < names.index("fan_locked")
    topic, payload = h.published[0]
    assert topic == config.TOPICS["safety"]
    assert payload["alarm"] is True
    assert payload["fan_locked"] is True
    assert payload["latency_ms"] == h.mon.last_latency_ms
    assert config.LPG_HELPLINE in " ".join(payload["steps"])


def test_alarm_fires_when_broker_is_down():
    def broken_publish(topic, payload):
        raise ConnectionError("broker down")

    h = Harness(publish=broken_publish)
    h.feed(LEAK, 3)
    assert h.mon.alarm_active
    assert h.act.buzzer and h.act.fan_locked


def test_clear_needs_hysteresis_and_30_seconds_of_clean_air():
    h = Harness()
    h.feed(LEAK, 3)
    assert h.mon.alarm_active

    # Between alarm (0.8) and clear (1.2): still dangerous, stays on.
    h.feed(1.0, 300)                    # 60 s
    assert h.mon.alarm_active

    # Clean air, but only for 20 s: stays on.
    h.feed(CLEAN, int(20 / STEP_S))
    assert h.mon.alarm_active

    # A dip resets the 30 s timer.
    h.feed(1.0, 1)
    h.feed(CLEAN, int(20 / STEP_S))
    assert h.mon.alarm_active

    # 30 s of clean air in a row: clears and unlocks the fan.
    h.feed(CLEAN, int(31 / STEP_S))
    assert not h.mon.alarm_active
    assert not h.act.buzzer and not h.act.led and not h.act.fan_locked
    assert h.published[-1][1]["alarm"] is False


def test_offline_fallback_runs_fan_at_very_high_co2():
    h = Harness()
    h.mon.check_offline_fallback(co2_ppm=2500, offline_s=30, sim_time_s=0)
    assert not h.act.fan_on                     # not offline long enough
    h.mon.check_offline_fallback(co2_ppm=1500, offline_s=120, sim_time_s=0)
    assert not h.act.fan_on                     # CO2 not high enough
    h.mon.check_offline_fallback(co2_ppm=2500, offline_s=61, sim_time_s=100)
    assert h.act.fan_on
    h.mon.check_offline_fallback(co2_ppm=1900, offline_s=500, sim_time_s=100 + 14 * 60)
    assert h.act.fan_on                         # still inside the 15 min
    h.mon.check_offline_fallback(co2_ppm=1900, offline_s=600, sim_time_s=100 + 15 * 60 + 1)
    assert not h.act.fan_on                     # 15 min done


def test_offline_fallback_never_runs_while_fan_locked():
    h = Harness(fan_on=False)
    h.feed(LEAK, 3)
    h.mon.check_offline_fallback(co2_ppm=3000, offline_s=300, sim_time_s=10)
    assert not h.act.fan_on
    assert h.act.fan_locked


def test_backup_fan_switches_off_after_alarm_clears_not_during_it():
    h = Harness()
    h.mon.check_offline_fallback(co2_ppm=2500, offline_s=120, sim_time_s=0)
    assert h.act.fan_on
    h.feed(LEAK, 3)                                   # gas alarm while backup fan runs
    h.mon.check_offline_fallback(co2_ppm=1500, offline_s=999, sim_time_s=16 * 60)
    assert h.act.fan_on                               # time is up, but locked: no switching
    h.feed(CLEAN, int(31 / STEP_S))                   # alarm clears, fan unlocks
    assert not h.act.fan_locked
    h.mon.check_offline_fallback(co2_ppm=1500, offline_s=999, sim_time_s=17 * 60)
    assert not h.act.fan_on                           # now it switches off


def test_mqtt_inbox_ignores_non_object_json():
    from types import SimpleNamespace
    from edge.mqtt_link import MqttLink
    link = MqttLink()
    for raw in (b"[1, 2]", b"42", b"not json", b'{"on": true}'):
        link._on_message(None, None, SimpleNamespace(topic="t", payload=raw))
    assert link.inbox.qsize() == 1
    assert link.inbox.get() == ("t", {"on": True})
