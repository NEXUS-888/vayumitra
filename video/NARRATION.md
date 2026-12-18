# Narration script (about 3.7 minutes)

Generated from `video/remotion/src/scenes.js` by `node export_script.mjs`. Edit the scenes there, not here.

Record **one audio file per scene** and put them in `video/voice/`, named exactly
`scene01.m4a` … `scene11.m4a` (`.mp3` or `.wav` also work).
The video stretches each scene to fit your recording, and the pictures follow your sentences.

**How to record (phone is fine):**
- Quiet room, phone about a hand-width from your mouth, no fan or AC running.
- Speak as if explaining to a friend: calm, not rushed. Pause at full stops.
- Leave about 1 second of silence at the start and end of each file.
- If you stumble, re-record that scene. Don't edit the audio.
- "CO₂" is said "C-O-two", "1906" "nineteen-oh-six", "MQTT" "M-Q-T-T".

---

### Scene 1 · Cold open: a gas leak (about 16 s) · save as `scene01.m4a`
> This is a gas leak. In about a fifth of a second the alarm goes off and the fan is locked, so nothing can spark. This runs on the device itself, so it works even with the network down, and no AI is involved.

### Scene 2 · The problem (about 20 s) · save as `scene02.m4a`
> Most indoor air monitors check one number at a time and turn a light red. They can't tell cooking smoke from a gas leak, and they don't tell you what to do. AI chatbots can explain, but they sometimes invent numbers, and nobody checks if their advice worked.

### Scene 3 · How VayuMitra works (about 30 s) · save as `scene03.m4a`
> VayuMitra works in four steps. Sensors read the room every few seconds. Rules turn those readings into events, like stale air or a gas leak. Only then do we ask Google's Gemini what is going on and what to do. Before anything happens, its answer must pass three checks: correct format, every number real, and a safe action. In this round the sensors are simulated, but every AI answer you will see is real.

### Scene 4 · Under the hood (about 23 s) · save as `scene04.m4a`
> Under the hood, it’s a standard IoT stack. Each room’s device sends its readings over MQTT to our own Mosquitto broker. Node-RED runs the rules, calls Gemini and applies the three checks. This is the real flow. Telegraf stores every reading in InfluxDB, and Grafana charts it. One Docker command starts it all.

### Scene 5 · A crowded meeting (about 32 s) · save as `scene05.m4a`
> Here's a meeting room: six people, window shut, and CO₂ rising. VayuMitra turns the fan on and explains why. Every underlined number comes from a real reading; if the AI invents one, the answer is rejected. It also makes a promise: in ten minutes, CO₂ should be near 1,060. Ten minutes later it checks: 1,071. Promise kept. But more people have walked in and CO₂ keeps climbing, so it says the fan alone isn't enough: open the window.

### Scene 6 · One sensor, three answers (about 16 s) · save as `scene06.m4a`
> The same gas sensor also reacts to cooking and to smoke. By also looking at dust, heat and humidity, VayuMitra tells them apart. Cooking: ventilate the room. Smoke: get out. Gas: close the regulator and leave.

### Scene 7 · Testing the checks (about 14 s) · save as `scene07.m4a`
> To test those three checks, we wrote 24 deliberately bad AI answers: invented numbers, the fan on during a gas leak, even an attempt to silence the alarm. All 24 were blocked.

### Scene 8 · A hidden fault: the Air Audit (about 26 s) · save as `scene08.m4a`
> A harder test: we secretly weakened the fan to a third of its power. So the fan's promise breaks: CO₂ ends up 222 ppm above the forecast, and VayuMitra says so. When the room empties, it times how fast the stale air clears. That shows how much air the fan really moves: 33 percent, close to the hidden 35. So the advice becomes: service the fan.

### Scene 9 · The whole building (about 18 s) · save as `scene09.m4a`
> Every room gets its own device. When the kitchen leaks gas, every room is warned, and no fan is switched anywhere in the building. When dust rises in three rooms at once, the cause is outside, so it says: close the windows everywhere.

### Scene 10 · Real hardware next (about 21 s) · save as `scene10.m4a`
**Record ONE of these two versions, after filming the hardware.**

**Version A, if the ESP32 gas test worked on camera:**
> And this is our ESP32 sensor node, already built. We switch the Wi-Fi off and release a little gas from an unlit lighter near the sensor. The buzzer and the red light go off on the board itself, and the fan is locked. For the finale, a Raspberry Pi 4 will run everything else.

**Version B, if there is no hardware footage:**
> For the finale we're moving to real hardware: an ESP32 in the room with the gas alarm on the board, and a Raspberry Pi 4 running everything else.

### Scene 11 · Close (about 13 s) · save as `scene11.m4a`
> The code, the test results and every AI answer are on GitHub, and you can try the demo in your browser. VayuMitra keeps its promises, and tells you when it can't.

---

### Filming the ESP32 node (for scene 10, version A)

Phone held **sideways**, good light, steady (rest your elbows on the table). Save the two clips as
`video/hardware/board.mp4` and `video/hardware/gas_test.mp4`.

1. **board.mp4 (about 8 s):** a slow pan across the ESP32, MQ-2, buzzer, LEDs and fan. The green LED
   should be steady (alarm armed).
2. **gas_test.mp4 (about 15 s), one take with the board and the laptop screen both in view:**
    - Power the ESP32 at least 2 minutes before (the MQ-2 warms up, then calibrates in clean air).
    - Open the Serial Monitor (115200 baud) on the laptop, zoomed so its text is readable.
    - Turn Wi-Fi or the hotspot **off** first.
    - Hold an **unlit** lighter near the MQ-2 and press the gas release for 1 to 2 seconds.
    - Keep filming until the buzzer and red LED go off and the screen shows
     `*** GAS ALARM *** buzzer ON ... ms after the first sample past the threshold. Fan LOCKED.`

**Rules:** never use a flame; only a tiny puff of gas, in a ventilated room. Don't film the `test`
serial command: it only beeps and spins the fan, it is not gas detection.
