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
  md += `\n### Scene ${i + 1} · ${s.title} (about ${Math.round(defaultSeconds(s))} s) · save as \`${s.id}.m4a\`\n> ${sceneText(s)}\n`;
});
fs.writeFileSync(path.join(here, '..', 'NARRATION.md'), md);
console.log(`NARRATION.md: ${SCENES.length} scenes, about ${Math.round(total)} s, ${SCENES.map(sceneText).join(' ').split(/\s+/).length} words`);
