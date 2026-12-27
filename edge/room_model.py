"""Room physics model (the "digital twin").

Scenarios only say WHAT HAPPENS in the room (people walk in, a window opens, gas leaks).
This model turns that into sensor readings with simple, well-known physics. No story types sensor
values by hand, so the patterns the correlation engine finds are not rigged. (Only the Test Lab page
can force a value, for trying things out; it is labelled on screen and no KPI uses it.)

Every equation is first order ("a source fills the room, ventilation empties it").
Units: time in minutes inside the equations, room volume V in m3.
"""
import math
from dataclasses import dataclass, field

from edge import config

# ---- Physical constants (sources in comments; details in docs/INTELLIGENCE.md) ----
CO2_PERSON_LPM = 0.3          # L/min CO2 breathed out by a seated adult (ASHRAE)
CO2_FIRE_LPM = 2.0            # small kitchen fire
PERSON_HEAT_W = 80            # sensible heat of a seated adult
COOKING_HEAT_W = 800          # share of a gas stove's heat that stays in the room
FIRE_HEAT_W = 3000
WALL_UA_W_PER_K = 150         # heat lost/absorbed by walls + furniture (lumped)
TEMP_TAU_MIN = 30             # how quickly room temperature follows its heat balance
AIR_HEAT_CAPACITY = 1200      # J/(m3.K): heat carried away by ventilation air
PERSON_MOISTURE_G_H = 50      # water vapour breathed out per person
COOKING_MOISTURE_G_H = 400    # boiling pots
MOISTURE_BUFFER_PER_H = 1.0   # walls and furniture soak up moisture
PM25_DEPOSITION_PER_H = 0.2   # particles settling on surfaces
PM10_DEPOSITION_PER_H = 0.5   # bigger particles settle faster
COOKING_PM25_UG_MIN = 1500    # frying / tadka
COOKING_PM10_UG_MIN = 2000
FIRE_PM25_UG_MIN = 15000
FIRE_PM10_UG_MIN = 20000
OUTDOOR_PM10_RATIO = 1.6      # outdoor PM10 vs PM2.5
COOKING_SMOKE_PPM_MIN = 10    # cooking vapours seen by the MQ-2 (as smoke-equivalent ppm)
FIRE_SMOKE_PPM_MIN = 2000
SMOKE_DECAY_PER_H = 2.0       # smoke particles settle and stick to surfaces
NOISE_BASE_DBA = 32           # quiet room
NOISE_FAN_DBA = 45
NOISE_COOKING_DBA = 50

# ---- MQ-2 gas sensor curves ----
# Two points per gas, read off the log-log sensitivity chart in the MQ-2 datasheet
# (Winsen/Hanwei, proposal ref [10]); between them the curve is a straight line on log-log
# axes, i.e. a power law  Rs/R0 = r1 * (ppm / p1) ** slope.
MQ2_LPG_POINTS = ((200, 1.62), (10000, 0.26))
MQ2_SMOKE_POINTS = ((200, 3.4), (10000, 0.6))


def _power_law(points, ppm):
    (p1, r1), (p2, r2) = points
    slope = math.log(r2 / r1) / math.log(p2 / p1)
    return r1 * (ppm / p1) ** slope


def mq2_rs_r0(lpg_ppm=0.0, smoke_ppm=0.0):
    """MQ-2 reading (Rs/R0) for the gas in the room. Lower = more gas; clean air = 9.8.

    Simplification: the gas that lowers the reading most sets the value.
    """
    reading = config.GAS_CLEAN_AIR_RS_R0
    if lpg_ppm > 0:
        reading = min(reading, _power_law(MQ2_LPG_POINTS, lpg_ppm))
    if smoke_ppm > 0:
        reading = min(reading, _power_law(MQ2_SMOKE_POINTS, smoke_ppm))
    return reading


def saturation_vapour_g_m3(temp_c):
    """Most water vapour air can hold at this temperature (Magnus formula)."""
    e_hpa = 6.112 * math.exp(17.62 * temp_c / (243.12 + temp_c))
    return 216.7 * e_hpa / (temp_c + 273.15)


@dataclass
class Drivers:
    """What is happening in and around the room right now (set by the scenario)."""
    people: int = 0
    talking: float = 0.0               # fraction of people talking
    speech_db: float = 52.0            # one talker, conversational voice, heard at a wall sensor
    window: bool = False
    outdoor_temp_c: float = config.OUTDOOR_TEMP_C
    outdoor_rh_pct: float = config.OUTDOOR_RH_PCT
    outdoor_co2_ppm: float = config.OUTDOOR_CO2_PPM
    outdoor_pm25: float = config.OUTDOOR_PM25
    heat_load_w: float = 0.0           # sun through windows, appliances
    cooking: bool = False
    gas_leak_lpm: float = 0.0          # LPG leak, litres per minute
    fire: bool = False
    faults: dict = field(default_factory=dict)   # sensor faults, e.g. {"co2": "freeze"}
    # HIDDEN TRUTH for tests: how much of its rated air the fan really moves (1.0 = healthy,
    # 0.35 = clogged filter). Only the physics knows this; VayuMitra has to measure it.
    fan_efficiency: float = 1.0


