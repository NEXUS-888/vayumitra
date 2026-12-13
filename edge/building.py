"""Building mode: several rooms (one edge device each) play their stories in sync.

buildings/<name>.yaml lists the rooms and the acts. Every edge device loads the same file and
plays only its own room's part (ROOM_ID). Each act lasts as long as its longest story, so all
rooms start every act together and Node-RED can correlate across rooms.
"""
import zlib
from pathlib import Path

import yaml

from edge.scenario import load_scenario

BUILDING_DIR = Path(__file__).resolve().parent.parent / "buildings"


def load_building(name):
    path = BUILDING_DIR / f"{name}.yaml"
    if not path.exists():
        raise FileNotFoundError(f"No building '{name}' in {BUILDING_DIR}")
    with open(path, encoding="utf-8") as f:
        data = yaml.safe_load(f)
    for act in data["acts"]:
        missing = set(data["rooms"]) - set(act["rooms"])
        if missing:
            raise ValueError(f"act '{act.get('label')}' has no story for {sorted(missing)}")
    return data


def plan_for(building, room):
    """This room's part: [{scenario, duration_min (the act's length), act, label}, ...]."""
    if room not in building["rooms"]:
        raise ValueError(f"room '{room}' is not in building '{building['name']}' ({', '.join(building['rooms'])})")
    plan = []
    for i, act in enumerate(building["acts"]):
        length = max(load_scenario(n).duration_min for n in act["rooms"].values())
        plan.append({"scenario": act["rooms"][room], "duration_min": length, "act": i + 1, "label": act.get("label", "")})
    return plan


def seed_for(room):
    """Different sensor noise per room (same physics, different devices), but repeatable."""
    return zlib.crc32(room.encode()) % 10_000
