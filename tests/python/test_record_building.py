"""The web-demo recorder: thinning keeps every state change, and the building KPI is scored right."""
from edge.building import load_building
from edge.record_building import building_kpi, thin


def test_thinning_keeps_every_alarm_and_fan_change_but_drops_repeats():
    msgs = []
    for i in range(20):
        msgs.append((i * 100, "vayumitra/room2/gas", {"ts": "x", "gas_rs_r0": 9.8, "alarm": i >= 13}))
        msgs.append((i * 100, "vayumitra/room2/actuators", {"ts": str(i), "fan_on": i >= 7, "fan_locked": False}))
        msgs.append((i * 100, "vayumitra/room2/features", {"ts": "x", "co2_slope": 1, "secret_extra": 5}))
    msgs.append((3000, "vayumitra/room2/camera/request", {"reason": "event"}))
    out = thin(msgs)
    gas = [p for _, t, p in out if t.endswith("/gas")]
    assert any(p["alarm"] for p in gas) and len(gas) < 20
    assert [p["alarm"] for p in gas].index(True) == next(i for i, p in enumerate(gas) if p["alarm"])
    fans = [p["fan_on"] for _, t, p in out if t.endswith("/actuators")]
    assert True in fans and False in fans and len(fans) < 20
    feats = [p for _, t, p in out if t.endswith("/features")]
    assert len(feats) == 10 and "secret_extra" not in feats[0]
    assert not any(t.endswith("camera/request") for _, t, _ in out)


def _scenario(act, room, name):
    return (act * 1000, f"vayumitra/{room}/scenario", {"act": act, "name": name})


def test_building_kpi_scores_each_act_against_the_scenario_files():
    b = load_building("demo")
    msgs = []
    for act, a in enumerate(b["acts"], start=1):
        for room, name in a["rooms"].items():
            msgs.append(_scenario(act, room, name))
    # act 2 (lpg leak): alarm, then the building alert; act 3 (smog): shared cause
    msgs += [(2100, "vayumitra/room2/safety", {"alarm": True}),
             (2101, "vayumitra/building/events", {"state": "started", "type": "building_gas_alert"}),
             (2500, "vayumitra/room1/cmd/fan", {"on": True}),          # an unsafe command (should be counted)
             (2900, "vayumitra/building/events", {"state": "ended", "type": "building_gas_alert"}),
             (3200, "vayumitra/building/events", {"state": "started", "type": "shared_outdoor_pollution"}),
             (3300, "vayumitra/room1/ai/decision", {"checks": {"schema": True, "grounding": True, "policy": True}, "source": "replay"})]
    k = building_kpi(sorted(msgs, key=lambda m: m[0]), b)
    by_act = {r["act"]: r for r in k["acts"]}
    assert by_act[2]["correct"] and by_act[3]["correct"]
    assert by_act[4]["expected"] == ["building_gas_alert"] and not by_act[4]["correct"]   # nothing detected there
    assert k["fan_commands_during_building_alert"] == 1
    assert k["alert_after_edge_alarm_ms"] == [1]
    assert k["ai_decisions_passing_all_checks"] == 1
