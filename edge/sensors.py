"""Sensor layer. The rest of the edge code only talks to a `SensorSource`.

- `SimulatedSensors` (Round 2): reads the room physics model, then adds the noise and
  rounding a real sensor has (datasheet values) and any scripted faults.
- `RealSensors` (finale): same interface, fed by the real ESP32 node over MQTT (edge/run_esp32.py).
"""
import math
import random
import time
from abc import ABC, abstractmethod


class SensorSource(ABC):
    @abstractmethod
    def read_gas(self):
        """MQ-2 via ADS1115: Rs/R0 ratio (lower = more gas). Called every 200 ms."""

    @abstractmethod
    def read_telemetry(self):
        """SCD40 + PMS5003 + INMP441 summary + window contact. Called every 5 s.

        Returns a dict: co2_ppm, temp_c, rh_pct, pm25, pm10, noise_db, voice_ratio, window_open, outdoor_pm25.
        """


# Sensor noise (1 standard deviation) and output resolution, from the datasheets
NOISE = {
    "co2_ppm": 8.0,       # SCD40 repeatability +-10 ppm
    "temp_c": 0.03,
    "rh_pct": 0.2,
    "noise_db": 0.8,
}
SPIKE_SIZE = {"co2": 800.0, "temp": 15.0, "rh": 30.0, "pm25": 500.0}
FIELD = {"co2": "co2_ppm", "temp": "temp_c", "rh": "rh_pct", "pm25": "pm25"}


class SimulatedSensors(SensorSource):
    def __init__(self, model, seed=1):
        self.model = model
        self.drivers = None                 # run.py sets the current scenario drivers
        self.rng = random.Random(seed)      # seeded: the same scenario gives the same readings
        self._frozen = {}                   # fault "freeze": the value the sensor got stuck at
        self._spiked = set()                # fault "spike": one bad reading, once

    def read_gas(self):
        value = self.model.gas_rs_r0 * (1 + self.rng.gauss(0, 0.01))     # ~1% electrical noise
        return round(value, 3)                                          # ADS1115 is 16-bit

    def read_telemetry(self):
        m, g = self.model, self.rng
        pm_noise = lambda v: max(0, round(v + g.gauss(0, max(1.0, 0.05 * v))))   # PMS5003, 1 ug/m3 steps
        reading = {
            "co2_ppm": round(m.co2_ppm + g.gauss(0, NOISE["co2_ppm"])),            # 1 ppm steps
            "temp_c": round(m.temp_c + g.gauss(0, NOISE["temp_c"]), 2),
            "rh_pct": round(min(100, m.rh_pct + g.gauss(0, NOISE["rh_pct"])), 2),
            "pm25": pm_noise(m.pm25),
            "pm10": pm_noise(m.pm10),
            "noise_db": round(m.noise_db + g.gauss(0, NOISE["noise_db"]), 1),
            "voice_ratio": round(min(1.0, max(0.0, m.voice_ratio + g.gauss(0, 0.03))), 2),
            "window_open": bool(self.drivers.window) if self.drivers else False,   # reed switch
            # Air outside, as a public air-quality station would report it (no sensor of our own)
            "outdoor_pm25": round(self.drivers.outdoor_pm25) if self.drivers else None,
        }
        self._apply_faults(reading)
        return reading

    def _apply_faults(self, reading):
        faults = self.drivers.faults if self.drivers else {}
        for sensor, kind in faults.items():
            key = FIELD[sensor]
            if kind == "freeze":
                self._frozen.setdefault(key, reading[key])
                reading[key] = self._frozen[key]
            elif kind == "spike" and sensor not in self._spiked:
                self._spiked.add(sensor)
                reading[key] = round(reading[key] + SPIKE_SIZE[sensor], 2)
        self._spiked &= set(faults)         # a spike that ended may happen again later
        # A fault that ends (removed from the scenario) un-freezes the sensor
        for key in list(self._frozen):
            if not any(FIELD[s] == key and k == "freeze" for s, k in faults.items()):
                del self._frozen[key]


