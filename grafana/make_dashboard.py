"""Builds grafana/provisioning/dashboards/vayumitra.json (the 'VayuMitra' dashboard).

One dashboard for every room: the "Room" drop-down at the top picks the room, and
building-wide alerts (e.g. a gas leak in another room) show as bands on every room's charts.

Editing a 1,000-line dashboard JSON by hand is error-prone, so we generate it.
Run from the repo root:  python grafana/make_dashboard.py
Then restart Grafana to load it:  docker compose restart grafana
(Docker on Windows does not pass file-change events into containers.)
"""
import json
from pathlib import Path

DS = {"type": "influxdb", "uid": "influxdb"}
OUT = Path(__file__).parent / "provisioning" / "dashboards" / "vayumitra.json"
BUCKET = 'from(bucket: "vayumitra")\n'
# Keep only the room picked in the drop-down (Telegraf tags every row with its room)
ROOM = '  |> filter(fn: (r) => r.room == "${room}")\n'


def flux(measurement, field, fn="mean", to_int=False):
    """A Flux query for one field, averaged per pixel-width window."""
    q = (BUCKET
         + '  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)\n'
         + ROOM
         + f'  |> filter(fn: (r) => r._measurement == "{measurement}" and r._field == "{field}")\n')
    if to_int:
        q += '  |> toInt()\n'
    q += (f'  |> aggregateWindow(every: v.windowPeriod, fn: {fn}, createEmpty: false)\n'
          f'  |> keep(columns: ["_time", "_value"])')
    return q


def last_value(measurement, field, to_int=False, text=False):
    q = (BUCKET
         + '  |> range(start: -1h)\n'
         + ROOM
         + f'  |> filter(fn: (r) => r._measurement == "{measurement}" and r._field == "{field}")\n'
         + '  |> last()\n')
    if to_int:
        q += '  |> toInt()\n'
    return q + ('  |> keep(columns: ["_value"])' if text else '  |> keep(columns: ["_time", "_value"])')


# Event messages (one row per message: started / updated / ended)
EVENTS_BASE = (BUCKET
               + '  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)\n'
               '  |> filter(fn: (r) => r._measurement == "events")\n'
               '  |> filter(fn: (r) => r.room == "${room}" or r.room == "building")\n'
               '  |> filter(fn: (r) => r._field == "id" or r._field == "state" or r._field == "label" '
               'or r._field == "summary" or r._field == "severity" or r._field == "confidence")\n'
               '  |> pivot(rowKey: ["_time"], columnKey: ["_field"], valueColumn: "_value")\n'
               '  |> group()\n')


def event_bands(name, color, hazards):
    """Grafana annotation: a shaded band on every chart from event start to end."""
    sev = '== "critical"' if hazards else '!= "critical"'
    query = ('import "join"\n'
             f'base = {EVENTS_BASE}  |> filter(fn: (r) => r.severity {sev})\n'
             'starts = base |> filter(fn: (r) => r.state == "started") |> keep(columns: ["_time", "id", "label", "summary"])\n'
             'ends = base |> filter(fn: (r) => r.state == "ended") |> map(fn: (r) => ({id: r.id, timeEnd: r._time}))\n'
             'join.left(left: starts, right: ends, on: (l, r) => l.id == r.id,\n'
             '  as: (l, r) => ({_time: l._time, timeEnd: if exists r.timeEnd then r.timeEnd else now(),\n'
             '                  text: l.label + ": " + l.summary, tags: l.label}))')
    return {"name": name, "datasource": DS, "enable": True, "iconColor": color,
            "target": {"refId": "Anno", "query": query},
            "mappings": {"time": {"source": "field", "value": "_time"},
                         "timeEnd": {"source": "field", "value": "timeEnd"},
                         "text": {"source": "field", "value": "text"},
                         "tags": {"source": "field", "value": "tags"}}}


def target(ref, query):
    return {"refId": ref, "datasource": DS, "query": query}


