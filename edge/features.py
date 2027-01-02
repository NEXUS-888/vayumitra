"""Feature engine: turns raw readings into meaningful numbers (BUILD_PLAN 4.3).

Raw "CO2 = 1,380 ppm" says little. "CO2 rising 21 ppm/min with the window closed, so about
4 people are in the room" is what the correlation rules and the AI actually need.

Small pure functions (easy to test) + one FeatureEngine class that keeps rolling buffers.
"""
import math
from collections import deque

from edge import config
from edge.air_audit import CLEAN_GAS_RS_R0 as AUDIT_CLEAN_GAS, PM25_RISING as AUDIT_PM25_RISING, AirAudit


# ---------- Comfort formulas ----------

def heat_index_c(temp_c, rh_pct):
    """'Feels like' temperature, NOAA method (Rothfusz regression + NOAA adjustments).

    NOAA defines it in Fahrenheit, so we convert, compute, and convert back.
    """
    t = temp_c * 9 / 5 + 32
    rh = rh_pct
    simple = 0.5 * (t + 61.0 + (t - 68.0) * 1.2 + rh * 0.094)
    if (simple + t) / 2 < 80:                     # mild weather: the simple formula is enough
        hi = simple
    else:
        hi = (-42.379 + 2.04901523 * t + 10.14333127 * rh
              - 0.22475541 * t * rh - 0.00683783 * t * t
              - 0.05481717 * rh * rh + 0.00122874 * t * t * rh
              + 0.00085282 * t * rh * rh - 0.00000199 * t * t * rh * rh)
        if rh < 13 and 80 <= t <= 112:            # very dry air feels a bit cooler
            hi -= ((13 - rh) / 4) * math.sqrt((17 - abs(t - 95)) / 17)
        elif rh > 85 and 80 <= t <= 87:           # very humid, warm air feels a bit hotter
            hi += ((rh - 85) / 10) * ((87 - t) / 5)
    return (hi - 32) * 5 / 9


def dew_point_c(temp_c, rh_pct):
    """Temperature at which moisture condenses (Magnus formula, a=17.62, b=243.12 C)."""
    a, b = 17.62, 243.12
    gamma = math.log(max(rh_pct, 0.1) / 100.0) + a * temp_c / (b + temp_c)
    return b * gamma / (a - gamma)


# ---------- Trend ----------

def slope_per_min(values, interval_s):
    """Least-squares slope of evenly spaced samples, in units per minute."""
    n = len(values)
    if n < 2:
        return 0.0
    x_mean = (n - 1) / 2
    y_mean = sum(values) / n
    num = sum((i - x_mean) * (y - y_mean) for i, y in enumerate(values))
    den = sum((i - x_mean) ** 2 for i in range(n))
    per_sample = num / den
    return per_sample * 60.0 / interval_s


# ---------- Occupancy ----------

def air_changes_per_hour(window_open, fan_on):
    ach = config.ACH_WINDOW if window_open else config.ACH_CLOSED
    if fan_on:
        ach += config.ACH_FAN
    return ach


def estimate_occupancy(co2_ppm, co2_slope_ppm_min, ach_per_h,
                       volume_m3=config.ROOM_VOLUME_M3, co2_out=config.OUTDOOR_CO2_PPM):
    """How many people explain the CO2 we see? (CO2 mass balance)

    CO2 change = people x 300/V - ventilation x (C - C_out)
    so  people = V x (slope + ventilation x (C - C_out)) / 300
    """
    removal_per_min = ach_per_h / 60.0
    people = volume_m3 * (co2_slope_ppm_min + removal_per_min * (co2_ppm - co2_out)) / config.CO2_PER_PERSON
    return max(0, round(people))


def voice_occupancy(voice_ratios):
    """Microphone view of occupancy from the share of time someone was speaking (last 2 min)."""
    if not voice_ratios:
        return "empty"
    avg = sum(voice_ratios) / len(voice_ratios)
    if avg >= config.VOICE_PRESENT_RATIO:
        return "present"
    if avg >= config.VOICE_LIKELY_RATIO:
        return "likely_present"
    return "empty"


