import React from 'react';
import { Composition, staticFile } from 'remotion';
import { VayuMitraVideo } from './Video';
import { resolveScenes, FPS, PAD_S, defaultSeconds } from './scenes';

// Each scene lasts as long as its voice recording (+ a short pause), or an estimate from its
// text if that scene has not been recorded yet. prepare.js measured the recordings into manifest.json.
async function calculateMetadata() {
  const manifest = await (await fetch(staticFile('manifest.json'))).json();
  const durations = resolveScenes(manifest).map((s) => {
    const v = manifest.voice[s.id];
    return Math.round((v ? v.seconds + PAD_S : defaultSeconds(s)) * FPS);
  });
  return {
    durationInFrames: durations.reduce((a, b) => a + b, 0),
    props: { manifest, durations },
  };
}

export function Root() {
  return (
    <Composition id="VayuMitra" component={VayuMitraVideo} width={1920} height={1080} fps={FPS}
      durationInFrames={FPS * 180} defaultProps={{ manifest: null, durations: [] }}
      calculateMetadata={calculateMetadata} />
  );
}
