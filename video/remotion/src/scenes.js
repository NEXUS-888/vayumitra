// The demo video, scene by scene. This file is the single source for the narration:
// video/NARRATION.md and the subtitles are generated from the `say` lines below.
//
// Each scene has shots. A shot is one or two spoken sentences plus what is on screen while they
// are said. A shot's screen time is proportional to the length of its text, so when you record a
// scene, the pictures follow your voice.
//
// Clip shots: `clip` plays from second `from` to `to` of the screen recording, and `zoom` is the
// part of the 1920x1080 page to zoom into ([x, y, width, height]); no zoom = whole page.
// All times and numbers were read off the real recordings in video/assets/.

// Regions of the Copilot room page (1920x1080). With a gas alarm, the red banner pushes
// everything below it down by 113 px.
const R = {
  tiles: [28, 145, 1000, 520],         // status bar + the six reading tiles
  ai: [535, 253, 778, 353],            // "What VayuMitra says"
  ledger: [1332, 253, 560, 330],       // Promise Ledger (top)
  aiAlarm: [535, 366, 778, 322],       // AI answer during the gas alarm
};

// The portrait phone clip sits as a 608 px wide strip in the middle of the 1920x1080 frame. This view
// enlarges its middle band: the breadboard's red alarm LED (top) down to the MQ-2 and the lighter.
const GAS_TEST_VIEW = [656, 356, 608, 594];

