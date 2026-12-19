# Demo video

Built in code with [Remotion](https://www.remotion.dev), from real screen recordings of the stack.

| File | What it is |
|---|---|
| `NARRATION.md` | The script, one short recording per scene |
| `storyboard.md` | Scene plan: what is on screen and why |
| `capture.py`, `screens.py`, `building_screens.py` | Record the Copilot pages while a scenario plays (replay mode, real recorded Gemini answers) |
| `remotion/` | The video itself: `src/scenes.js` (scenes + narration), `src/Video.jsx` (layout) |

Make it:

```
python video/capture.py --scenario crowded_meeting --speed 20      # also lpg_leak, clogged_fan (stack running)
# record video/voice/scene01.m4a ... scene11.m4a from NARRATION.md
# (optional) phone clips video/hardware/board.mp4 + gas_test.mp4 switch scene 10 to real footage
cd video/remotion && npm install && npm run render                  # -> out/VayuMitra_demo.mp4
```

Each scene stretches to its voice recording, subtitles follow the speech, and every number on
screen is read from `results/*.json` by `remotion/prepare.js`.
