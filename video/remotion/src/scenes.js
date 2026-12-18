// The ten scenes of the demo video. `say` is the narration (same text as video/NARRATION.md);
// it is also shown as subtitles, so the video works with the sound off.
// `seconds` is only used when that scene has no voice recording yet.
// `captions` appear in the top-left chip at the given fraction of the scene.
export const SCENES = [
  {
    id: 'scene01', kind: 'title', seconds: 10,
    big: 'Every sensor limit OK ≠ safe, fresh air',
    say: 'A room can pass every sensor limit and still be stuffy, or unsafe. And most AI assistants never check whether their advice actually worked.',
  },
  {
    id: 'scene02', kind: 'image', seconds: 22, image: 'architecture.png',
    captions: [[0, 'Edge device · private MQTT stack · Gemini · 3 checks']],
    say: 'This is VayuMitra, an indoor air and safety copilot. A small device in each room handles gas safety on its own. A private MQTT stack stores and connects the data. Gemini explains and decides, but every answer passes three checks before anything happens. In this round, the sensor readings come from a physics simulator. The AI answers are real.',
  },
  {
    id: 'scene03', kind: 'video', seconds: 35, clip: 'crowded_meeting', honest: true,
    captions: [[0, 'Crowded meeting, window shut'], [0.3, 'Every number has a source'],
      [0.5, 'Fan on: a promise, checked 10 minutes later'], [0.72, 'Fan not enough → open the window']],
    say: 'Six people in a meeting, window shut. CO₂ climbs. VayuMitra notices, takes one photo with every face blurred, and explains. Every number it says is underlined, and you can see exactly which reading it came from. It switches the fan on and makes a promise: CO₂ near the forecast in ten minutes. That promise is kept. Then four more people squeeze in. CO₂ keeps rising, so VayuMitra sees that its own fan is not enough, and escalates: open the window.',
  },
  {
    id: 'scene04', kind: 'video', seconds: 28, clip: 'lpg_leak', honest: true,
    captions: [[0, 'Gas leak, no flame'], [0.3, (k) => `Alarm on the device: ${k.alarm_median_ms} ms median · ${k.offline_fired}/${k.offline_trials} with the network down`],
      [0.65, 'Fan locked: switching could spark · AI can\'t override']],
    say: 'Now a gas leak, with no flame. The alarm fires on the device itself in about two hundred milliseconds, even with the network down. It also locks the fan, because switching it on or off could cause a spark. The AI can\'t override any of this. It only explains afterwards: leave the room, don\'t touch switches, call nineteen-oh-six.',
  },
  {
    id: 'scene05', kind: 'triptych', seconds: 20, honest: true,
    panels: [['cooking_45s.png', 'Cooking → ventilate'], ['kitchen_smoke_45s.png', 'Smoke → leave the room'], ['lpg_leak_32s.png', 'LPG → close the regulator, leave']],
    captions: [[0, 'One gas sensor, three different answers']],
    say: 'One gas sensor sees three very different things: cooking, smoke, and an LPG leak. Particles, heat and humidity tell them apart, so the advice is different too: ventilate, leave the room, or close the regulator.',
  },
  {
    id: 'scene06', kind: 'video', seconds: 22, clip: 'clogged_fan', honest: true, thenImage: 'copilot_audit.png', imageFrom: 0.6,
    captions: [[0, 'A hidden fault: the fan is secretly weak'], [0.25, 'Promise broken'], [0.6, (k) => `Fan hidden at ${k.hidden_fan_pct}% → measured ${k.measured_fan_pct}% from CO₂ alone`]],
    say: 'Now we hid a fault: the fan secretly moves only about a third of its air. This time the promise breaks. When the room empties, the CO₂ people left behind fades at exactly the rate fresh air comes in. VayuMitra uses that as a free airflow meter, finds the weak fan, and says: service it.',
  },
  {
    id: 'scene07', kind: 'slideshow', seconds: 20, honest: true,
    images: [['building_gas_alert.png', 0], ['building_smog.png', 0.55]],
    captions: [[0, 'Gas in one room holds every fan in the building'], [0.55, 'Same problem in many rooms = outside cause']],
    say: 'Every room has its own device. When the kitchen leaks gas, every other room is warned, and no fan is switched anywhere in the building. When dust rises in three rooms at once, that\'s the city\'s air: close the windows everywhere.',
  },
  {
    id: 'scene08', kind: 'redteam', seconds: 10,
    say: 'We attacked our own AI with twenty-four bad answers: made-up numbers, fan on during a leak, silence the alarm. All twenty-four were blocked.',
  },
  {
    id: 'scene09', kind: 'hardware', seconds: 12,
    say: 'For the finale, this runs on real hardware: an ESP32 in the room, with the gas alarm on the board itself, and a Raspberry Pi 4 as the hub.',
  },
  {
    id: 'scene10', kind: 'close', seconds: 8,
    say: 'Try it in your browser, no install needed. VayuMitra keeps its promises, and tells you when it can\'t.',
  },
];

export const FPS = 30;
export const PAD_S = 0.6; // quiet time after each voice recording before the next scene
