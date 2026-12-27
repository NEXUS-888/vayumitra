"""The extra Test Lab situations (node-red/public/lab-logic.js) cause exactly what the page promises.

Real edge code -> real correlation rules (Node), on a fake clock.
"""
import json
import shutil
import subprocess
from pathlib import Path

import pytest

from edge.config import TOPICS
from test_run_lab import lab

ROOT = Path(__file__).resolve().parents[2]
if not shutil.which("node"):
    pytest.skip("needs Node.js", allow_module_level=True)


def node(script, data=None):
    out = subprocess.run(["node", "-e", script], input=json.dumps(data), capture_output=True, text=True,
                         encoding="utf-8", cwd=ROOT, check=True)
    return json.loads(out.stdout)


EXTRAS = node("console.log(JSON.stringify(require('./node-red/public/lab-logic').EXTRAS))")
RULES_JS = """
const { createEngine } = require('./node-red/lib/correlate');
const e = createEngine(); const seen = new Set();
for (const [topic, p] of JSON.parse(require('fs').readFileSync(0, 'utf8')))
  for (const m of e.onMessage(topic, p)) if (m.payload.state === 'started') seen.add(m.payload.type);
console.log(JSON.stringify([...seen].sort()));
"""


@pytest.mark.parametrize("extra", EXTRAS, ids=[e["id"] for e in EXTRAS])
def test_extra_situation_causes_what_the_page_says(extra):
    link = lab([(30, extra["order"])], minutes=extra["minutes"])
    kinds = [TOPICS[k] for k in ("features", "safety", "camera_snapshot")]
    seen = set(node(RULES_JS, [m for m in link.sent if m[0] in kinds]))
    want = extra["expected"]
    assert set(want["events"]) <= seen <= set(want["events"]) | set(want["allowed_events"])
    assert any(s["alarm"] for s in link.of("safety")) is want["alarm"]