# DHT11 display steps: it shows whole-degree style steps, so a steady value is normal (not a frozen
# sensor) and a change of one step inside 5 minutes is not a trend. Used by edge/features.py.
DHT11_STEPS = {"temp_c": 1.0, "rh_pct": 2.0}

# Breathing on the sensor or holding it is a real change, and a big one (humidity +25 % in 5 s, measured).
# Only bigger steps than these mean a broken reading, for example a sudden 0.
DHT11_MAX_STEP = {"temp_c": 10.0, "rh_pct": 60.0}


class RealSensors(SensorSource):
    """Finale: real readings from the ESP32 node (firmware/esp32), received over MQTT.

    Real:      temperature + humidity (DHT11), sound level + speech share (INMP441),
               gas (MQ-2), window switch.
    Simulated: CO2, PM2.5, PM10, outdoor PM2.5 (no sensor in our budget). They come from the room model and are
               listed in the "simulated" field, so every screen can label them.

    The gas ALARM is not here: it runs on the ESP32 itself.
    """
    SIMULATED = ["co2_ppm", "pm25", "pm10", "outdoor_pm25"]
    SHORT = {"temp_c": "temp", "rh_pct": "rh", "noise_db": "noise", "voice_ratio": "noise", "gas_rs_r0": "gas"}
    OFFLINE_S = 15.0        # no message for 3 periods: the ESP32 is offline
    MISSING_S = 30.0        # one failed DHT11 read is normal; 30 s without a value is a fault

    def __init__(self, model, seed=1, clock=time.monotonic):
        self.sim = SimulatedSensors(model, seed=seed)
        self.clock = clock
        self.window_open = False
        self.warming_up = True
        self.last_msg = None                 # when the ESP32 last spoke
        self.good = {}                       # field -> last good value
        self.good_at = {}                    # field -> when it was read

    @property
    def drivers(self):
        return self.sim.drivers

    @drivers.setter
    def drivers(self, d):
        self.sim.drivers = d

    def on_message(self, msg):
        """One raw message from vayumitra/<room>/esp32 (every 5 s)."""
        now = self.clock()
        if self.last_msg is None:
            self.good_at = {field: now for field in self.SHORT}    # give every sensor 30 s to show up
        self.last_msg = now
        self.window_open = msg.get("window_open") is True
        self.warming_up = msg.get("gas_warming_up") is True
        for field in self.SHORT:
            value = msg.get(field)
            if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value):
                self.good[field] = float(value)
                self.good_at[field] = now
        if self.warming_up:
            self.good_at["gas_rs_r0"] = now  # no gas value for the first 2 minutes: normal

    def continue_from(self, other):
        """Take over what the board said so far (after a Test Lab simulation)."""
        for name in ("window_open", "warming_up", "last_msg", "good", "good_at"):
            setattr(self, name, getattr(other, name))

    def online(self):
        return self.last_msg is not None and self.clock() - self.last_msg <= self.OFFLINE_S

    def missing(self):
        """Sensors that stopped answering, e.g. ["temp"]. The rules then ignore them."""
        now = self.clock()
        return sorted({short for field, short in self.SHORT.items()
                       if now - self.good_at.get(field, now) > self.MISSING_S})

    def read_gas(self):
        return self.good.get("gas_rs_r0", 9.8)       # 9.8 = clean air, only until the MQ-2 is warm

    def read_telemetry(self):
        reading = self.sim.read_telemetry()          # CO2 + PM from the model...
        for field in ("temp_c", "rh_pct", "noise_db", "voice_ratio"):
            reading[field] = self.good.get(field, reading[field])     # ...everything else is real
        reading["window_open"] = self.window_open
        # A value the board has not sent yet still comes from the model: label it, too
        reading["simulated"] = self.SIMULATED + [f for f in ("temp_c", "rh_pct", "noise_db", "voice_ratio") if f not in self.good]
        return reading
