"""Checks text contrast on the Copilot pages against WCAG AA, in light AND dark mode.

    docker compose up -d
    python tools/check_contrast.py          (needs Playwright + Microsoft Edge, like video/screens.py)

Every visible piece of text is measured against the colour actually behind it (tints included).
AA: 4.5:1 for normal text, 3:1 for large text (24 px, or bold 18.7 px). Exit code 1 if anything fails.
What is on screen depends on the moment of the demo story, so run it a few times for full coverage.
"""
import sys
import time

from playwright.sync_api import sync_playwright

PAGES = ["http://localhost:1880/copilot/", "http://localhost:1880/copilot/room.html?room=room1",
         "http://localhost:1880/copilot/room.html?room=room2"]

JS = r"""
() => {
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/); if (m) { const p = m[1].split(/[ ,\/]+/).filter(Boolean).map(Number); return [p[0]/255,p[1]/255,p[2]/255,p.length>3?p[3]:1]; }
    const s = c.match(/color\(srgb ([^)]+)\)/); if (s) { const p = s[1].split(/[ \/]+/).filter(Boolean).map(Number); return [p[0],p[1],p[2],p.length>3?p[3]:1]; }
    return null; };
  const lum = ([r,g,b]) => { const f = (v) => v <= 0.04045 ? v/12.92 : Math.pow((v+0.055)/1.055, 2.4); return 0.2126*f(r)+0.7152*f(g)+0.0722*f(b); };
  const bgOf = (el) => { let layers = []; for (let e = el; e; e = e.parentElement) { const c = parse(getComputedStyle(e).backgroundColor); if (c && c[3] > 0) { layers.push(c); if (c[3] >= 1) break; } }
    let out = [1,1,1]; for (const l of layers.reverse()) out = out.map((v,i) => l[i]*l[3] + v*(1-l[3])); return out; };
  const res = [];
  for (const el of document.querySelectorAll('body *')) {
    const own = [...el.childNodes].filter(n => n.nodeType === 3 && n.textContent.trim()).map(n => n.textContent.trim()).join(' ');
    if (!own || el.offsetParent === null) continue;
    const cs = getComputedStyle(el); const fg = parse(cs.color); if (!fg) continue;
    const bg = bgOf(el); const f = fg.slice(0,3).map((v,i) => v*fg[3] + bg[i]*(1-fg[3]));
    const L1 = lum(f), L2 = lum(bg); const ratio = (Math.max(L1,L2)+0.05)/(Math.min(L1,L2)+0.05);
    const size = parseFloat(cs.fontSize), bold = parseInt(cs.fontWeight) >= 700;
    const large = size >= 24 || (bold && size >= 18.66);
    const need = large ? 3 : 4.5;
    if (ratio < need) res.push({ text: own.slice(0,50), cls: el.className, ratio: +ratio.toFixed(2), need, size });
  }
  return res;
}
"""


def main():
    failures = 0
    with sync_playwright() as p:
        b = p.chromium.launch(channel="msedge")
        for scheme in ("light", "dark"):
            for url in PAGES:
                pg = b.new_page(viewport={"width": 1600, "height": 1000}, color_scheme=scheme)
                pg.goto(url)
                time.sleep(8)
                bad = pg.evaluate(JS)
                failures += len(bad)
                print(f"{scheme:5} {url.split('/copilot/')[1] or 'building'}: {len(bad)} below AA")
                for r in {(r["cls"], r["ratio"]): r for r in bad}.values():
                    print(f"      {r['ratio']}:1 (needs {r['need']}) .{r['cls']} \"{r['text']}\"")
                pg.close()
        b.close()
    print("All text passes WCAG AA." if not failures else f"{failures} text elements below WCAG AA.")
    sys.exit(1 if failures else 0)


if __name__ == "__main__":
    main()
