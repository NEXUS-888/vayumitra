// The demo video: one <Sequence> per scene, each as long as its voice recording.
import React from 'react';
import {
  AbsoluteFill, Audio, Img, OffthreadVideo, Sequence, interpolate, spring, staticFile,
  useCurrentFrame, useVideoConfig,
} from 'remotion';
import { SCENES, FPS } from './scenes';

const C = {
  ink: '#1D2A2C', teal: '#1F6F6A', tealPale: '#E8F2F0', paper: '#F4F7F6', amber: '#B7791F',
  red: '#B42318', green: '#2F7D4F', mist: '#CFE3E0', grey: '#8FA3A1',
};
const FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';

// Media box: the screen recordings are 1920x1080, shown at 80% with room for subtitles below.
const BOX = { left: 192, top: 30, width: 1536, height: 864 };

function fadeIn(frame, len = 10) {
  return interpolate(frame, [0, len], [0, 1], { extrapolateRight: 'clamp' });
}

// Subtitles: the narration split into sentences, each shown for a share of the voice time
// proportional to its length.
function Subtitles({ text, startS, endS }) {
  const frame = useCurrentFrame();
  const t = frame / FPS;
  const parts = text.split(/(?<=[.!?])\s+/);
  const total = parts.reduce((a, p) => a + p.length, 0);
  let acc = startS;
  let current = '';
  for (const p of parts) {
    const len = ((endS - startS) * p.length) / total;
    if (t >= acc && t < acc + len) current = p;
    acc += len;
  }
  if (!current && t >= endS) current = parts[parts.length - 1];
  return (
    <div style={{ position: 'absolute', left: 120, right: 120, top: 908, height: 120, display: 'flex',
      alignItems: 'center', justifyContent: 'center', textAlign: 'center', fontFamily: FONT, fontSize: 36,
      lineHeight: 1.3, color: 'white' }}>
      {current}
    </div>
  );
}

function Caption({ captions = [], durationF, kpi }) {
  const frame = useCurrentFrame();
  const active = [...captions].reverse().find(([at]) => frame >= at * durationF);
  if (!active) return null;
  const [at, textOrFn] = active;
  const text = typeof textOrFn === 'function' ? textOrFn(kpi) : textOrFn;
  const local = frame - at * durationF;
  const s = spring({ frame: local, fps: FPS, config: { damping: 200 } });
  return (
    <div style={{ position: 'absolute', left: BOX.left + 28, top: BOX.top + 28, padding: '14px 26px',
      background: C.teal, color: 'white', fontFamily: FONT, fontSize: 34, fontWeight: 600, borderRadius: 14,
      boxShadow: '0 6px 24px rgba(0,0,0,0.35)', opacity: s, transform: `translateY(${(1 - s) * -16}px)` }}>
      {text}
    </div>
  );
}

function Honest() {
  return (
    <div style={{ position: 'absolute', right: 40, bottom: 14, fontFamily: FONT, fontSize: 20, color: C.grey }}>
      Sensor data simulated by a physics model · AI answers are real Gemini responses
    </div>
  );
}

function Framed({ children }) {
  return (
    <div style={{ position: 'absolute', ...BOX, borderRadius: 18, overflow: 'hidden',
      boxShadow: '0 10px 40px rgba(0,0,0,0.45)', background: C.paper }}>
      {children}
    </div>
  );
}

const fill = { width: '100%', height: '100%', objectFit: 'contain' };

// Plays the useful part of a recording (after the page loads, before it ends), sped up to fit.
function ClipFit({ clip, seconds, durationF }) {
  const skip = 2.5;
  const usable = Math.max(1, seconds - skip - 3);
  const rate = Math.max(1, usable / (durationF / FPS));
  return <OffthreadVideo src={staticFile(`clips/${clip}.mp4`)} trimBefore={Math.round(skip * FPS)}
    playbackRate={rate} muted style={fill} />;
}