class RoomModel:
    def __init__(self, co2_ppm=config.OUTDOOR_CO2_PPM, temp_c=config.OUTDOOR_TEMP_C,
                 rh_pct=config.OUTDOOR_RH_PCT, pm25=20.0, pm10=None,
                 volume_m3=config.ROOM_VOLUME_M3):
        self.volume = volume_m3
        self.co2_ppm = co2_ppm
        self.temp_c = temp_c
        self.water_g_m3 = rh_pct / 100 * saturation_vapour_g_m3(temp_c)
        self.pm25 = pm25
        self.pm10 = pm10 if pm10 is not None else pm25 * 1.4
        self.lpg_ppm = 0.0
        self.smoke_ppm = 0.0
        self.noise_db = NOISE_BASE_DBA
        self.voice_ratio = 0.0

    @property
    def rh_pct(self):
        return min(100.0, 100 * self.water_g_m3 / saturation_vapour_g_m3(self.temp_c))

    @property
    def gas_rs_r0(self):
        return mq2_rs_r0(self.lpg_ppm, self.smoke_ppm)

    def step(self, d, fan_on, dt_s):
        """Advance the room by dt_s seconds."""
        dt = dt_s / 60.0                                   # minutes
        V = self.volume

        # Ventilation: air changes per hour -> fraction of room air replaced per minute
        ach = config.ACH_WINDOW if d.window else config.ACH_CLOSED
        if fan_on:
            ach += config.ACH_FAN * d.fan_efficiency
        vent = ach / 60.0

        # CO2: breathing (+ fire) adds, ventilation pulls toward outdoor level
        co2_source_lpm = d.people * CO2_PERSON_LPM + (CO2_FIRE_LPM if d.fire else 0)
        self.co2_ppm += (co2_source_lpm * 1000 / V - vent * (self.co2_ppm - d.outdoor_co2_ppm)) * dt

        # Temperature: drifts toward the temperature where heat in = heat out
        heat_w = (d.people * PERSON_HEAT_W + d.heat_load_w
                  + (COOKING_HEAT_W if d.cooking else 0) + (FIRE_HEAT_W if d.fire else 0))
        loss_w_per_k = WALL_UA_W_PER_K + AIR_HEAT_CAPACITY * V * ach / 3600
        temp_eq = d.outdoor_temp_c + heat_w / loss_w_per_k
        self.temp_c += (temp_eq - self.temp_c) / TEMP_TAU_MIN * dt

        # Humidity: people and cooking add water vapour; ventilation + walls pull toward outdoor
        water_out = d.outdoor_rh_pct / 100 * saturation_vapour_g_m3(d.outdoor_temp_c)
        water_g_min = (d.people * PERSON_MOISTURE_G_H + (COOKING_MOISTURE_G_H if d.cooking else 0)) / 60
        removal = vent + MOISTURE_BUFFER_PER_H / 60
        self.water_g_m3 += (water_g_min / V - removal * (self.water_g_m3 - water_out)) * dt
        self.water_g_m3 = min(self.water_g_m3, saturation_vapour_g_m3(self.temp_c))   # condenses

        # Particles: sources fill, ventilation exchanges with outdoor, deposition removes
        pm25_src = (COOKING_PM25_UG_MIN if d.cooking else 0) + (FIRE_PM25_UG_MIN if d.fire else 0)
        pm10_src = (COOKING_PM10_UG_MIN if d.cooking else 0) + (FIRE_PM10_UG_MIN if d.fire else 0)
        self.pm25 += (pm25_src / V + vent * d.outdoor_pm25
                      - (vent + PM25_DEPOSITION_PER_H / 60) * self.pm25) * dt
        self.pm10 += (pm10_src / V + vent * d.outdoor_pm25 * OUTDOOR_PM10_RATIO
                      - (vent + PM10_DEPOSITION_PER_H / 60) * self.pm10) * dt

        # LPG: leak fills the room, ventilation removes it (LPG is heavy; sensor is mounted low)
        self.lpg_ppm += (d.gas_leak_lpm * 1000 / V - vent * self.lpg_ppm) * dt
        smoke_src = (COOKING_SMOKE_PPM_MIN if d.cooking else 0) + (FIRE_SMOKE_PPM_MIN if d.fire else 0)
        self.smoke_ppm += (smoke_src - (vent + SMOKE_DECAY_PER_H / 60) * self.smoke_ppm) * dt
        self.lpg_ppm = max(0.0, self.lpg_ppm)
        self.smoke_ppm = max(0.0, self.smoke_ppm)

        # Noise: sound energies add up (log sum), one source per talker
        talkers = d.people * d.talking
        energy = 10 ** (NOISE_BASE_DBA / 10) + talkers * 10 ** (d.speech_db / 10)
        if fan_on:
            energy += 10 ** (NOISE_FAN_DBA / 10)
        if d.cooking:
            energy += 10 ** (NOISE_COOKING_DBA / 10)
        self.noise_db = 10 * math.log10(energy)
        # Share of time someone is speaking = chance that at least one person talks
        self.voice_ratio = 1 - (1 - d.talking) ** d.people if d.people > 0 else 0.0
