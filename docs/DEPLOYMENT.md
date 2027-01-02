# From demo to a real building

The demo runs everything on one laptop with simulated sensors. This page says what changes for a
real building, and what is already built for it. Load numbers: [SCALING.md](SCALING.md).

## What runs where

| Part | Demo | Real building |
|---|---|---|
| Edge device (sensors, gas rule, features) | 3 Docker containers playing a physics model | One Raspberry Pi (or ESP32 + Pi gateway) per room, same Python code with `RealSensors` ([HARDWARE.md](HARDWARE.md)) |
| Room identity | `ROOM_ID` / `ROOM_NAME` in `docker-compose.yml` | The same two settings on each device |
| Broker, Node-RED, InfluxDB, Grafana | Docker on the laptop | The same `docker-compose.yml` on one small server or mini PC in the building |
| Copilot pages | `http://localhost:1880/copilot/` | The same pages on the building network, behind HTTPS |
| AI | Replayed real Gemini answers | Live Gemini (paid key), with the same quota guard and checks |

**Adding a room** = flash one more device with a new `ROOM_ID`. Node-RED creates that room's state
the first time it speaks (`node-red/lib/rooms.js`), the building page shows a new card, Grafana's
room list picks it up, and the building rules include it. No code or flow changes.

## What keeps working when things fail

| Failure | What still works |
|---|---|
| Internet down | Everything except new AI answers: gas alarm, fan lock, events, building alerts, rule-based advice (`fallback.js`), charts. The pages load `mqtt.js` from the server itself, not a CDN. |
| Server or broker down | Each room's gas alarm, buzzer and fan lock (they run on the device; [SAFETY.md](SAFETY.md)). The offline CO₂ fallback switches the fan on above 2,000 ppm. |
| Gemini quota used up / errors | Deterministic fallback answers, still checked; hazards never wait for the AI |
| One room's device dies | Its card on the building page turns **Offline** after a minute. After 2 minutes of silence the building layer drops that room's comfort events, but a **gas or smoke alert stays up** (marked "device stopped reporting: last known state"): a dead device is no proof the leak stopped. Other rooms are unaffected. |

## Security for a real building

The demo broker allows anonymous access but listens on `127.0.0.1` only. For a building, use
[`mosquitto/production/`](../mosquitto/production/):

- **Logins:** no anonymous access. Each device logs in with its room id as the username; Node-RED,
  Telegraf and the Copilot pages each have their own login.
- **Access rules** ([`acl`](../mosquitto/production/acl)): a device may write only its own room's
  readings and read only its own room's commands. People (the pages) can read and ask questions,
  but cannot send fan commands or fake readings. Only Node-RED sends commands.
- **TLS** on port 8883 (devices) and 8884 (browser WebSockets).

The rules are checked, not just written: `python tools/check_mqtt_acl.py` starts a throw-away
broker with them and tries 13 allowed and forbidden actions. Last run: **13/13 behaved as documented**
(for example, the kitchen device could not publish the classroom's readings or a gas alarm for it,
and a viewer could not switch a fan).

Edge devices read `MQTT_USERNAME`, `MQTT_PASSWORD`, `MQTT_TLS=1` and `MQTT_CA_FILE` from their
environment (`edge/mqtt_link.py`). Also for production:

- Node-RED editor: set `adminAuth` in `node-red/settings.js` (the demo editor has no login).
- Grafana: turn off anonymous viewing (`GF_AUTH_ANONYMOUS_ENABLED=false`).
- Change `INFLUX_TOKEN` and `INFLUX_ADMIN_PASSWORD` in `.env`.
- Put the Copilot pages behind HTTPS (any reverse proxy). This also lets phones install the app.

## Privacy

Same as the demo: no video stream and no audio recording. A photo is taken only when an event
needs one, faces are blurred on the device, and only the blurred copy leaves it. Readings stay in
the building's own InfluxDB (30-day retention, `DOCKER_INFLUXDB_INIT_RETENTION`).

**What goes to Google when the AI is live:** the readings, the question, the note typed on the room page and, when needed, the
blurred photo. A note can be personal ("two children here have asthma"). Google's terms for the **free** tier (2025 versions) let it
use this content to improve its products, and let people review it, so for real rooms use a **paid** key and check the
[current terms](https://ai.google.dev/gemini-api/terms) first. In replay mode nothing is sent.

## AI cost and limits

The AI is called only when something changes, not for every reading. In the KPI run one room
plays all 13 scenarios back to back (one problem after another, a worst case), which scales to
about 90 calls per room per day, with a median prompt of about 1,250 tokens
([KPI report](../results/KPI_REPORT.md)). A normal day has far fewer events. Google's free tier is enough for this demo, but not
for a building of many rooms: use a paid key. The quota guard (`node-red/lib/quota.js`) counts per
Google project, so every room shares one budget and the guard keeps the total under the limits
you set in `.env`.
