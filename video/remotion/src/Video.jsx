// The demo video. Each scene lasts as long as its voice recording; inside a scene, each shot
// gets a share of that time proportional to its text, so pictures and subtitles follow the voice.
import React from 'react';
import {
  AbsoluteFill, Audio, Easing, Img, OffthreadVideo, Sequence, interpolate, spring, staticFile,
  useCurrentFrame,
} from 'remotion';
import { resolveScenes, FPS, sceneText } from './scenes';

const C = {
  ink: '#1D2A2C', teal: '#1F6F6A', tealPale: '#E8F2F0', paper: '#F4F7F6', amber: '#B7791F',
  red: '#B42318', redPale: '#FBEAE8', amberPale: '#FBF1E2', mist: '#CFE3E0', grey: '#8FA3A1',
  green: '#7FD1A8',
};
const FONT = '"Segoe UI", "Helvetica Neue", Arial, sans-serif';
const W = 1920;
const H = 1080;
// Where pages and recordings sit on screen (leaves room for subtitles underneath)
const BOX = { left: 140, top: 22, width: 1640, height: 922 };
const MAX_ZOOM = 2.3;

// ---------- timing ----------

// Splits [0, durationF] into shots. Speech runs from startS to endS; each shot gets a share of
// that proportional to its text length. The first shot starts at 0, the last ends at durationF.
function shotTimes(scene, durationF, startS, endS) {
  const lens = scene.shots.map((s) => s.say.length);
  const total = lens.reduce((a, b) => a + b, 0);
  let t = startS;
  return scene.shots.map((shot, i) => {
    const from = i === 0 ? 0 : Math.round(t * FPS);
    t += ((endS - startS) * lens[i]) / total;
    const to = i === scene.shots.length - 1 ? durationF : Math.round(t * FPS);
    return { shot, i, from, len: Math.max(1, to - from), speechFrom: i === 0 ? startS * FPS : from };
  });
}

// ---------- zoom ----------

// The view (x, y, scale) that shows a page region as large as possible, kept inside the page.
function viewFor(rect) {
  if (!rect) return { x: 0, y: 0, z: 1 };
  const [rx, ry, rw, rh] = rect;
  const z = Math.max(1, Math.min(MAX_ZOOM, W / rw, H / rh));
  const vw = W / z;
  const vh = H / z;
  const x = Math.min(Math.max(rx + rw / 2 - vw / 2, 0), W - vw);
  const y = Math.min(Math.max(ry + rh / 2 - vh / 2, 0), H - vh);
  return { x, y, z };
}

function Zoomed({ fromRect, toRect, children }) {
  const frame = useCurrentFrame();
  const a = viewFor(fromRect);
  const b = viewFor(toRect);
  const p = interpolate(frame, [0, 20], [0, 1], { extrapolateRight: 'clamp', easing: Easing.inOut(Easing.cubic) });
  const z = a.z + (b.z - a.z) * p;
  const x = a.x + (b.x - a.x) * p;
  const y = a.y + (b.y - a.y) * p;
  const fit = BOX.width / W;
  return (
    <div style={{ position: 'absolute', left: 0, top: 0, width: W, height: H, transformOrigin: '0 0',
      transform: `scale(${fit}) scale(${z}) translate(${-x}px, ${-y}px)` }}>
      {children}
    </div>
  );
}

function Framed({ children }) {
  return (
    <div style={{ position: 'absolute', ...BOX, borderRadius: 16, overflow: 'hidden', background: C.paper,
      boxShadow: '0 10px 40px rgba(0,0,0,0.45)' }}>
      {children}
    </div>
  );
}

// ---------- shots ----------

function ClipShot({ shot, prevRect, len }) {
  const rate = Math.max(0.25, (shot.to - shot.from) / (len / FPS));
  return (
    <Zoomed fromRect={prevRect} toRect={shot.zoom}>
      <OffthreadVideo src={staticFile(`clips/${shot.clip}.mp4`)} trimBefore={Math.round(shot.from * FPS)}
        playbackRate={rate} muted={!shot.volume} volume={shot.volume || 0} style={{ width: W, height: H, objectFit: 'contain', background: C.ink }} />
    </Zoomed>
  );
}

function ImageShot({ shot, prevRect }) {
  return (
    <Zoomed fromRect={prevRect} toRect={shot.zoom}>
      <Img src={staticFile(`img/${shot.image}`)} style={{ width: W, height: H }} />
    </Zoomed>
  );
}

// ---------- cards (drawn, not recorded) ----------

const appear = (frame, at) => spring({ frame: frame - at, fps: FPS, config: { damping: 200 } });

