"""Sensor layer. The rest of the edge code only talks to a `SensorSource`.

- `SimulatedSensors` (Round 2): reads the room physics model, then adds the noise and
  rounding a real sensor has (datasheet values) and any scripted faults.
- `RealSensors` (finale): same interface, real drivers on the Raspberry Pi.
  Swapping one for the other is a one-line change in run.py.
"""
import random
from abc import ABC, abstractmethod


class SensorSource(ABC):
    @abstractmethod
    def read_gas(self):
        """MQ-2 via ADS1115: Rs/R0 ratio (lower = more gas). Called every 200 ms."""

    @abstractmethod
    def read_telemetry(self):
        """SCD40 + PMS5003 + INMP441 summary + window contact. Called every 5 s.

        Returns a dict: co2_ppm, temp_c, rh_pct, pm25, pm10, noise_db, voice_ratio, window_open.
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
        # A fault that ends (removed from the scenario) un-freezes the sensor
        for key in list(self._frozen):
            if not any(FIELD[s] == key and k == "freeze" for s, k in faults.items()):
                del self._frozen[key]


class RealSensors(SensorSource):
    """Finale (Jan 2027): real hardware on a Raspberry Pi. Wiring in docs/HARDWARE.md.

    - SCD40 on I2C (address 0x62): CO2, temperature, humidity
    - PMS5003 on UART (/dev/serial0, 9600 baud): PM2.5, PM10
    - MQ-2 -> ADS1115 on I2C (0x48), channel A0: Rs from the voltage divider, / R0 (clean-air calibration)
    - INMP441 on I2S: 1 s Leq in dBA, speech-band (300-3400 Hz) energy share
    - Reed switch on a GPIO pin: window open/closed
    """

    def read_gas(self):
        raise NotImplementedError("Real sensor drivers are added for the finale (see docs/HARDWARE.md)")

    def read_telemetry(self):
        raise NotImplementedError("Real sensor drivers are added for the finale (see docs/HARDWARE.md)")
