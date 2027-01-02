# Set up and run VayuMitra

**No install:** open the [web demo](https://nexus-888.github.io/vayumitra/). It plays a recording of the real
stack (one loop of the 3-room building) through the real Copilot pages; jump between acts at the bottom.

**With an AI coding agent:** paste *"Clone https://github.com/NEXUS-888/vayumitra and set it up by following
SETUP_WITH_AI.md"* into Claude Code, Cursor, Copilot or Gemini CLI. The steps are in [SETUP_WITH_AI.md](../SETUP_WITH_AI.md).

The full stack requires Docker Desktop.

**One click:** on Windows, double-click `start.bat` (stop with `stop.bat`). On macOS or Linux, run `./start.sh`.
It starts Docker if needed, creates `.env` on the first run, starts the whole stack, and opens the Copilot website
(Grafana is at http://localhost:3000). With the real ESP32 board, double-click `start_esp32.bat` instead: it also checks
that the board is sending. If Windows says a port is "forbidden by its access permissions", run `fix_ports_windows.bat` once.

**Install it as an app:** the Copilot website is an installable web app (PWA). Click **Install app** in its
header (or the install icon in Chrome/Edge's address bar) to get a desktop or home-screen icon that
opens full-screen. Browsers allow installing over plain `http://` only on `localhost`; installing on a
phone over Wi-Fi would need HTTPS (roadmap). A phone-sized browser window shows the mobile layout.

**Or by hand:**

```bash
git clone https://github.com/NEXUS-888/vayumitra.git && cd vayumitra
cp .env.example .env          # works as-is in replay mode; add a Gemini key for live mode
docker compose up -d
```

Then open:
- **Building overview:** http://localhost:1880/copilot/ (click a room for its copilot)
- **Grafana:** http://localhost:3000 (no login; pick the room at the top)
- **Node-RED flow:** http://localhost:1880

Three edge containers (Classroom, Kitchen, Office) play [`buildings/demo.yaml`](../buildings/demo.yaml) in sync at
20× speed, about 12 minutes per loop: a busy morning, a gas leak in the kitchen, a smog day, a pan fire,
a quiet evening when the classroom fan gets audited, and an exam. All 13 scenarios appear. **Replay mode** (default)
answers with the real Gemini responses recorded in `recorded/`, so no API key is needed.

**Test Lab (inject anything, no hardware):**

```bash
docker compose -f docker-compose.yml -f docker-compose.lab.yml up -d --build
```

Open http://localhost:1880/copilot/lab.html. Play any of 23 situations with one click (the 13 scenarios, 5 extra
ones such as a sensor glitch, 5 for the whole building), or set values yourself: people, window, fire, gas leak,
outside weather, broken sensors, or a forced reading. The page lists what *should* happen and ticks it when it does.
Only the input is yours; the rules, the AI checks and the gas alarm are the normal ones, and no order can switch the
alarm off. Values set by hand are labelled on screen and are not used for any KPI.

With the ESP32 connected, its room can be chosen too: simulated readings go in, and the **real fan, buzzer, LED and fan
lock react**. A reading you don't force stays real, and every simulated one is marked. Simulated gas is sent to the board,
whose own rule raises the alarm. It can only add gas, so it can never hide a real leak ([docs/SAFETY.md](SAFETY.md)).
The production broker blocks all lab topics.

**One scenario, natively (developer mode):**

```bash
docker compose stop edge edge-kitchen edge-office
python -m venv .venv && .venv/Scripts/pip install -r edge/requirements.txt   # Linux/macOS: .venv/bin/pip
python -m edge.run --scenario lpg_leak --speed 20
```

**Live mode:** put your key in `.env` (`GEMINI_API_KEY=...`), run `docker compose up -d node-red`, then use the **AI switch**
at the top of any page. It shows the calls left today and goes back to recorded answers after an hour. `AI_MODE=live` in
`.env` makes live the default. The quota guard keeps usage under 50% of the free-tier limits.

**Tests:** `python -m pytest -q` and `node --test tests/js/` (no Docker, no key).
**KPIs:** `docker compose stop edge edge-kitchen edge-office && python -m edge.kpi` → [results/KPI_REPORT.md](../results/KPI_REPORT.md).
Building KPI + web-demo recording: `python -m edge.record_building` (rooms running). Load test: `python tools/load_test.py`.
