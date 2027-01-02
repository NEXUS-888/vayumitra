"""Loads a scenario file (scenarios/<name>.yaml): a story of what happens in the room.

Each phase starts at `at_min` and changes some drivers; changes carry over to later phases.
"""
from dataclasses import fields
from pathlib import Path

import yaml

from edge.room_model import Drivers

SCENARIO_DIR = Path(__file__).resolve().parent.parent / "scenarios"
DRIVER_NAMES = {f.name for f in fields(Drivers)}


def list_scenarios():
    return sorted(p.stem for p in SCENARIO_DIR.glob("*.yaml"))


class Scenario:
    def __init__(self, data):
        self.name = data["name"]
        self.description = data.get("description", "")
        self.duration_min = float(data["duration_min"])
        self.initial = data.get("initial", {})
        self.photo = data.get("photo")
        self.note = data.get("note")          # {at_min, text}: what people type on the room's page
        self.expected = data.get("expected", {})
        self.test_assumptions = data.get("test_assumptions", {})   # used only by export_streams.py
        self.phases = sorted(data["phases"], key=lambda p: p["at_min"])
        for phase in self.phases:
            for key in _flatten(phase.get("set", {})):
                if key not in DRIVER_NAMES:
                    raise ValueError(f"{self.name}: unknown driver '{key}' in phase at {phase['at_min']} min")

    def phase_index(self, t_min):
        idx = 0
        for i, phase in enumerate(self.phases):
            if phase["at_min"] <= t_min:
                idx = i
        return idx

    def phase_label(self, t_min):
        return self.phases[self.phase_index(t_min)].get("label", "")

    def drivers_at(self, t_min):
        """Drivers at time t: start from defaults and apply every phase that has begun."""
        values = {}
        for phase in self.phases:
            if phase["at_min"] <= t_min:
                values.update(_flatten(phase.get("set", {})))
        return Drivers(**values)


def _flatten(settings):
    """`outdoor: {temp_c: 33}` in YAML becomes the driver `outdoor_temp_c`."""
    flat = {}
    for key, value in settings.items():
        if key == "outdoor":
            for sub, v in value.items():
                flat[f"outdoor_{sub}"] = v
        else:
            flat[key] = value
    return flat


def load_scenario(name):
    path = SCENARIO_DIR / f"{name}.yaml"
    if not path.exists():
        raise FileNotFoundError(f"No scenario '{name}'. Available: {', '.join(list_scenarios())}")
    with open(path, encoding="utf-8") as f:
        return Scenario(yaml.safe_load(f))