# ---------- Sensor faults ----------

def is_flatline(values, noise_floor, samples=config.FLATLINE_SAMPLES):
    """A real sensor always jitters. Almost no change over 12 samples = frozen sensor."""
    if len(values) < samples:
        return False
    recent = list(values)[-samples:]
    mean = sum(recent) / samples
    std = math.sqrt(sum((v - mean) ** 2 for v in recent) / samples)
    return std < noise_floor


def is_jump(prev, cur, max_step):
    """A change bigger than physics allows in one 5 s step = sensor glitch."""
    if prev is None or cur is None:
        return False
    return abs(cur - prev) > max_step


# ---------- Deviation from normal ----------

class Baseline:
    """Slowly-adapting 'normal' for one signal (EWMA mean and variance) -> z-score."""

    def __init__(self, std_floor, alpha=config.EWMA_ALPHA, warmup=config.WINDOW_1MIN):
        self.mean = None
        self.var = 0.0
        self.count = 0
        self.std_floor = std_floor
        self.alpha = alpha
        self.warmup = warmup

    def update(self, x):
        """Return how unusual x is (z-score vs the baseline so far), then learn from it."""
        if self.mean is None:
            self.mean, self.count = x, 1
            return 0.0
        z = 0.0
        if self.count >= self.warmup:
            z = (x - self.mean) / max(math.sqrt(self.var), self.std_floor)
        diff = x - self.mean
        self.mean += self.alpha * diff
        self.var = (1 - self.alpha) * (self.var + self.alpha * diff * diff)
        self.count += 1
        return z


# Smallest spread we trust for a z-score, so tiny jitter doesn't look "unusual".
Z_STD_FLOOR = {"co2_ppm": 15.0, "temp_c": 0.2, "rh_pct": 1.0, "pm25": 3.0, "noise_db": 1.5}
SHORT = {"co2_ppm": "co2", "temp_c": "temp", "rh_pct": "rh", "pm25": "pm25", "noise_db": "noise"}


# ---------- The engine ----------

