// Writes video/NARRATION.md from src/scenes.js, so the script you read and the video's
// subtitles are always the same text.   node export_script.mjs
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const here = path.dirname(fileURLToPath(import.meta.url));
// scenes.js is an ES module without a .mjs extension: load a temporary .mjs copy
const tmp = path.join(here, '.scenes.tmp.mjs');
fs.copyFileSync(path.join(here, 'src', 'scenes.js'), tmp);
const { SCENES, sceneText, defaultSeconds } = await import(pathToFileURL(tmp).href);
fs.unlinkSync(tmp);

const total = SCENES.reduce((a, s) => a + defaultSeconds(s), 0);
let md = `# Narration script (about ${Math.round(total / 60 * 10) / 10} minutes)

Generated from \`video/remotion/src/scenes.js\` by \`node export_script.mjs\`. Edit the scenes there, not here.

Record **one audio file per scene** and put them in \`video/voice/\`, named exactly
\`scene01.m4a\` … \`scene${String(SCENES.length).padStart(2, '0')}.m4a\` (\`.mp3\` or \`.wav\` also work).
The video stretches each scene to fit your recording, and the pictures follow your sentences.

**How to record (phone is fine):**
- Quiet room, phone about a hand-width from your mouth, no fan or AC running.
- Speak as if explaining to a friend: calm, not rushed. Pause at full stops.
- Leave about 1 second of silence at the start and end of each file.
- If you stumble, re-record that scene. Don't edit the audio.
- "CO₂" is said "C-O-two", "1906" "nineteen-oh-six", "MQTT" "M-Q-T-T".

---
`;
SCENES.forEach((s, i) => {
  if (s.withFootage) {
    const a = { ...s, ...s.withFootage };
    md += `\n### Scene ${i + 1} · ${s.title} (about ${Math.round(defaultSeconds(a))} s) · save as \`${s.id}.m4a\`\n`;
    md += `**Record ONE of these two versions, after filming the hardware.**\n\n`;
    md += `**Version A, if the ESP32 gas test worked on camera:**\n> ${sceneText(a)}\n\n`;
    md += `**Version B, if there is no hardware footage:**\n> ${sceneText(s)}\n`;
    return;
  }
  md += `\n### Scene ${i + 1} · ${s.title} (about ${Math.round(defaultSeconds(s))} s) · save as \`${s.id}.m4a\`\n> ${sceneText(s)}\n`;
});
const hwScene = SCENES.findIndex((s) => s.withFootage) + 1;
md += `
---

### Filming the ESP32 node (for scene ${hwScene}, version A)

Phone held **sideways**, good light, steady (rest your elbows on the table). Save the two clips as
\`video/hardware/board.mp4\` and \`video/hardware/gas_test.mp4\`.

1. **board.mp4 (about 8 s):** a slow pan across the ESP32, MQ-2, buzzer, LEDs and fan. The green LED
   should be steady (alarm armed).
2. **gas_test.mp4 (about 15 s), one take with the board and the laptop screen both in view:**
    - Power the ESP32 at least 2 minutes before (the MQ-2 warms up, then calibrates in clean air).
    - Open the Serial Monitor (115200 baud) on the laptop, zoomed so its text is readable.
    - Turn Wi-Fi or the hotspot **off** first.
    - Hold an **unlit** lighter near the MQ-2 and press the gas release for 1 to 2 seconds.
    - Keep filming until the buzzer and red LED go off and the screen shows
     \`*** GAS ALARM *** buzzer ON ... ms after the first sample past the threshold. Fan LOCKED.\`

**Rules:** never use a flame; only a tiny puff of gas, in a ventilated room. Don't film the \`test\`
serial command: it only beeps and spins the fan, it is not gas detection.
`;
fs.writeFileSync(path.join(here, '..', 'NARRATION.md'), md);
console.log(`NARRATION.md: ${SCENES.length} scenes, about ${Math.round(total)} s, ${SCENES.map(sceneText).join(' ').split(/\s+/).length} words`);
