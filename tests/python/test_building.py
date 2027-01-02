"""Building mode: many rooms, one id each, playing their stories in sync."""
import os
import subprocess
import sys
from pathlib import Path

from edge import building, config
from edge.run import run_scenario
from edge.scenario import list_scenarios, load_scenario

ROOT = Path(__file__).resolve().parents[2]


def test_topics_follow_the_room_id():
    t = config.topics_for("kitchen")
    assert t["features"] == "vayumitra/kitchen/features"
    assert t["cmd_fan"] == "vayumitra/kitchen/cmd/fan"
    assert config.TOPICS == config.topics_for(config.ROOM_ID)


def test_room_id_and_name_come_from_the_environment():
    env = {**os.environ, "ROOM_ID": "kitchen", "ROOM_NAME": "Kitchen"}
    out = subprocess.run([sys.executable, "-c",
                          "from edge import config; print(config.ROOM_ID, config.ROOM_NAME, config.TOPICS['safety'])"],
                         cwd=ROOT, env=env, capture_output=True, text=True, check=True).stdout.split()
    assert out == ["kitchen", "Kitchen", "vayumitra/kitchen/safety"]


def test_a_bad_room_id_is_refused():
    env = {**os.environ, "ROOM_ID": "a/b#"}
    r = subprocess.run([sys.executable, "-c", "import edge.config"], cwd=ROOT, env=env, capture_output=True, text=True)
    assert r.returncode != 0 and "ROOM_ID" in r.stderr


def test_demo_building_uses_every_scenario_and_has_three_rooms():
    b = building.load_building("demo")
    assert list(b["rooms"]) == ["room1", "room2", "room3"]
    used = {name for act in b["acts"] for room, name in act["rooms"].items()}
    assert used == set(list_scenarios())


def test_every_room_gets_the_same_act_lengths_so_rooms_stay_in_sync():
    b = building.load_building("demo")
    plans = {room: building.plan_for(b, room) for room in b["rooms"]}
    lengths = {room: [step["duration_min"] for step in plan] for room, plan in plans.items()}
    assert len({tuple(v) for v in lengths.values()}) == 1
    for act, length in zip(b["acts"], lengths["room1"]):
        assert length == max(load_scenario(n).duration_min for n in act["rooms"].values())


def test_shared_and_hazard_acts_exist():
    b = building.load_building("demo")
    acts = [act["rooms"] for act in b["acts"]]
    # a smog act: the same outside dust in at least two rooms is what makes it a shared cause
    assert any(list(a.values()).count("outdoor_pollution") >= 2 for a in acts), "a smog act"
    assert any("lpg_leak" in a.values() for a in acts)
    # a hazard holds every fan in the building: rooms whose story needs the fan must not share that act
    needs_fan = {"crowded_meeting", "clogged_fan"}
    for a in acts:
        if {"lpg_leak", "kitchen_smoke"} & set(a.values()):
            assert not needs_fan & set(a.values()), a


def test_each_room_has_its_own_noise_seed():
    seeds = {building.seed_for(r) for r in ["room1", "room2", "room3"]}
    assert len(seeds) == 3
    assert building.seed_for("room1") == building.seed_for("room1")


class Capture:
    online = True

    def __init__(self):
        import queue
        self.inbox = queue.Queue()
        self.sent = []

    def publish(self, topic, payload):
        self.sent.append((topic, payload))
        return True


def test_a_story_can_be_stretched_to_the_act_length_holding_its_last_phase():
    sc = load_scenario("kitchen_smoke")
    link = Capture()
    run_scenario(sc, link, speed=0, log=lambda *a, **k: None, duration_min=sc.duration_min + 5)
    tele = [p for t, p in link.sent if t == config.TOPICS["telemetry"]]
    assert len(tele) == int((sc.duration_min + 5) * 60 / config.TELEMETRY_PERIOD_S)
    scen = [p for t, p in link.sent if t == config.TOPICS["scenario"]]
    assert scen[0]["room_name"] == config.ROOM_NAME
