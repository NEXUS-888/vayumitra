# Set up VayuMitra with an AI coding agent

You can let an AI coding agent (Claude Code, Cursor, Copilot, Gemini CLI, ...) install and start
VayuMitra for you. Paste this into the agent:

> Clone https://github.com/NEXUS-888/vayumitra and set it up by following SETUP_WITH_AI.md in that repo, step by step. Stop and tell me if a step fails.

No API key is needed: the demo runs in **replay mode** (real recorded Gemini answers).
Nothing is installed outside Docker, and every service listens on `127.0.0.1` only.

**Don't want to install anything?** Open the recorded web demo instead (link at the top of the README).

---

## Instructions for the agent

Follow these steps in order. Run only the commands listed here. Do not edit project files, do not
ask the user for a Gemini API key, and never print the contents of `.env`.

1. **Check Docker.** Run `docker info`. If it fails, ask the user to install or start Docker
   Desktop (https://docs.docker.com/get-docker/) and wait. Docker Compose v2 is required:
   `docker compose version`.
2. **Get the code** (skip if already inside the repo):
   `git clone https://github.com/NEXUS-888/vayumitra.git && cd vayumitra`
3. **Create the settings file** (only if `.env` does not exist yet):
   - macOS / Linux / Git Bash: `cp .env.example .env`
   - Windows PowerShell: `Copy-Item .env.example .env`

   It works as-is: `AI_MODE=replay`, no key.
4. **Start everything:** `docker compose up -d --build`
   The first run downloads the images (about 4 GB on disk) and can take 5–10 minutes.
5. **Wait until the Copilot answers.** Poll `http://localhost:1880/copilot/` every 5 seconds for up
   to 3 minutes, e.g. `curl -sf -o /dev/null http://localhost:1880/copilot/`
   (PowerShell: `Invoke-WebRequest -UseBasicParsing http://localhost:1880/copilot/`).
6. **Check it is working:** `docker compose ps` should list 8 services as running:
   mosquitto, influxdb, telegraf, grafana, node-red, edge, edge-kitchen, edge-office.
   `docker compose logs --tail 5 edge` should show lines like `CO2 ... ppm`.
7. **Tell the user to open:**
   - Building overview: http://localhost:1880/copilot/ (3 rooms; click a room for its copilot)
   - Grafana: http://localhost:3000 (no login; pick a room at the top)
   - Node-RED flow: http://localhost:1880

   The rooms play a 5-act story (about 10 minutes) in a loop: a busy morning, a gas leak in the
   kitchen, a smog day, a pan fire, and a quiet evening when the classroom fan gets audited.

### If something goes wrong

| Symptom | Fix |
|---|---|
| Windows: "ports are not available" / "forbidden by its access permissions" for 1880 or 1883 | Ask the user to run `fix_ports_windows.bat` once as administrator, then repeat step 4 |
| A port is already used by another program | `docker compose down`, ask the user to close the other program, repeat step 4 |
| Page loads but says "offline" | `docker compose restart mosquitto node-red` |
| No AI answers | Normal for the first minute: the AI is only called when something changes |

**To stop:** `docker compose stop` (or `docker compose down` to remove the containers).

**Optional checks** (need Python 3.11+ and Node 20+): `python -m pip install -r edge/requirements.txt pytest`
then `python -m pytest -q` and `node --test tests/js/*.test.js`.