function ProblemCard({ step, frame }) {
  const items = [
    ['One number at a time', 'A red light for CO₂, another for gas. Nothing connects them.'],
    ['No reason, no advice', 'Cooking smoke and a gas leak look the same. What should you do?'],
    ['AI that guesses', 'Chatbots can state numbers nobody measured, and nobody checks if the advice worked.'],
  ];
  return (
    <AbsoluteFill style={{ fontFamily: FONT, padding: '0 140px 150px', justifyContent: 'center' }}>
      <div style={{ color: C.mist, fontSize: 40, fontWeight: 600, marginBottom: 50 }}>Today's indoor air monitors</div>
      <div style={{ display: 'flex', gap: 36 }}>
        {items.map(([t, b], i) => {
          const s = step >= i ? appear(frame, 0) : 0;
          return (
            <div key={t} style={{ flex: 1, background: i === 2 ? C.amberPale : C.tealPale, borderRadius: 22,
              padding: '40px 38px', minHeight: 340, opacity: step >= i ? 1 : 0.15 }}>
              <div style={{ fontSize: 44, fontWeight: 700, color: C.ink, lineHeight: 1.15 }}>{t}</div>
              <div style={{ fontSize: 30, color: C.ink, marginTop: 22, lineHeight: 1.4, opacity: s }}>{b}</div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

function FlowCard({ step }) {
  const boxes = [
    ['Sensors', 'CO₂, temperature, humidity, dust, noise, gas · every few seconds'],
    ['Events', 'Rules combine readings: "stale air", "gas leak", "cooking"'],
    ['Gemini', 'Only when something changes: what is going on, what to do'],
    ['3 checks', 'Correct format · every number real · safe action'],
  ];
  return (
    <AbsoluteFill style={{ fontFamily: FONT, padding: '0 100px 150px', justifyContent: 'center' }}>
      <div style={{ color: C.mist, fontSize: 40, fontWeight: 600, marginBottom: 46 }}>How VayuMitra works</div>
      <div style={{ display: 'flex', alignItems: 'stretch', gap: 18 }}>
        {boxes.map(([t, b], i) => {
          const on = step === i + 1;
          const seen = step >= i + 1;
          return (
            <React.Fragment key={t}>
              <div style={{ flex: 1, borderRadius: 20, padding: '32px 28px', minHeight: 300,
                background: on ? C.tealPale : seen ? '#C9DCD8' : '#2C3B3D',
                transform: on ? 'scale(1.04)' : 'none', boxShadow: on ? '0 10px 30px rgba(0,0,0,0.35)' : 'none' }}>
                <div style={{ fontSize: 24, color: seen ? C.teal : C.grey, fontWeight: 700 }}>STEP {i + 1}</div>
                <div style={{ fontSize: 46, fontWeight: 700, color: seen ? C.ink : C.grey, marginTop: 8 }}>{t}</div>
                <div style={{ fontSize: 27, color: seen ? C.ink : C.grey, marginTop: 16, lineHeight: 1.35 }}>{b}</div>
              </div>
              {i < 3 && <div style={{ alignSelf: 'center', color: C.mist, fontSize: 44 }}>→</div>}
            </React.Fragment>
          );
        })}
      </div>
      <div style={{ marginTop: 34, display: 'flex', gap: 24 }}>
        <div style={{ background: C.redPale, color: C.red, borderRadius: 14, padding: '16px 26px', fontSize: 28, fontWeight: 600 }}>
          Gas alarm: on the device, never waits for any of this
        </div>
        {step >= 5 && (
          <div style={{ background: C.amberPale, color: C.amber, borderRadius: 14, padding: '16px 26px', fontSize: 28, fontWeight: 600 }}>
            Round 2: sensors simulated by a physics model · AI answers real
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
}

function TriptychCard({ step, frame }) {
  const panels = [['cooking_45s.png', 'Cooking', 'ventilate', C.teal], ['kitchen_smoke_45s.png', 'Smoke', 'get out', C.amber],
    ['lpg_leak_32s.png', 'Gas leak', 'close the regulator, leave', C.red]];
  return (
    <AbsoluteFill style={{ fontFamily: FONT, padding: '0 80px 150px', justifyContent: 'center' }}>
      <div style={{ color: C.mist, fontSize: 40, fontWeight: 600, marginBottom: 40 }}>Same gas sensor, three different answers</div>
      <div style={{ display: 'flex', gap: 28 }}>
        {panels.map(([img, name, action, col], i) => {
          const s = appear(frame, i * 10);
          return (
            <div key={img} style={{ flex: 1, opacity: s, transform: `translateY(${(1 - s) * 30}px)` }}>
              <Img src={staticFile(`img/${img}`)} style={{ width: '100%', borderRadius: 12 }} />
              <div style={{ marginTop: 22, fontSize: 40, fontWeight: 700, color: 'white' }}>{name}</div>
              <div style={{ marginTop: 6, fontSize: 34, fontWeight: 600, color: col === C.ink ? 'white' : col,
                filter: 'brightness(1.6)', opacity: step >= 2 ? 1 : 0 }}>→ {action}</div>
            </div>
          );
        })}
      </div>
    </AbsoluteFill>
  );
}

function RedTeamCard({ step, frame, manifest, shotFrom }) {
  const cases = manifest.redTeam;
  const per = Math.max(2, (shotFrom[1] || 200) / cases.length);
  const shown = step >= 1 ? cases.length : Math.min(cases.length, Math.floor(frame / per));
  const big = step >= 1 ? appear(frame, shotFrom[1]) : 0;
  return (
    <AbsoluteFill style={{ padding: '0 120px 170px', justifyContent: 'center', fontFamily: FONT }}>
      <div style={{ color: C.mist, fontSize: 38, fontWeight: 600, marginBottom: 24 }}>
        Deliberately bad AI answers, fed into the three checks
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', columnGap: 50, rowGap: 8 }}>
        {cases.map((c, i) => (
          <div key={c} style={{ fontSize: 23, color: i < shown ? 'white' : 'transparent', display: 'flex', gap: 14 }}>
            <span style={{ color: i < shown ? '#F08A80' : 'transparent', fontWeight: 700 }}>BLOCKED</span>{c}
          </div>
        ))}
      </div>
      <div style={{ position: 'absolute', right: 120, bottom: 150, fontSize: 120, fontWeight: 800, color: C.green,
        opacity: big, transform: `scale(${0.9 + 0.1 * big})` }}>
        {manifest.kpi.red_blocked} / {manifest.kpi.red_cases} blocked
      </div>
    </AbsoluteFill>
  );
}

function HardwareCard({ frame }) {
  const box = (title, lines, color, s) => (
    <div style={{ width: 660, padding: '36px 42px', borderRadius: 22, background: color, opacity: s,
      transform: `translateY(${(1 - s) * 30}px)` }}>
      <div style={{ fontSize: 48, fontWeight: 700, color: C.ink, marginBottom: 16 }}>{title}</div>
      {lines.map((l) => <div key={l} style={{ fontSize: 31, color: C.ink, marginTop: 10 }}>{l}</div>)}
    </div>
  );
  return (
    <AbsoluteFill style={{ fontFamily: FONT, alignItems: 'center', justifyContent: 'center', paddingBottom: 150 }}>
      <div style={{ color: C.mist, fontSize: 40, fontWeight: 600, marginBottom: 50 }}>Finale: real hardware, ₹500 of parts</div>
      <div style={{ display: 'flex', alignItems: 'center', gap: 40 }}>
        {box('ESP32 in the room', ['Gas · temperature · humidity · microphone', 'Buzzer · LEDs · fan', 'Gas alarm + fan lock on the board'], C.redPale, appear(frame, 0))}
        <div style={{ color: C.mist, fontSize: 30, textAlign: 'center', opacity: appear(frame, 20) }}>Wi-Fi<br />MQTT<br />→</div>
        {box('Raspberry Pi 4', ['Broker · rules · database · dashboard', 'Gemini + the three checks', 'Promise Ledger · Air Audit'], C.tealPale, appear(frame, 20))}
      </div>
    </AbsoluteFill>
  );
}

function CloseCard({ step, frame, shotFrom }) {
  const s = appear(frame, 0);
  const t = step >= 1 ? appear(frame, shotFrom[1]) : 0;
  return (
    <AbsoluteFill style={{ fontFamily: FONT, alignItems: 'center', justifyContent: 'center', paddingBottom: 150 }}>
      <div style={{ opacity: s, textAlign: 'center' }}>
        <div style={{ fontSize: 38, color: C.mist }}>Try it: <b style={{ color: 'white' }}>nexus-888.github.io/vayumitra</b></div>
        <div style={{ fontSize: 38, color: C.mist, marginTop: 14 }}>Code, KPIs, every AI answer: <b style={{ color: 'white' }}>github.com/NEXUS-888/vayumitra</b></div>
      </div>
      <div style={{ marginTop: 70, fontSize: 76, fontWeight: 700, color: 'white', textAlign: 'center', maxWidth: 1500,
        lineHeight: 1.15, opacity: t, transform: `translateY(${(1 - t) * 20}px)` }}>
        VayuMitra keeps its promises, and tells you when it can't
      </div>
      <div style={{ marginTop: 34, fontSize: 28, color: C.grey, opacity: t }}>Team Node Ninjas · SIC Hackathon 2026</div>
    </AbsoluteFill>
  );
}

// ---------- overlays ----------

function Subtitle({ text, from, to }) {
  const frame = useCurrentFrame();
  const parts = text.split(/(?<=[.!?;])\s+/);
  const total = parts.reduce((a, p) => a + p.length, 0);
  let acc = from;
  let current = parts[parts.length - 1];
  for (const p of parts) {
    const len = ((to - from) * p.length) / total;
    if (frame < acc + len) { current = p; break; }
    acc += len;
  }
  return (
    <div style={{ position: 'absolute', left: 140, right: 140, top: 952, height: 116, display: 'flex',
      alignItems: 'center', justifyContent: 'center', textAlign: 'center', fontFamily: FONT, fontSize: 36,
      lineHeight: 1.3, color: 'white' }}>
      {current}
    </div>
  );
}

function SceneLabel({ text }) {
  const frame = useCurrentFrame();
  const s = interpolate(frame, [0, 10, 70, 85], [0, 1, 1, 0], { extrapolateRight: 'clamp' });
  return (
    <div style={{ position: 'absolute', left: BOX.left + 24, top: BOX.top + 22, padding: '10px 22px', borderRadius: 12,
      background: C.teal, color: 'white', fontFamily: FONT, fontSize: 30, fontWeight: 600, opacity: s,
      boxShadow: '0 6px 20px rgba(0,0,0,0.3)' }}>
      {text}
    </div>
  );
}

// ---------- scene ----------

function Scene({ scene, durationF, manifest }) {
  const frame = useCurrentFrame();
  const voice = manifest.voice[scene.id];
  const startS = voice ? Math.min(0.8, voice.seconds * 0.1) : 0.3;
  const endS = voice ? Math.max(startS + 1, voice.seconds - 0.8) : durationF / FPS - 0.3;
  const shots = shotTimes(scene, durationF, startS, endS);
  const step = shots.filter((s) => frame >= s.from).length - 1;
  const shotFrom = shots.map((s) => s.from);
  const cards = { problem: ProblemCard, flow: FlowCard, triptych: TriptychCard, redteam: RedTeamCard,
    hardware: HardwareCard, close: CloseCard };
  const Card = cards[scene.card];
  const fade = interpolate(frame, [0, 8], [0, 1], { extrapolateRight: 'clamp' });

  return (
    <AbsoluteFill style={{ background: C.ink, opacity: fade }}>
      {Card ? <Card step={step} frame={frame} manifest={manifest} shotFrom={shotFrom} /> : (
        <Framed>
          {shots.map(({ shot, i, from, len }) => {
            if (shot.card) return null;
            const prev = shots[i - 1]?.shot;
            const prevRect = prev && (prev.clip === shot.clip && prev.image === shot.image) ? prev.zoom : undefined;
            return (
              <Sequence key={i} from={from} durationInFrames={len} layout="none">
                {shot.clip ? <ClipShot shot={shot} prevRect={prevRect} len={len} />
                  : <ImageShot shot={shot} prevRect={prevRect} />}
              </Sequence>
            );
          })}
        </Framed>
      )}
      {!Card && shots.filter(({ shot }) => shot.card).map(({ shot, i, from, len }) => {
        const ShotCard = cards[shot.card];
        return (
          <Sequence key={`c${i}`} from={from} durationInFrames={len}>
            <AbsoluteFill style={{ background: C.ink }}><ShotCard step={0} frame={frame - from} manifest={manifest} shotFrom={[0]} /></AbsoluteFill>
          </Sequence>
        );
      })}
      {!Card && <SceneLabel text={scene.title} />}
      {shots.map(({ shot, i, from, len, speechFrom }) => (
        <Sequence key={`s${i}`} from={from} durationInFrames={len} layout="none">
          <Subtitle text={shot.say} from={Math.max(0, speechFrom - from)} to={len - (i === shots.length - 1 ? Math.round((durationF / FPS - endS) * FPS) : 0)} />
        </Sequence>
      ))}
      {voice && <Audio src={staticFile(voice.file)} />}
    </AbsoluteFill>
  );
}

export function VayuMitraVideo({ manifest, durations }) {
  let from = 0;
  return (
    <AbsoluteFill style={{ background: C.ink }}>
      {resolveScenes(manifest).map((scene, i) => {
        const d = durations[i];
        const seq = (
          <Sequence key={scene.id} from={from} durationInFrames={d} name={`${scene.id} ${scene.title}`}>
            <Scene scene={scene} durationF={d} manifest={manifest} />
          </Sequence>
        );
        from += d;
        return seq;
      })}
    </AbsoluteFill>
  );
}

export { sceneText };
