"""Air Audit: measures how much fresh air the room REALLY gets, with no extra sensor.

The idea: the CO2 people breathe out is a free tracer gas.
When the room is empty, nothing adds CO2, so it decays toward the outdoor level:

    C(t) - C_out = (C0 - C_out) * e^(-lambda * t)

Take the log and it becomes a straight line whose slope is the air-change rate:

    ln(C - C_out) = ln(C0 - C_out) - lambda * t

So a least-squares line through ln(C - C_out) gives lambda: the real ventilation, measured.
This is the "concentration decay" tracer-gas method building engineers use (ASTM E741),
except the tracer costs nothing.

Why it matters: every forecast and head count VayuMitra makes assumes a fan strength. A clogged
filter or a slipping belt silently breaks those numbers. The audit measures the fan, reports
"the fan moves only 35% of its rated air", and recalibrates the forecasts.

When a test runs (all must hold, for 5 minutes):
  - the microphone has heard nobody for 2 minutes (an empty room: nothing adds CO2)
  - window and fan unchanged during the test
  - CO2 well above outdoor (a clear signal) and the CO2 sensor healthy
  - clean air: no smoke or gas (a flame makes CO2 too, so it would spoil the test)
A test is accepted only if the slope is precise (within 10%) and both halves of the test decay
at the same rate (otherwise something changed mid-test, like a door opening).

Honest limit: people sitting in total silence look like a weaker fan. The finale hardware adds the
camera's people count (0) as a second check before a test.
"""
import math

from edge import config

TEST_SAMPLES = int(300 / config.TELEMETRY_PERIOD_S)   # 5 minutes of 5-s readings
MIN_EXCESS_PPM = 150.0      # CO2 must start at least this far above outdoor
END_EXCESS_PPM = 60.0       # ...and stay above this (log of tiny differences = noise)
MAX_PRECISION_PCT = 10.0    # standard error of the slope, as % of the slope
MAX_HALVES_MISMATCH = 0.30  # the two halves of the test may differ by at most 30%
CLEAN_GAS_RS_R0 = 8.5       # MQ-2 Rs/R0 at or above this = no smoke or gas (clean air ~9.8)
PM25_RISING = 2.0           # ug/m3 per min: particles rising = something is burning or cooking
WEAK_FAN_PCT = 60           # below this the fan needs service (used by the Node-RED rule)


def _line(xs, ys):
    """Least-squares line. Returns (slope, standard error of the slope)."""
    n = len(xs)
    mx, my = sum(xs) / n, sum(ys) / n
    sxx = sum((x - mx) ** 2 for x in xs)
    slope = sum((x - mx) * (y - my) for x, y in zip(xs, ys)) / sxx
    resid = [y - (my + slope * (x - mx)) for x, y in zip(xs, ys)]
    se = math.sqrt(sum(r * r for r in resid) / (n - 2) / sxx) if n > 2 else float("inf")
    return slope, se


def decay_ach(co2_values, interval_s, co2_out):
    """Air changes per hour from CO2 readings taken in an empty room, or None if not a clean test.

    Returns {"ach", "precision_pct", "halves_mismatch_pct"}.
    """
    if len(co2_values) < 12:
        return None
    excess = [c - co2_out for c in co2_values]
    if excess[0] < MIN_EXCESS_PPM or min(excess) < END_EXCESS_PPM:
        return None
    t = [i * interval_s / 60.0 for i in range(len(excess))]   # minutes
    y = [math.log(e) for e in excess]
    slope, se = _line(t, y)
    if slope >= 0:                                           # not decaying at all
        return None
    precision = 100 * se / -slope
    half = len(t) // 2
    s1, _ = _line(t[:half], y[:half])
    s2, _ = _line(t[half:], y[half:])
    mismatch = abs(s1 - s2) / -slope
    if precision > MAX_PRECISION_PCT or mismatch > MAX_HALVES_MISMATCH:
        return None
    return {"ach": -slope * 60, "precision_pct": precision, "halves_mismatch_pct": 100 * mismatch}


class AirAudit:
    """Feed it every 5-s reading. Runs tests by itself when the room allows, learns the real fan."""

    def __init__(self, co2_out=config.OUTDOOR_CO2_PPM):
        self.co2_out = co2_out
        self.fan_ach = config.ACH_FAN      # what the fan adds; rated value until measured
        self.buf = []
        self.state = None                   # (window_open, fan_on) during the current test
        self.fan_tested_this_spell = False  # one fan test per empty spell (bounds the fan hold)
        self.last = None                    # last accepted result

    def ach_for(self, window_open, fan_on):
        """Air changes per hour VayuMitra assumes now (with the measured fan, once known)."""
        ach = config.ACH_WINDOW if window_open else config.ACH_CLOSED
        return ach + (self.fan_ach if fan_on else 0.0)

    @property
    def in_progress(self):
        return bool(self.buf)

    def wants_fan_hold(self):
        """True while a fan test is running: the fan timer should wait for it to finish."""
        return self.in_progress and self.state is not None and self.state[1] and not self.fan_tested_this_spell

    def _restart(self):
        self.buf, self.state = [], None

    def update(self, co2_ppm, voice_empty, window_open, fan_on, co2_healthy=True, other_co2_source=False):
        """Add one reading. Returns a result dict when a test completes, else None.

        other_co2_source: smoke or gas in the air (a flame adds CO2), so the room is not 'empty'.
        """
        if not voice_empty:
            self.fan_tested_this_spell = False      # people are back: a later empty spell may test again
        state = (bool(window_open), bool(fan_on))
        usable = (voice_empty and co2_healthy and not other_co2_source
                  and co2_ppm - self.co2_out >= END_EXCESS_PPM)
        if not usable or (self.buf and state != self.state):
            self._restart()
        if not usable:
            return None
        if not self.buf and (co2_ppm - self.co2_out < MIN_EXCESS_PPM or (fan_on and self.fan_tested_this_spell)):
            return None                             # not enough signal to start / fan already tested
        self.state = state
        self.buf.append(co2_ppm)
        if len(self.buf) < TEST_SAMPLES:
            return None

        fit = decay_ach(self.buf, config.TELEMETRY_PERIOD_S, self.co2_out)
        window_open, fan_on = self.state
        assumed = self.ach_for(window_open, fan_on)
        self._restart()
        if fit is None:
            return None
        result = {
            "ach_measured": round(fit["ach"], 2),
            "ach_assumed": round(assumed, 2),
            "window_open": window_open,
            "fan_on": fan_on,
            "minutes": TEST_SAMPLES * config.TELEMETRY_PERIOD_S / 60,
            "precision_pct": round(fit["precision_pct"], 1),
            "fan_pct": None,
        }
        if fan_on and not window_open:
            # Measured total minus the (assumed) leakage = what the fan really adds
            fan_measured = max(0.05, fit["ach"] - config.ACH_CLOSED)
            result["fan_pct"] = round(100 * fan_measured / config.ACH_FAN)
            self.fan_ach = fan_measured
            self.fan_tested_this_spell = True
        self.last = result
        return result
