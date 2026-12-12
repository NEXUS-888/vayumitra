"""The gas safety rule: the ONLY hard-coded rule, and the AI can never touch it.

It runs locally on every 200 ms gas sample. It never waits for MQTT, Node-RED or the AI:
it switches the buzzer, LED and fan lock first, and only then tries to tell the network
(fire-and-forget; if the broker is down the alarm still works).

See docs/SAFETY.md for the design and why the fan is locked instead of switched.
"""
import time

from edge import config


class SafetyMonitor:
    def __init__(self, actuators, publish=None, clock_ns=time.perf_counter_ns):
        self.act = actuators
        self.publish = publish            # function(topic, payload); may fail, we don't care
        self.clock_ns = clock_ns          # wall clock, used to measure real alarm latency

        self.alarm_active = False
        self.last_latency_ms = None
        self.alarm_count = 0

        self._below_count = 0             # consecutive samples below the alarm threshold
        self._first_cross_ns = None       # wall time of the first sample in that run
        self._clean_since_s = None        # sim time when air became clean (for clearing)
        self._fallback_until_s = None     # offline backup: fan runs until this sim time

    # ---- Gas rule: called for every MQ-2 sample (every 200 ms) ----
    def on_gas_sample(self, rs_r0, sim_time_s):
        """Check one gas sample. Returns "alarm_on", "alarm_off" or None."""
        now_ns = self.clock_ns()          # when this sample reached the rule

        if not self.alarm_active:
            if rs_r0 < config.GAS_ALARM_RS_R0:
                if self._below_count == 0:
                    self._first_cross_ns = now_ns
                self._below_count += 1
                if self._below_count >= config.GAS_DEBOUNCE_SAMPLES:
                    self._raise_alarm(rs_r0, sim_time_s)
                    return "alarm_on"
            else:
                self._below_count = 0     # a single noisy sample doesn't count
            return None

        # Alarm is on: clear only after air stays above the CLEAR threshold for 30 s.
        if rs_r0 > config.GAS_CLEAR_RS_R0:
            if self._clean_since_s is None:
                self._clean_since_s = sim_time_s
            if sim_time_s - self._clean_since_s >= config.GAS_CLEAR_HOLD_S:
                self._clear_alarm(rs_r0, sim_time_s)
                return "alarm_off"
        else:
            self._clean_since_s = None    # any dip restarts the 30 s timer
        return None

    def _raise_alarm(self, rs_r0, sim_time_s):
        # 1-3: local actions first, in this order. The fan relay is NOT switched.
        self.act.set_buzzer(True)
        buzzer_ns = self.clock_ns()
        self.act.set_led(True)
        self.act.lock_fan()
        # 4: measure latency: first sample past the threshold -> buzzer ON (wall clock)
        self.last_latency_ms = round((buzzer_ns - self._first_cross_ns) / 1e6, 3)
        self.alarm_active = True
        self.alarm_count += 1
        self._clean_since_s = None
        # 5: tell the network, but never let that delay or break the alarm
        self._send(rs_r0, sim_time_s)

    def _clear_alarm(self, rs_r0, sim_time_s):
        self.act.set_buzzer(False)
        self.act.set_led(False)
        self.act.unlock_fan()
        self.alarm_active = False
        self._below_count = 0
        self._clean_since_s = None
        self._send(rs_r0, sim_time_s)

    def _send(self, rs_r0, sim_time_s):
        payload = {
            "alarm": self.alarm_active,
            "gas_rs_r0": round(rs_r0, 3),
            "fan_locked": self.act.fan_locked,
            "fan_on": self.act.fan_on,
            "latency_ms": self.last_latency_ms,
            "sim_time_s": round(sim_time_s, 1),
            "steps": config.SAFETY_STEPS if self.alarm_active else [],
            "helpline": config.LPG_HELPLINE,
        }
        if self.publish is None:
            return
        try:
            self.publish(config.TOPICS["safety"], payload)
        except Exception:
            pass                          # broker down: the alarm is already sounding locally

    # ---- Offline backup: called every telemetry tick (5 s) ----
    def check_offline_fallback(self, co2_ppm, offline_s, sim_time_s):
        """If the network is down > 60 s and CO2 > 2000 ppm, run the fan for 15 min.

        Never runs while the fan is locked by a gas alarm.
        """
        if self._fallback_until_s is not None:
            if sim_time_s >= self._fallback_until_s:
                # Switch off when time is up. If a gas alarm locked the fan meanwhile, this is
                # refused; we keep trying each tick and switch off once the alarm clears.
                if self.act.set_fan(False, source="offline_fallback"):
                    self._fallback_until_s = None
            return
        if (offline_s > config.OFFLINE_FALLBACK_AFTER_S
                and co2_ppm > config.OFFLINE_FALLBACK_CO2_PPM
                and not self.act.fan_locked):
            if self.act.set_fan(True, source="offline_fallback"):
                self._fallback_until_s = sim_time_s + config.OFFLINE_FALLBACK_FAN_MIN * 60