export const SCENES = [
  {
    id: 'scene01', title: 'Cold open: a gas leak',
    shots: [
      { say: 'This is a gas leak.', clip: 'lpg_leak', from: 27, to: 30.3, zoom: [28, 440, 600, 300] },
      { say: 'In about a fifth of a second the alarm goes off and the fan is locked, so nothing can spark.', clip: 'lpg_leak', from: 30.3, to: 36 },
      { say: 'This runs on the device itself, so it works even with the network down, and no AI is involved.', clip: 'lpg_leak', from: 36, to: 44, zoom: [1000, 250, 900, 120] },
    ],
  },
  {
    id: 'scene02', title: 'The problem', card: 'problem',
    shots: [
      { say: 'Most indoor air monitors check one number at a time and turn a light red.' },
      { say: 'They can\'t tell cooking smoke from a gas leak, and they don\'t tell you what to do.' },
      { say: 'AI chatbots can explain, but they sometimes invent numbers, and nobody checks if their advice worked.' },
    ],
  },
  {
    id: 'scene03', title: 'How VayuMitra works', card: 'flow',
    shots: [
      { say: 'VayuMitra works in four steps.' },
      { say: 'Sensors read the room every few seconds.' },
      { say: 'Rules turn those readings into events, like stale air or a gas leak.' },
      { say: 'Only then do we ask Google\'s Gemini what is going on and what to do.' },
      { say: 'Before anything happens, its answer must pass three checks: correct format, every number real, and a safe action.' },
      { say: 'In this round the sensors are simulated, but every AI answer you will see is real.' },
    ],
  },
  {
    id: 'scene04', title: 'Under the hood',
    shots: [
      { say: 'Under the hood, it’s a standard IoT stack.', image: 'nodered.png' },
      { say: 'Each room’s device sends its readings over MQTT to our own Mosquitto broker.', image: 'nodered.png', zoom: [200, 100, 700, 520] },
      { say: 'Node-RED runs the rules, calls Gemini and applies the three checks. This is the real flow.', image: 'nodered.png', zoom: [480, 100, 700, 460] },
      { say: 'Telegraf stores every reading in InfluxDB, and Grafana charts it. One Docker command starts it all.', image: 'grafana.png' },
    ],
  },
  {
    id: 'scene05', title: 'A crowded meeting',
    shots: [
      { say: 'Here\'s a meeting room: six people, window shut, and CO₂ rising.', clip: 'crowded_meeting', from: 33, to: 38, zoom: R.tiles },
      { say: 'VayuMitra turns the fan on and explains why. Every underlined number comes from a real reading; if the AI invents one, the answer is rejected.', clip: 'crowded_meeting', from: 36, to: 46, zoom: R.ai },
      { say: 'It also makes a promise: in ten minutes, CO₂ should be near 1,060.', clip: 'crowded_meeting', from: 40, to: 54, zoom: R.ledger },
      { say: 'Ten minutes later it checks: 1,071. Promise kept.', clip: 'crowded_meeting', from: 80, to: 84, zoom: [1335, 660, 555, 110] },
      { say: 'But more people have walked in and CO₂ keeps climbing, so it says the fan alone isn\'t enough: open the window.', clip: 'crowded_meeting', from: 80, to: 92, zoom: R.ai },
    ],
  },
  {
    id: 'scene06', title: 'One sensor, three answers', card: 'triptych',
    shots: [
      { say: 'The same gas sensor also reacts to cooking and to smoke.' },
      { say: 'By also looking at dust, heat and humidity, VayuMitra tells them apart.' },
      { say: 'Cooking: ventilate the room. Smoke: get out. Gas: close the regulator and leave.' },
    ],
  },
  {
    id: 'scene07', title: 'Testing the checks', card: 'redteam',
    shots: [
      { say: 'To test those three checks, we wrote 24 deliberately bad AI answers: invented numbers, the fan on during a gas leak, even an attempt to silence the alarm.' },
      { say: 'All 24 were blocked.' },
    ],
  },
  {
    id: 'scene08', title: 'A hidden fault: the Air Audit',
    shots: [
      { say: 'A harder test: we secretly weakened the fan to a third of its power.', clip: 'clogged_fan', from: 36, to: 44, zoom: R.tiles },
      { say: 'So the fan\'s promise breaks: CO₂ ends up 222 ppm above the forecast, and VayuMitra says so.', clip: 'clogged_fan', from: 58, to: 66, zoom: [1330, 560, 560, 160] },
      { say: 'When the room empties, it times how fast the stale air clears. That shows how much air the fan really moves: 33 percent, close to the hidden 35.', clip: 'clogged_fan', from: 84, to: 90, zoom: [1332, 825, 560, 180] },
      { say: 'So the advice becomes: service the fan.', clip: 'clogged_fan', from: 86, to: 94, zoom: R.ai },
    ],
  },
  {
    id: 'scene09', title: 'The whole building',
    shots: [
      { say: 'Every room gets its own device. When the kitchen leaks gas, every room is warned, and no fan is switched anywhere in the building.', image: 'building_gas_alert.png', zoom: [0, 0, 1920, 760] },
      { say: 'When dust rises in three rooms at once, the cause is outside, so it says: close the windows everywhere.', image: 'building_smog.png', zoom: [0, 0, 1920, 760] },
    ],
  },
  {
    id: 'scene10', title: 'Real hardware next', card: 'hardware',
    shots: [
      { say: 'For the finale we\'re moving to real hardware: an ESP32 in the room with the gas alarm on the board, and a Raspberry Pi 4 running everything else.' },
    ],
    // Used instead when real ESP32 footage is in video/hardware/ (board.mp4 and gas_test.mp4).
    // Times read off the footage (2026-12-19): board.mp4 2.5-6.5 s = ESP32 held up, green LED on.
    // gas_test.mp4 is portrait: lighter at the MQ-2 from 0 s, buzzer (2.34 kHz) + red LED from 2.3 s,
    // alarm clears by itself at 37.9 s. Shot 2 plays slowed (0.4x) so it ends just before the alarm;
    // shot 3 starts at the alarm, at normal speed, with the real buzzer quietly under the voice.
    withFootage: {
      title: 'Our ESP32 node',
      shots: [
        { say: 'And this is our ESP32 sensor node, already built.', clip: 'hw_board', from: 2.5, to: 6.45 },
        { say: 'We switch the Wi-Fi off and release a little gas from an unlit lighter near the sensor.', clip: 'hw_gas_test', from: 0, to: 2.25, zoom: GAS_TEST_VIEW },
        { say: 'The buzzer and the red light go off on the board itself, and the fan is locked.', clip: 'hw_gas_test', from: 2.25, to: 7.3, zoom: GAS_TEST_VIEW, volume: 0.2 },
        { say: 'For the finale, a Raspberry Pi 4 will run everything else.', card: 'hardware' },
      ],
    },
  },
  {
    id: 'scene11', title: 'Close', card: 'close',
    shots: [
      { say: 'The code, the test results and every AI answer are on GitHub, and you can try the demo in your browser.' },
      { say: 'VayuMitra keeps its promises, and tells you when it can\'t.' },
    ],
  },
];

export const FPS = 30;
export const PAD_S = 0.6;            // pause after each voice recording before the next scene
export const CHARS_PER_S = 14;       // speaking speed used until a scene is recorded (~150 words/min)

// The scenes for this render: a scene with `withFootage` switches to it when that footage exists.
export function resolveScenes(manifest) {
  return SCENES.map((s) => {
    if (!s.withFootage) return s;
    const need = s.withFootage.shots.filter((x) => x.clip).map((x) => x.clip);
    const have = need.every((c) => manifest && manifest.clips && manifest.clips[c]);
    return have ? { ...s, ...s.withFootage, card: undefined } : s;
  });
}

export const sceneText = (scene) => scene.shots.map((s) => s.say).join(' ');
export const defaultSeconds = (scene) => sceneText(scene).length / CHARS_PER_S + 1.2;