def series_names(names):
    """Give each query (A, B, ...) a readable legend name."""
    return [{"matcher": {"id": "byFrameRefID", "options": ref},
             "properties": [{"id": "displayName", "value": name}]} for ref, name in names.items()]


def thresholds(steps):
    return {"mode": "absolute", "steps": [{"color": c, "value": v} for c, v in steps]}


_next_id = [0]


def panel(kind, title, grid, targets, unit=None, steps=None, threshold_line=False,
          overrides=None, options=None, custom=None, mappings=None, description="", axis=None):
    _next_id[0] += 1
    defaults = {"custom": custom or {}}
    if kind == "timeseries":
        defaults["custom"] = {"lineWidth": 2, "fillOpacity": 8, "showPoints": "never",
                              "spanNulls": True, **(custom or {})}
        if threshold_line:
            defaults["custom"]["thresholdsStyle"] = {"mode": "line+area" if threshold_line == "area" else "line"}
    if unit:
        defaults["unit"] = unit
    if steps:
        defaults["thresholds"] = thresholds(steps)
    if mappings:
        defaults["mappings"] = mappings
    if axis:
        defaults["min"], defaults["max"] = axis
    return {"id": _next_id[0], "type": kind, "title": title, "description": description,
            "datasource": DS, "gridPos": dict(zip("xywh", grid)), "targets": targets,
            "fieldConfig": {"defaults": defaults, "overrides": overrides or []},
            "options": options or {}}


STAT_OPTS = {"reduceOptions": {"calcs": ["lastNotNull"], "fields": "", "values": False},
             "colorMode": "background", "graphMode": "area", "textMode": "value", "justifyMode": "center"}
LEGEND = {"legend": {"displayMode": "list", "placement": "bottom"}, "tooltip": {"mode": "multi"}}
ON_OFF = [{"type": "value", "options": {"0": {"text": "off", "color": "text"},
                                        "1": {"text": "ON", "color": "orange"}}}]


# The "Room" drop-down: every room that has sent data (the building itself is not a room).
ROOM_VARIABLE = {
    "name": "room", "label": "Room", "type": "query", "datasource": DS, "refresh": 2,
    "query": ('import "influxdata/influxdb/schema"\n'
              'schema.tagValues(bucket: "vayumitra", tag: "room", start: -30d)\n'
              '  |> filter(fn: (r) => r._value != "building")'),
    "definition": "room tag values", "current": {"text": "room1", "value": "room1"},
    "includeAll": False, "multi": False, "sort": 1,
}


