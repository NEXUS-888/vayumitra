# Narration script (about 3 minutes)

Record **one audio file per scene** and put them in `video/voice/`, named exactly
`scene01.m4a`, `scene02.m4a`, … `scene10.m4a` (`.mp3` or `.wav` also work).
The video stretches each scene to fit your recording, so you don't need to hit the times exactly.

**How to record (phone is fine):**
- Quiet room, phone about a hand-width from your mouth, no fan or AC running.
- Read slowly and calmly; pause at full stops. Leave about 1 second of silence at the start and end.
- If you stumble, re-record that scene. Don't try to edit audio.
- Numbers: say them the way they're written below (they come from the KPI report).

---

### Scene 1 · Hook (about 10 s)
> A room can pass every sensor limit and still be stuffy, or unsafe. And most AI assistants never check whether their advice actually worked.

### Scene 2 · What VayuMitra is (about 22 s)
> This is VayuMitra, an indoor air and safety copilot. A small device in each room handles gas safety on its own. A private MQTT stack stores and connects the data. Gemini explains and decides, but every answer passes three checks before anything happens. In this round, the sensor readings come from a physics simulator. The AI answers are real.

### Scene 3 · Crowded meeting (about 35 s)
> Six people in a meeting, window shut. CO₂ climbs. VayuMitra notices, takes one photo with every face blurred, and explains. Every number it says is underlined, and you can see exactly which reading it came from. It switches the fan on and makes a promise: CO₂ near the forecast in ten minutes. That promise is kept. Then four more people squeeze in. CO₂ keeps rising, so VayuMitra sees that its own fan is not enough, and escalates: open the window.

### Scene 4 · Gas leak (about 28 s)
> Now a gas leak, with no flame. The alarm fires on the device itself in about two hundred milliseconds, even with the network down. It also locks the fan, because switching it on or off could cause a spark. The AI can't override any of this. It only explains afterwards: leave the room, don't touch switches, call nineteen-oh-six.

### Scene 5 · One sensor, three answers (about 20 s)
> One gas sensor sees three very different things: cooking, smoke, and an LPG leak. Particles, heat and humidity tell them apart, so the advice is different too: ventilate, leave the room, or close the regulator.

### Scene 6 · Air Audit (about 22 s)
> Now we hid a fault: the fan secretly moves only about a third of its air. This time the promise breaks. When the room empties, the CO₂ people left behind fades at exactly the rate fresh air comes in. VayuMitra uses that as a free airflow meter, finds the weak fan, and says: service it.

### Scene 7 · The whole building (about 20 s)
> Every room has its own device. When the kitchen leaks gas, every other room is warned, and no fan is switched anywhere in the building. When dust rises in three rooms at once, that's the city's air: close the windows everywhere.

### Scene 8 · Red team (about 10 s)
> We attacked our own AI with twenty-four bad answers: made-up numbers, fan on during a leak, silence the alarm. All twenty-four were blocked.

### Scene 9 · Real hardware next (about 12 s)
> For the finale, this runs on real hardware: an ESP32 in the room, with the gas alarm on the board itself, and a Raspberry Pi 4 as the hub.

### Scene 10 · Close (about 8 s)
> Try it in your browser, no install needed. VayuMitra keeps its promises, and tells you when it can't.
