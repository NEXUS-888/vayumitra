# Demo video storyboard (3:00, for Remotion)

Assets are in `video/assets/` (1920×1080). Recordings are made with `video/capture.py` against the
real stack in replay mode; every AI answer on screen is a recorded real Gemini response.
Numbers in narration: read them off the KPI report / screenshots, never invent them.

| # | Time | Scene | Narration | On-screen caption | Asset |
|---|---|---|---|---|---|
| 1 | 0:00–0:10 | Hook: dark screen, one line of text | "A room can pass every single sensor limit and still be unsafe or stuffy. And most AI assistants never check if their advice worked." | *Every limit OK ≠ safe air* | title card (text only) |
| 2 | 0:10–0:30 | Architecture | "VayuMitra: an edge device that handles gas safety on its own, a private MQTT stack, and Gemini, with three checks on every answer." | *Edge · MING stack · Gemini · 3 checks* | `architecture.png` (README Mermaid, exported) |
| 3 | 0:30–1:05 | Crowded meeting | "Six people, window shut. CO₂ climbs; VayuMitra notices, takes a blurred photo, and explains, with every number traceable. It switches the fan on and makes a promise: CO₂ near the forecast in 10 minutes. The promise is kept. Four more people arrive; CO₂ keeps rising, so VayuMitra sees its own fan is not enough and escalates: open the window." | *Every number has a source* → *Promise made* → *Fan not enough → open the window* | `crowded_meeting.webm`, `crowded_meeting_*s.png` |
| 4 | 1:05–1:35 | LPG leak | "Gas with no flame. The alarm fires on the device in about 200 milliseconds, even with the network down, and locks the fan, because switching it could spark. The AI only explains afterwards." | *Alarm on the edge · fan locked · AI can't override* | `lpg_leak.webm`, `lpg_leak_*s.png`, KPI latency table |
| 5 | 1:35–1:55 | Same sensor, three answers | "The same gas sensor sees cooking, smoke and LPG. Particles, heat and humidity tell them apart: ventilate, leave the room, or close the regulator." | *Cooking ≠ smoke ≠ LPG* | `cooking_*s.png`, `kitchen_smoke_*s.png`, `lpg_leak_*s.png` side by side |
| 6 | 1:55–2:15 | Air Audit: the hidden fault | "We hid a fault from VayuMitra: the fan secretly moves only a third of its air. Its promise breaks. When the room empties, the CO₂ people left behind fades at exactly the rate fresh air comes in. VayuMitra uses it as a free airflow meter, finds the weak fan, says service it, and corrects its own forecasts." | *Fan hidden at 35% → measured 33% from CO₂ alone* (KPI report) | `clogged_fan.webm`, `copilot_audit.png` |
| 7 | 2:15–2:35 | The building | "Every room has its own device. When the kitchen leaks gas, every other room is told where, and no fan is switched anywhere in the building. When dust rises in three rooms at once, it is the city's air: close the windows everywhere. One laptop carried the message rate of five thousand rooms." | *Gas in one room holds every fan* → *Same problem, many rooms = outside cause* → *5,000 rooms on one stack* (results/building_kpi.json, LOAD_TEST.md) | `building.png`, `building_gas_alert.png`, `room_building_alert.png`, `building_smog.png`; or screen-record the web demo (acts 2 and 3) |
| 8 | 2:35–2:45 | Red team | "We attacked our own AI with every bad answer in our red-team suite: invented numbers, fan on during a leak, silence the alarm. All blocked." | *24 / 24 blocked* (KPI report) | terminal: `node --test tests/js/adversarial.test.js` (record yourself) |
| 9 | 2:45–2:53 | KPIs + Grafana + try it | "Every number here comes from one command, run on the full stack. Try it in your browser, no install." | *From `python -m edge.kpi`* · *nexus-888.github.io/vayumitra* | `grafana.png`, `results/KPI_REPORT.md` |
| 10 | 2:53–3:00 | Close | "VayuMitra keeps its promises, and tells you when it can't." | tagline + GitHub link + web demo link | title card |

**Honesty line (show small, scenes 3–5):** *Sensor data simulated by a physics model · AI answers are real Gemini responses.*

> **Superseded (2026-12-18):** the video is now defined shot by shot in `video/remotion/src/scenes.js`
> (narration, clip moments and zoom regions), and `video/NARRATION.md` is generated from it.