class FeatureEngine:
    """Feed it one telemetry message every 5 s; it returns the feature message."""

    def __init__(self, volume_m3=config.ROOM_VOLUME_M3, co2_out=config.OUTDOOR_CO2_PPM, coarse_steps=None,
                 max_step=None):
        """coarse_steps: {"temp_c": 1.0} for sensors that only show big steps (the real DHT11).
        For those, a steady value is not a "frozen" sensor and a one-step change is not a trend.
        max_step: other limits for "jumped impossibly fast", for a small sensor people can touch."""
        self.coarse_steps = coarse_steps or {}
        self.max_step = {**config.MAX_STEP_5S, **(max_step or {})}
        self.volume_m3 = volume_m3
        self.co2_out = co2_out
        size = config.WINDOW_5MIN
        self.buf = {k: deque(maxlen=size) for k in ("co2_ppm", "temp_c", "rh_pct", "pm25", "pm10",
                                                    "noise_db", "voice_ratio", "gas_rs_r0")}
        self.baselines = {k: Baseline(Z_STD_FLOOR[k]) for k in SHORT}
        self.prev = {}
        self.ach_history = deque(maxlen=config.WINDOW_2MIN)
        self.last_occ = None
        self.audit = AirAudit(co2_out=co2_out)   # measures the real fan from CO2 decay

    def update(self, telemetry, fan_on):
        for key, buf in self.buf.items():
            buf.append(telemetry[key])

        def avg(key, n):
            recent = list(self.buf[key])[-n:]
            return sum(recent) / len(recent)

        def slope(key, n=config.WINDOW_5MIN):
            recent = list(self.buf[key])[-n:]
            if key in self.coarse_steps and max(recent) - min(recent) <= self.coarse_steps[key]:
                return 0.0
            return slope_per_min(recent, config.TELEMETRY_PERIOD_S)

        n1, n5 = config.WINDOW_1MIN, config.WINDOW_5MIN
        window_open = bool(telemetry.get("window_open", False))
        # Ventilation assumed now: rated fan until the Air Audit has measured the real one
        ach = self.audit.ach_for(window_open, fan_on)
        temp, rh = telemetry["temp_c"], telemetry["rh_pct"]
        co2_avg1, co2_slope = avg("co2_ppm", n1), slope("co2_ppm")
        # Occupancy uses a shorter 2-min slope so it reacts quickly when people come and go
        co2_slope2 = slope("co2_ppm", config.WINDOW_2MIN)
        # The mass balance assumes ventilation was steady over those 2 min. Right after a
        # window/fan change it isn't, so keep the last estimate until it settles.
        self.ach_history.append(ach)
        settling = len(set(self.ach_history)) > 1 and self.last_occ is not None
        if not settling:
            self.last_occ = estimate_occupancy(co2_avg1, co2_slope2, ach, self.volume_m3, self.co2_out)

        out = {
            "ts": telemetry["ts"],
            "room": telemetry["room"],
            "co2_avg1": round(co2_avg1, 1),
            "co2_avg5": round(avg("co2_ppm", n5), 1),
            "co2_slope": round(co2_slope, 2),                      # ppm per minute
            "temp_avg1": round(avg("temp_c", n1), 2),
            "temp_slope": round(slope("temp_c") * 10, 3),          # C per 10 minutes
            "rh_avg1": round(avg("rh_pct", n1), 2),
            "rh_slope": round(slope("rh_pct") * 10, 3),            # %RH per 10 minutes
            "pm25_avg1": round(avg("pm25", n1), 1),
            "pm25_avg5": round(avg("pm25", n5), 1),
            "pm25_slope": round(slope("pm25"), 2),                 # ug/m3 per minute
            "pm10_avg1": round(avg("pm10", n1), 1),
            "outdoor_pm25": telemetry.get("outdoor_pm25"),            # None = not known
            "gas_rs_r0": round(telemetry["gas_rs_r0"], 3),
            "gas_avg1": round(avg("gas_rs_r0", n1), 3),
            "gas_slope": round(slope("gas_rs_r0", n1), 3),         # Rs/R0 per minute (negative = more gas)
            "heat_index_c": round(heat_index_c(temp, rh), 2),
            "dew_point_c": round(dew_point_c(temp, rh), 2),
            "occ_co2": self.last_occ,
            "occ_settling": settling,
            "occ_voice": voice_occupancy(list(self.buf["voice_ratio"])[-config.WINDOW_2MIN:]),
            "noise_avg5": round(avg("noise_db", n5), 1),
            "window_open": window_open,
            "fan_on": fan_on,
            "ach": round(ach, 2),
            "fan_ach": round(self.audit.fan_ach, 2),
        }

        out["fault_flatline"] = [SHORT[k] for k in SHORT
                                 if k not in self.coarse_steps and is_flatline(self.buf[k], config.NOISE_FLOOR[k])]
        out["fault_jump"] = [SHORT[k] for k in self.max_step
                             if is_jump(self.prev.get(k), telemetry[k], self.max_step[k])]
        for key, short in SHORT.items():
            out[f"{short}_z"] = round(self.baselines[key].update(telemetry[key]), 2)

        self.prev = {k: telemetry[k] for k in SHORT}

        # Air Audit: in an empty room, the CO2 decay measures the real ventilation
        new = self.audit.update(telemetry["co2_ppm"], voice_empty=out["occ_voice"] == "empty",
                                window_open=window_open, fan_on=fan_on,
                                co2_healthy="co2" not in out["fault_flatline"] + out["fault_jump"],
                                other_co2_source=(out["gas_avg1"] < AUDIT_CLEAN_GAS
                                                  or out["pm25_slope"] > AUDIT_PM25_RISING))
        last = self.audit.last or {}
        out["audit_running"] = self.audit.in_progress
        out["audit_new"] = new is not None
        out["audit_ach_measured"] = last.get("ach_measured")
        out["audit_ach_assumed"] = last.get("ach_assumed")
        out["audit_fan_pct"] = last.get("fan_pct")
        out["audit_precision_pct"] = last.get("precision_pct")
        return out
