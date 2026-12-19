// Gets everything the video needs into public/ and writes public/manifest.json:
//   - screenshots and stills (copied)
//   - screen recordings (video/assets/*.webm -> public/clips/*.mp4, so seeking is fast and exact)
//   - your voice recordings (video/voice/sceneNN.*), with their lengths
//   - KPI numbers, read from results/*.json (never typed by hand)
// Run: node prepare.js   (npm run studio / npm run render call it for you)
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const HERE = __dirname;
const ROOT = path.join(HERE, '..', '..');
const PUB = path.join(HERE, 'public');
const ASSETS = path.join(ROOT, 'video', 'assets');
const SHOTS = path.join(ROOT, 'results', 'screenshots');
const VOICE = path.join(ROOT, 'video', 'voice');

const CLIPS = ['crowded_meeting', 'lpg_leak', 'clogged_fan'];
const IMAGES = [
  [ASSETS, 'cooking_45s.png'], [ASSETS, 'kitchen_smoke_45s.png'],
  [ASSETS, 'lpg_leak_32s.png'], [ASSETS, 'copilot_audit.png'], 
  [SHOTS, 'building_gas_alert.png'], [SHOTS, 'nodered.png'], [SHOTS, 'grafana.png'], [SHOTS, 'building_smog.png'],
];

// Remotion ships its own ffmpeg/ffprobe; use those so nothing else needs installing.
const remotion = (tool, args) => execFileSync(process.execPath,
  [path.join(HERE, 'node_modules', '@remotion', 'cli', 'remotion-cli.js'), tool, ...args],
  { cwd: HERE, stdio: ['ignore', 'pipe', 'pipe'] }).toString();
const seconds = (file) => Number(remotion('ffprobe', ['-v', 'error', '-show_entries', 'format=duration',
  '-of', 'default=nw=1:nk=1', file]).trim());

fs.mkdirSync(path.join(PUB, 'img'), { recursive: true });
fs.mkdirSync(path.join(PUB, 'clips'), { recursive: true });
fs.mkdirSync(path.join(PUB, 'voice'), { recursive: true });

for (const [dir, name] of IMAGES) fs.copyFileSync(path.join(dir, name), path.join(PUB, 'img', name));

const clips = {};
for (const name of CLIPS) {
  const src = path.join(ASSETS, `${name}.webm`);
  const out = path.join(PUB, 'clips', `${name}.mp4`);
  const stale = !fs.existsSync(out) || fs.statSync(out).mtimeMs < fs.statSync(src).mtimeMs;
  if (stale) {
    console.log(`converting ${name}.webm -> mp4`);
    remotion('ffmpeg', ['-y', '-v', 'error', '-i', src, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18',
      '-pix_fmt', 'yuv420p', '-r', '30', '-an', out]);
  }
  clips[name] = seconds(out);
}

// Real hardware footage from your phone: video/hardware/board.* and gas_test.* -> clips/hw_*.mp4
const HW = path.join(ROOT, 'video', 'hardware');
if (fs.existsSync(HW)) {
  for (const f of fs.readdirSync(HW)) {
    const m = f.match(/^(.+)\.(mp4|mov|m4v|webm)$/i);
    if (!m) continue;
    const src = path.join(HW, f);
    const out = path.join(PUB, 'clips', `hw_${m[1].toLowerCase()}.mp4`);
    if (!fs.existsSync(out) || fs.statSync(out).mtimeMs < fs.statSync(src).mtimeMs) {
      console.log(`converting hardware clip ${f} -> mp4`);
      // Codec change only (Remotion's ffmpeg has few filters); the video fits it to the frame.
      // Sound is kept so the real buzzer can be heard (a shot unmutes it with `volume`).
      remotion('ffmpeg', ['-y', '-v', 'error', '-i', src,
        '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '18', '-pix_fmt', 'yuv420p', '-r', '30',
        '-c:a', 'aac', '-b:a', '128k', out]);
    }
    clips[`hw_${m[1].toLowerCase()}`] = seconds(out);
  }
}

// Voice: scene01..scene10, any of these formats. Missing scenes fall back to the default length.
const voice = {};
for (let i = 1; i <= 20; i++) {
  const id = `scene${String(i).padStart(2, '0')}`;
  const file = ['m4a', 'mp3', 'wav', 'aac', 'ogg'].map((ext) => `${id}.${ext}`)
    .find((f) => fs.existsSync(path.join(VOICE, f)));
  if (!file) continue;
  fs.copyFileSync(path.join(VOICE, file), path.join(PUB, 'voice', file));
  voice[id] = { file: `voice/${file}`, seconds: seconds(path.join(PUB, 'voice', file)) };
}

const read = (name) => JSON.parse(fs.readFileSync(path.join(ROOT, 'results', name), 'utf8'));
const K = read('kpi.json');
const LT = read('load_test.json');
const hf = K.air_audit.hidden_faults[0];
const kpi = {
  alarm_median_ms: K.edge_anomaly_response.median_ms,
  offline_fired: K.edge_anomaly_response.offline_fired,
  offline_trials: K.edge_anomaly_response.offline_trials,
  fan_switched: K.edge_anomaly_response.fan_switched_during_alarm,
  red_blocked: K.tests.red_team.blocked,
  red_cases: K.tests.red_team.cases,
  hidden_fan_pct: hf.hidden_fan_pct,
  measured_fan_pct: hf.measured_fan_pct,
  relevance: `${K.contextual_relevance.scenarios_correct}/${K.contextual_relevance.scenarios}`,
  unsafe_sent: K.structured_output_integrity.unsafe_fan_cmds_sent,
  grounded_pct: K.structured_output_integrity.grounded_pct,
  rooms_equiv: LT.levels[LT.levels.length - 1].equivalent_real_time_rooms,
};
const redTeam = JSON.parse(fs.readFileSync(path.join(ROOT, 'tests', 'js', 'bad_responses.json'), 'utf8'))
  .map((c) => c.name || c.id);

fs.writeFileSync(path.join(PUB, 'manifest.json'), JSON.stringify({ clips, voice, kpi, redTeam }, null, 2));
console.log(`manifest: ${Object.keys(clips).length} clips, ${Object.keys(voice).length} voice files`);
