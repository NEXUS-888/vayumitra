"""All edge settings in one place: room, timing, thresholds and MQTT topics.

Every number here is documented in docs/INTELLIGENCE.md and docs/SAFETY.md.
"""
import os
import re

# --- Room ---
# One edge device = one room. Set ROOM_ID / ROOM_NAME per device (docker-compose does this for
# the 3 demo rooms). The id goes into every MQTT topic, so it must be a short plain name.
ROOM_ID = os.environ.get("ROOM_ID", "room1")
ROOM_NAME = os.environ.get("ROOM_NAME", "Classroom")   # room1 is the classroom in the demo building
ROOM_ID_PATTERN = r"[A-Za-z0-9][A-Za-z0-9_-]{0,31}"
if not re.fullmatch(ROOM_ID_PATTERN, ROOM_ID) or ROOM_ID == "building":
    raise SystemExit(f"ROOM_ID must be a short plain name like 'kitchen' (letters, digits, - or _), got {ROOM_ID!r}")
ROOM_VOLUME_M3 = 30.0          # a typical 4 m x 3 m x 2.5 m room
PREFERRED_TEMP_C = 24.0

# Air changes per hour (ACH): how many times per hour the room air is replaced.
ACH_CLOSED = 0.5               # leaks around doors/windows
ACH_WINDOW = 4.0               # one window open
ACH_FAN = 4.0                  # exhaust fan adds this on top

# Outdoor defaults (a warm Indian city day)
OUTDOOR_CO2_PPM = 420.0
OUTDOOR_TEMP_C = 30.0
OUTDOOR_RH_PCT = 60.0
OUTDOOR_PM25 = 30.0

# --- Timing (simulation seconds) ---
GAS_PERIOD_S = 0.2             # MQ-2 read every 200 ms (safety rule sees every sample)
GAS_PUBLISH_PERIOD_S = 1.0     # but only 1 sample per second goes to MQTT
TELEMETRY_PERIOD_S = 5.0       # SCD40, PMS5003, INMP441 summary every 5 s

# --- Gas safety rule (the ONLY hard-coded rule) ---
# MQ-2 output is Rs/R0: LOWER means MORE gas. Clean air is about 9.8 (datasheet).
GAS_CLEAN_AIR_RS_R0 = 9.8
GAS_ALARM_RS_R0 = 0.8          # about 900 ppm LPG, ~5% of LPG's lower explosive limit
GAS_CLEAR_RS_R0 = 1.2          # about 380 ppm LPG; gap = hysteresis, no flicker
GAS_DEBOUNCE_SAMPLES = 2       # 2 samples in a row (~400 ms) so one noisy sample can't trigger
GAS_CLEAR_HOLD_S = 30.0        # air must stay clean this long before the alarm clears
LPG_HELPLINE = "1906"          # India LPG emergency helpline

SAFETY_STEPS = [
    "Close the gas cylinder regulator.",
    "Do not touch any electrical switch (a spark can ignite gas).",
    "Leave the room and keep the door open.",
    f"Call the LPG emergency helpline {LPG_HELPLINE}.",
]

# Offline backup: if the network is down, still protect people from very stale air.
OFFLINE_FALLBACK_AFTER_S = 60.0
OFFLINE_FALLBACK_CO2_PPM = 2000.0
OFFLINE_FALLBACK_FAN_MIN = 15.0

# --- Feature engine ---
WINDOW_1MIN = int(60 / TELEMETRY_PERIOD_S)      # 12 samples
WINDOW_5MIN = int(300 / TELEMETRY_PERIOD_S)     # 60 samples
WINDOW_2MIN = int(120 / TELEMETRY_PERIOD_S)     # 24 samples (voice occupancy)
CO2_PER_PERSON = 300.0         # ppm*m3/min: 0.3 L/min CO2 per seated adult (ASHRAE)
FLATLINE_SAMPLES = 12

# A real sensor always jitters a little. Less jitter than this over 12 samples = frozen.
NOISE_FLOOR = {"co2_ppm": 1.0, "temp_c": 0.005, "rh_pct": 0.02, "pm25": 0.3, "noise_db": 0.05}

# Biggest change physically possible in 5 s. Anything larger = sensor glitch.
MAX_STEP_5S = {"co2_ppm": 300.0, "temp_c": 2.0, "rh_pct": 10.0}

VOICE_PRESENT_RATIO = 0.3      # people talking at least 30% of the time
VOICE_LIKELY_RATIO = 0.05

EWMA_ALPHA = 0.02              # how fast the "normal" baseline adapts (~4 min memory)

# --- MQTT topics (same list as node-red/lib/topics.js) ---
def topics_for(room):
    base = f"vayumitra/{room}"
    return {
        "telemetry": f"{base}/telemetry",
        "gas": f"{base}/gas",
        "esp32": f"{base}/esp32",              # raw readings from the real board
        "features": f"{base}/features",
        "safety": f"{base}/safety",
        "actuators": f"{base}/actuators",
        "events": f"{base}/events",
        "ai_decision": f"{base}/ai/decision",
        "ai_audit": f"{base}/ai/audit",
        "cmd_fan": f"{base}/cmd/fan",
        "camera_request": f"{base}/camera/request",
        "camera_snapshot": f"{base}/camera/snapshot",
        "ask": f"{base}/ask",
        "scenario": f"{base}/scenario",
        "ledger": f"{base}/ledger",
        # Test Lab only (run_lab.py, board_lab.py). The production broker blocks these.
        "lab_cmd": f"{base}/lab/cmd",
        "cmd_sim": f"{base}/cmd/sim",          # simulated gas for the real board (board_lab.py)
        "lab_state": f"{base}/lab/state",
        "lab_info": f"{base}/lab/info",
    }


TOPICS = topics_for(ROOM_ID)
BUILDING_EVENTS_TOPIC = "vayumitra/building/events"
# State topics are RETAINED on the broker: a page opened at any moment immediately gets the
# current alarm state, scenario and fan state (instead of waiting for the next change).
RETAINED_TOPICS = {TOPICS["safety"], TOPICS["scenario"], TOPICS["actuators"],
                   TOPICS["lab_state"], TOPICS["lab_info"]}