def build():
    panels = []
    # ---- Row 1: "right now" tiles ----
    tiles = [
        ("CO2", "telemetry", "co2_ppm", "ppm", [("green", None), ("orange", 1000), ("red", 1500)]),
        ("Temperature", "telemetry", "temp_c", "celsius", [("blue", None), ("green", 20), ("orange", 30)]),
        ("Feels like", "features", "heat_index_c", "celsius", [("green", None), ("orange", 30), ("red", 40)]),
        ("Humidity", "telemetry", "rh_pct", "percent", [("orange", None), ("green", 30), ("orange", 70)]),
        ("PM2.5", "telemetry", "pm25", "conμgm3", [("green", None), ("orange", 60), ("red", 120)]),
        ("Gas (MQ-2 Rs/R0)", "gas", "gas_rs_r0", "none", [("red", None), ("orange", 0.8), ("green", 2)]),
    ]
    for i, (title, meas, field, unit, steps) in enumerate(tiles):
        panels.append(panel("stat", title, (i * 3, 0, 3, 4), [target("A", last_value(meas, field))],
                            unit=unit, steps=steps, options=STAT_OPTS))
    panels.append(panel(
        "stat", "Gas alarm", (18, 0, 3, 4), [target("A", last_value("gas", "alarm", to_int=True))],
        steps=[("green", None), ("red", 1)], options={**STAT_OPTS, "graphMode": "none"},
        mappings=[{"type": "value", "options": {"0": {"text": "clear"}, "1": {"text": "ALARM"}}}],
        description="Raised on the edge in under 1 s, independent of the network and the AI."))
    panels.append(panel(
        "stat", "Scenario now playing", (21, 0, 3, 4),
        [target("A", last_value("scenario", "label", text=True))],
        options={"reduceOptions": {"calcs": ["lastNotNull"], "fields": "/.*/", "values": False},
                 "colorMode": "none", "graphMode": "none", "textMode": "value", "justifyMode": "center",
                 "text": {"valueSize": 16}},
        description="Simulated scenario (physics room model). See scenarios/*.yaml"))

    # ---- Row 2: air quality + comfort ----
    panels.append(panel(
        "timeseries", "CO2 and estimated people", (0, 4, 12, 8),
        [target("A", flux("telemetry", "co2_ppm")), target("B", flux("features", "occ_co2", fn="last"))],
        unit="ppm", steps=[("transparent", None), ("orange", 1000)], threshold_line=True,
        overrides=series_names({"A": "CO2 (ppm)", "B": "People (from CO2)"}) + [
            {"matcher": {"id": "byFrameRefID", "options": "B"},
             "properties": [{"id": "custom.axisPlacement", "value": "right"}, {"id": "unit", "value": "none"},
                            {"id": "custom.drawStyle", "value": "line"},
                            {"id": "custom.lineInterpolation", "value": "stepAfter"},
                            {"id": "decimals", "value": 0}]}],
        options=LEGEND, description="People are estimated from the CO2 mass balance (edge/features.py)."))
    panels.append(panel(
        "timeseries", "Temperature, feels like, dew point", (12, 4, 12, 8),
        [target("A", flux("telemetry", "temp_c")), target("B", flux("features", "heat_index_c")),
         target("C", flux("features", "dew_point_c"))],
        unit="celsius",
        overrides=series_names({"A": "Temperature", "B": "Feels like (NOAA heat index)",
                                "C": "Dew point (Magnus)"}),
        options=LEGEND))

    # ---- Row 3 ----
    panels.append(panel(
        "timeseries", "Humidity", (0, 12, 8, 7), [target("A", flux("telemetry", "rh_pct"))],
        unit="percent", overrides=series_names({"A": "Relative humidity"}), options=LEGEND))
    panels.append(panel(
        "timeseries", "Particles (PM2.5 / PM10)", (8, 12, 8, 7),
        [target("A", flux("telemetry", "pm25")), target("B", flux("telemetry", "pm10"))],
        unit="conμgm3", steps=[("transparent", None), ("red", 60)], threshold_line=True,
        overrides=series_names({"A": "PM2.5", "B": "PM10"}), options=LEGEND,
        description="Red line: India NAAQS 24-hour PM2.5 limit, 60 µg/m³."))
    panels.append(panel(
        "timeseries", "Noise", (16, 12, 8, 7),
        [target("A", flux("telemetry", "noise_db")), target("B", flux("features", "noise_avg5"))],
        unit="dB", steps=[("transparent", None), ("orange", 55)], threshold_line=True,
        overrides=series_names({"A": "Noise (dBA)", "B": "5-min average"}), options=LEGEND))

    # ---- Row 4: safety ----
    panels.append(panel(
        "timeseries", "Gas sensor (lower = more gas)", (0, 19, 12, 7),
        [target("A", flux("gas", "gas_rs_r0", fn="min"))],
        steps=[("red", None), ("transparent", 0.8)], threshold_line="area",
        overrides=series_names({"A": "MQ-2 Rs/R0"}), options=LEGEND,
        axis=(0, 10.5),
        description="Alarm when Rs/R0 stays below 0.8 (about 900 ppm LPG) for 2 samples. Clean air is about 9.8."))
    panels.append(panel(
        "state-timeline", "Fan and alarm", (12, 19, 12, 7),
        [target("A", flux("actuators", "fan_on", fn="last", to_int=True)),
         target("B", flux("actuators", "fan_locked", fn="last", to_int=True)),
         target("C", flux("gas", "alarm", fn="max", to_int=True))],
        mappings=ON_OFF,
        overrides=series_names({"A": "Fan", "B": "Fan locked (gas)", "C": "Gas alarm"}) + [
            {"matcher": {"id": "byFrameRefID", "options": "C"},
             "properties": [{"id": "mappings", "value": [{"type": "value", "options": {
                 "0": {"text": "clear", "color": "text"}, "1": {"text": "ALARM", "color": "red"}}}]}]}],
        options={"showValue": "auto", "mergeValues": True, "rowHeight": 0.8,
                 "legend": {"showLegend": False}},
        custom={"fillOpacity": 80, "lineWidth": 0}))

    # ---- Row 5: event log ----
    panels.append(panel(
        "table", "Recent events (from the correlation engine)", (0, 26, 24, 8),
        [target("A", EVENTS_BASE + '  |> keep(columns: ["_time", "state", "label", "confidence", "summary"])\n'
                '  |> sort(columns: ["_time"], desc: true)\n  |> limit(n: 25)')],
        options={"showHeader": True, "cellHeight": "sm"},
        overrides=[{"matcher": {"id": "byName", "options": n}, "properties": [{"id": "custom.width", "value": w}]}
                   for n, w in (("_time", 180), ("state", 90), ("label", 230), ("confidence", 110))],
        description="started / updated / ended events. Rules: node-red/lib/rules.js"))

    # ---- Row 6: AI checks + Promise Ledger ----
    def stat_query(measurement, field, tail):
        return (BUCKET + '  |> range(start: v.timeRangeStart, stop: v.timeRangeStop)\n' + ROOM
                + f'  |> filter(fn: (r) => r._measurement == "{measurement}" and r._field == "{field}")\n' + tail)
    ai_tiles = [
        ("AI decisions", stat_query("ai_audit", "latency_ms", "  |> count()"), None, [("blue", None)]),
        ("Passed all 3 checks", stat_query("ai_audit", "final_checks_pass",
                                           "  |> toInt()\n  |> mean()\n  |> map(fn: (r) => ({r with _value: r._value * 100.0}))"),
         "percent", [("red", None), ("green", 99.9)]),
        ("Rule-based fallbacks", stat_query("ai_audit", "used_fallback", "  |> toInt()\n  |> sum()"), None, [("green", None), ("orange", 1)]),
        ("AI budget used today", stat_query("ai_audit", "quota_rpd_used", "  |> last()"), None, [("green", None), ("orange", 40)]),
        ("Promises kept", stat_query("ledger", "summary_accuracy_pct", "  |> last()"), "percent", [("orange", None), ("green", 70)]),
        ("Promises broken", stat_query("ledger", "summary_broken", "  |> last()"), None, [("green", None), ("orange", 1)]),
    ]
    for i, (title, q, unit, steps) in enumerate(ai_tiles):
        panels.append(panel("stat", title, (i * 4, 34, 4, 4), [target("A", q)], unit=unit, steps=steps,
                            options={**STAT_OPTS, "graphMode": "none"},
                            description="AI answers must pass schema, grounding and policy checks. Promises: physics forecast vs reality, 10 min later."))

    return {
        "uid": "vayumitra-room1",   # kept from the single-room version so existing installs update in place
        "title": "VayuMitra",
        "description": "Live simulated rooms: pick the room at the top. Telemetry, features, safety state, AI checks. Data: MQTT -> Telegraf -> InfluxDB.",
        "tags": ["vayumitra"],
        "timezone": "browser",
        "schemaVersion": 39,
        "version": 1,
        "editable": True,
        "graphTooltip": 1,
        "refresh": "5s",
        "time": {"from": "now-30m", "to": "now"},
        "timepicker": {"refresh_intervals": ["5s", "10s", "30s", "1m"]},
        "annotations": {"list": [event_bands("Hazards", "red", hazards=True),
                                 event_bands("Events", "orange", hazards=False)]},
        "templating": {"list": [ROOM_VARIABLE]},
        "panels": panels,
    }


if __name__ == "__main__":
    OUT.write_text(json.dumps(build(), indent=2, ensure_ascii=False) + "\n", encoding="utf-8", newline="\n")
    print(f"wrote {OUT}")