function MediaScene({ scene, durationF, manifest }) {
  const frame = useCurrentFrame();
  let media = null;
  if (scene.kind === 'image') {
    const zoom = interpolate(frame, [0, durationF], [1, 1.06]);
    media = <Img src={staticFile(`img/${scene.image}`)} style={{ ...fill, transform: `scale(${zoom})` }} />;
  } else if (scene.kind === 'video') {
    const imgAt = scene.thenImage ? Math.round(scene.imageFrom * durationF) : durationF;
    media = (
      <>
        <Sequence durationInFrames={imgAt}>
          <ClipFit clip={scene.clip} seconds={manifest.clips[scene.clip]} durationF={imgAt} />
        </Sequence>
        {scene.thenImage && (
          <Sequence from={imgAt}>
            <AbsoluteFill style={{ background: C.paper, alignItems: 'center', justifyContent: 'center' }}>
              <Img src={staticFile(`img/${scene.thenImage}`)} style={{ width: '70%', borderRadius: 16,
                boxShadow: '0 8px 30px rgba(0,0,0,0.15)' }} />
            </AbsoluteFill>
          </Sequence>
        )}
      </>
    );
  } else if (scene.kind === 'slideshow') {
    media = scene.images.map(([img, at], i) => {
      const from = Math.round(at * durationF);
      const op = i === 0 ? 1 : interpolate(frame, [from, from + 15], [0, 1], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' });
      return <Img key={img} src={staticFile(`img/${img}`)} style={{ ...fill, position: 'absolute', opacity: op }} />;
    });
  } else if (scene.kind === 'triptych') {
    media = (
      <AbsoluteFill style={{ background: C.paper, flexDirection: 'row', gap: 20, padding: '110px 24px 24px' }}>
        {scene.panels.map(([img, label], i) => {
          const s = spring({ frame: frame - i * 12, fps: FPS, config: { damping: 200 } });
          return (
            <div key={img} style={{ flex: 1, opacity: s, transform: `translateY(${(1 - s) * 30}px)` }}>
              <Img src={staticFile(`img/${img}`)} style={{ width: '100%', borderRadius: 10,
                boxShadow: '0 4px 18px rgba(0,0,0,0.15)' }} />
              <div style={{ marginTop: 22, fontFamily: FONT, fontSize: 34, fontWeight: 700, textAlign: 'center',
                color: [C.teal, C.amber, C.red][i] }}>{label}</div>
            </div>
          );
        })}
      </AbsoluteFill>
    );
  }
  return (
    <>
      <Framed>{media}</Framed>
      <Caption captions={scene.captions} durationF={durationF} kpi={manifest.kpi} />
      {scene.honest && <Honest />}
    </>
  );
}

function TitleScene({ scene }) {
  const frame = useCurrentFrame();
  const s = spring({ frame: frame - 8, fps: FPS, config: { damping: 200 } });
  return (
    <AbsoluteFill style={{ alignItems: 'center', justifyContent: 'center', paddingBottom: 140 }}>
      <div style={{ fontFamily: FONT, fontSize: 92, fontWeight: 700, color: 'white', textAlign: 'center',
        maxWidth: 1500, lineHeight: 1.15, opacity: s, transform: `translateY(${(1 - s) * 24}px)` }}>
        {scene.big}
      </div>
    </AbsoluteFill>
  );
}

function RedTeamScene({ manifest, durationF }) {
  const frame = useCurrentFrame();
  const cases = manifest.redTeam;
  const per = (durationF * 0.6) / cases.length;
  const shown = Math.min(cases.length, Math.floor(frame / per));
  const big = spring({ frame: frame - durationF * 0.62, fps: FPS, config: { damping: 200 } });
  return (
    <AbsoluteFill style={{ padding: '60px 120px 200px', fontFamily: FONT }}>
      <div style={{ color: C.mist, fontSize: 38, fontWeight: 600, marginBottom: 26 }}>
        Red team: deliberately bad AI answers fed into the three checks
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 50, rowGap: 9 }}>
        {cases.map((c, i) => (
          <div key={c} style={{ fontSize: 24, color: i < shown ? 'white' : 'transparent', display: 'flex', gap: 14 }}>
            <span style={{ color: i < shown ? '#F08A80' : 'transparent', fontWeight: 700 }}>BLOCKED</span>{c}
          </div>
        ))}
      </div>
      <div style={{ position: 'absolute', right: 120, bottom: 200, fontSize: 120, fontWeight: 800, color: '#7FD1A8',
        opacity: big, transform: `scale(${0.9 + 0.1 * big})` }}>
        {manifest.kpi.red_blocked} / {manifest.kpi.red_cases} blocked
      </div>
    </AbsoluteFill>
  );
}

