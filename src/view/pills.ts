/**
 * The value tags on the model (handle values and the gizmo's X / Y / Z) are placed by whoever owns them, then
 * laid out together once a frame: tags that would overlap are nudged apart, and every tag is kept inside the
 * viewport (below the banner) so it can always be read and tapped.
 */
type Want = { x: number; y: number; pri: number };
const want = new WeakMap<HTMLElement, Want>();

/** where a tag would like its centre to be (px in the viewport), and how firmly it holds that spot */
export function placePill(el: HTMLElement, x: number, y: number, pri = 0): void {
  want.set(el, { x, y, pri });
}

const GAP = 4;
/** what floats over the view (and the move dot, which a tag must never cover) */
const OBSTACLES = [".viewcube", ".view-btns", ".stage > .layers-btn", ".stage > .sel-btn", ".stage > .hist-btns", ".tut-mark > span", ".vp-gizmo .gz-dot .gz-hit", ".gz-axes"];

export function layoutPills(root: HTMLElement): void {
  const els = Array.from(root.querySelectorAll<HTMLElement>(":scope > .vp-pill"));
  const items: { e: HTMLElement; x: number; y: number; w: number; h: number; pri: number }[] = [];
  for (const e of els) {
    const w = want.get(e);
    if (!w || e.style.display === "none" || e.style.visibility === "hidden" || e.dataset.faded === "1") continue;
    items.push({ e, x: w.x, y: w.y, w: e.offsetWidth || 56, h: e.offsetHeight || 28, pri: w.pri });
  }
  if (!items.length) return;
  // overlaps: push the looser tag away along whichever direction frees it soonest
  for (let iter = 0; iter < 10; iter++) {
    let moved = false;
    for (let i = 0; i < items.length; i++) for (let j = i + 1; j < items.length; j++) {
      const a = items[i], b = items[j];
      const ox = (a.w + b.w) / 2 + GAP - Math.abs(a.x - b.x), oy = (a.h + b.h) / 2 + GAP - Math.abs(a.y - b.y);
      if (ox <= 0 || oy <= 0) continue;
      moved = true;
      const [lo, hi] = a.pri < b.pri ? [a, b] : b.pri < a.pri ? [b, a] : [null, null];
      if (oy <= ox) {
        const s = Math.sign(b.y - a.y) || (j % 2 ? 1 : -1);
        if (lo && hi) lo.y += (lo === b ? s : -s) * oy; else { a.y -= (s * oy) / 2; b.y += (s * oy) / 2; }
      } else {
        const s = Math.sign(b.x - a.x) || 1;
        if (lo && hi) lo.x += (lo === b ? s : -s) * ox; else { a.x -= (s * ox) / 2; b.x += (s * ox) / 2; }
      }
    }
    if (!moved) break;
  }
  // inside the viewport, clear of the banner and of the buttons floating over the view (a tag under the view
  // cube can't be tapped)
  const W = root.clientWidth, H = root.clientHeight;
  // (the banner is drawn at the UI size: its height is in its own, zoomed pixels)
  const top = (parseFloat(getComputedStyle(document.body).getPropertyValue("--banner-h")) || 0) * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui")) || 1);
  const rr = root.getBoundingClientRect();
  const obstacles: { l: number; t: number; r: number; b: number }[] = [];
  for (const sel of OBSTACLES) document.querySelectorAll<HTMLElement>(sel).forEach((o) => {
    if (!o.getClientRects().length) return; // not showing (display: none here or further up)
    const r = o.getBoundingClientRect(); if (r.width < 2 || r.height < 2) return;
    obstacles.push({ l: r.left - rr.left - 4, t: r.top - rr.top - 4, r: r.right - rr.left + 4, b: r.bottom - rr.top + 4 });
  });
  const m = 6;
  const clamp = (it: (typeof items)[number]) => {
    it.x = Math.min(Math.max(it.x, it.w / 2 + m), W - it.w / 2 - m);
    it.y = Math.min(Math.max(it.y, top + it.h / 2 + m), H - it.h / 2 - m);
  };
  for (const it of items) {
    clamp(it);
    for (let pass = 0; pass < 3; pass++) {
      const o = obstacles.find((o) => it.x + it.w / 2 > o.l && it.x - it.w / 2 < o.r && it.y + it.h / 2 > o.t && it.y - it.h / 2 < o.b);
      if (!o) break;
      // the shortest way out that stays on screen
      const ways = [
        { x: o.l - it.w / 2, y: it.y }, { x: o.r + it.w / 2, y: it.y },
        { x: it.x, y: o.t - it.h / 2 }, { x: it.x, y: o.b + it.h / 2 },
      ].filter((p) => p.x >= it.w / 2 + m && p.x <= W - it.w / 2 - m && p.y >= top + it.h / 2 + m && p.y <= H - it.h / 2 - m);
      if (!ways.length) break;
      ways.sort((a, b) => Math.hypot(a.x - it.x, a.y - it.y) - Math.hypot(b.x - it.x, b.y - it.y));
      it.x = ways[0].x; it.y = ways[0].y;
    }
    it.e.style.transform = `translate(${it.x.toFixed(1)}px, ${it.y.toFixed(1)}px) translate(-50%, -50%)`;
  }
}