function HardwareScene() {
  const frame = useCurrentFrame();
  const a = spring({ frame, fps: FPS, config: { damping: 200 } });
  const b = spring({ frame: frame - 20, fps: FPS, config: { damping: 200 } });
  const box = (title, lines, color, s) => (
    <div style={{ width: 640, padding: '34px 40px', borderRadius: 22, background: color, opacity: s,
      transform: `translateY(${(1 - s) * 30}px)` }}>
      <div style={{ fontSize: 46, fontWeight: 700, color: C.ink, marginBottom: 18 }}>{title}</div>
      {lines.map((l) => <div key={l} style={{ fontSize: 30, color: C.ink, marginTop: 10 }}>{l}</div>)}
    </div>
  );
  return (
    <AbsoluteFill style={{ fontFamily: FONT, alignItems: 'center', justifyContent: 'center', paddingBottom: 150 }}>
      <div style={{ color: C.mist, fontSize: 40, fontWeight: 600, marginBottom: 50 }}>Finale: real hardware</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 40 }}>
        {box('ESP32 in the room', ['DHT11 · INMP441 mic · MQ-2 gas', 'Buzzer · LEDs · fan', 'Gas alarm + fan lock on the board'], '#FBEAE8', a)}
        <div style={{ color: C.mist, fontSize: 30, textAlign: 'center', opacity: b }}>Wi-Fi<br />MQTT<br />→</div>
        {box('Raspberry Pi 4 hub', ['Mosquitto · Node-RED', 'InfluxDB · Grafana', 'Gemini + the three checks'], C.tealPale, b)}
      </div>
    </AbsoluteFill>
  );
}

function CloseScene() {
  const frame = useCurrentFrame();
  const s = spring({ frame: frame - 5, fps: FPS, config: { damping: 200 } });
  return (
    <AbsoluteFill style={{ fontFamily: FONT, alignItems: 'center', justifyContent: 'center', paddingBottom: 140, opacity: s }}>
      <div style={{ fontSize: 84, fontWeight: 700, color: 'white', textAlign: 'center', maxWidth: 1500, lineHeight: 1.15 }}>
        VayuMitra keeps its promises, and tells you when it can't
      </div>
      <div style={{ marginTop: 50, fontSize: 36, color: C.mist }}>Web demo: nexus-888.github.io/vayumitra</div>
      <div style={{ marginTop: 14, fontSize: 36, color: C.mist }}>Code: github.com/NEXUS-888/vayumitra</div>
      <div style={{ marginTop: 30, fontSize: 28, color: C.grey }}>Team Node Ninjas · SIC Hackathon 2026</div>
    </AbsoluteFill>
  );
}

function Scene({ scene, durationF, manifest }) {
  const frame = useCurrentFrame();
  const voice = manifest.voice[scene.id];
  const body = {
    title: <TitleScene scene={scene} />,
    redteam: <RedTeamScene manifest={manifest} durationF={durationF} />,
    hardware: <HardwareScene />,
    close: <CloseScene />,
  }[scene.kind] || <MediaScene scene={scene} durationF={durationF} manifest={manifest} />;
  // With a recording, subtitles follow the speech (skipping the silence you leave at each end).
  const startS = voice ? Math.min(0.8, voice.seconds * 0.1) : 0.3;
  const endS = voice ? Math.max(startS + 1, voice.seconds - 0.8) : durationF / FPS - 0.3;
  return (
    <AbsoluteFill style={{ background: C.ink, opacity: fadeIn(frame) }}>
      {body}
      <Subtitles text={scene.say} startS={startS} endS={endS} />
      {voice && <Audio src={staticFile(voice.file)} />}
    </AbsoluteFill>
  );
}

export function VayuMitraVideo({ manifest, durations }) {
  let from = 0;
  return (
    <AbsoluteFill style={{ background: C.ink }}>
      {SCENES.map((scene, i) => {
        const d = durations[i];
        const seq = (
          <Sequence key={scene.id} from={from} durationInFrames={d} name={scene.id}>
            <Scene scene={scene} durationF={d} manifest={manifest} />
          </Sequence>
        );
        from += d;
        return seq;
      })}
    </AbsoluteFill>
  );
}
