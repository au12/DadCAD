/**
 * The value tags on the model (handle values and the gizmo's X / Y / Z) are placed by whoever owns them, then
 * laid out together once a frame: each tag goes to the nearest spot to where it wants to be that's clear of the
 * other tags, of every arrow and dot on the model (but its own arrow), and of the buttons floating over the view —
 * kept inside the viewport, below the banner, so it can always be read and tapped.
 */
import { chromeFeet, overlap, type ControlRoom, type Foot } from "./controls";

type Want = { x: number; y: number; pri: number };
const want = new WeakMap<HTMLElement, Want>();
/** where each tag ended up last frame, relative to where it wanted to be (it stays there while that's clear) */
const lastOff = new WeakMap<HTMLElement, [number, number]>();

/** where a tag would like its centre to be (px in the viewport), and how firmly it holds that spot */
export function placePill(el: HTMLElement, x: number, y: number, pri = 0): void {
  want.set(el, { x, y, pri });
}

const GAP = 4;

export function layoutPills(root: HTMLElement, room?: ControlRoom): void {
  const els = Array.from(root.querySelectorAll<HTMLElement>(":scope > .vp-pill"));
  const items: { e: HTMLElement; x: number; y: number; w: number; h: number; pri: number }[] = [];
  for (const e of els) {
    const w = want.get(e);
    if (!w || e.style.display === "none" || e.style.visibility === "hidden" || e.dataset.faded === "1") continue;
    items.push({ e, x: w.x, y: w.y, w: e.offsetWidth || 56, h: e.offsetHeight || 28, pri: w.pri });
  }
  if (!items.length) return;
  const W = root.clientWidth, H = root.clientHeight;
  // (the banner is drawn at the UI size: its height is in its own, zoomed pixels)
  const top = (parseFloat(getComputedStyle(document.body).getPropertyValue("--banner-h")) || 0) * (parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--ui")) || 1);
  const blocks: Foot[] = room?.chrome.length ? room.chrome : chromeFeet(root);
  // the arrows and dots on the model (a tag may sit against its own arrow, never on another control)
  const feet = room?.feet.filter((f) => f.k !== "rect") ?? [];
  const m = 6;
  const inside = (x: number, y: number, w: number, h: number) => x - w / 2 >= m && x + w / 2 <= W - m && y - h / 2 >= top + m && y + h / 2 <= H - m;
  // firmest first (the one being typed into, then the move control's, then the sizes'), each to the nearest clear spot
  items.sort((a, b) => b.pri - a.pri);
  const done: Foot[] = [];
  for (const it of items) {
    const own = it.e.dataset.owner ?? "";
    const box = (x: number, y: number): Foot => ({ k: "rect", l: x - it.w / 2, t: y - it.h / 2, r: x + it.w / 2, b: y + it.h / 2, owner: "tag" });
    const clear = (x: number, y: number) => {
      if (!inside(x, y, it.w, it.h)) return false;
      const b = box(x, y);
      // (against its own arrow it may sit close, but never on top of it: only the arrow's drawn width counts there)
      for (const f of feet) if (overlap(b, f.owner !== own ? f : f.k === "circle" ? { ...f, r: Math.min(f.r, 12) } : f.k === "cap" ? { ...f, r: Math.min(f.r, 9) } : f, 2) > 0) return false;
      for (const f of blocks) if (overlap(b, f) > 0) return false;
      for (const f of done) if (overlap(b, f, GAP) > 0) return false;
      return true;
    };
    const lo = lastOff.get(it.e) ?? [0, 0];
    let spot: [number, number] | null = null;
    if (clear(it.x, it.y)) spot = [it.x, it.y];
    else if ((lo[0] || lo[1]) && clear(it.x + lo[0], it.y + lo[1])) spot = [it.x + lo[0], it.y + lo[1]];
    else {
      // rings round where it wants to be, nearest first; up and down are tried before sideways (tags are wide)
      search: for (let r = 8; r <= 160; r += 8) {
        const n = Math.max(8, Math.round(r / 6));
        for (let i = 0; i < n; i++) {
          const t = (i / n) * Math.PI * 2;
          const x = it.x + Math.sin(t) * r * 1.6, y = it.y - Math.cos(t) * r;
          if (clear(x, y)) { spot = [x, y]; break search; }
        }
      }
    }
    // nowhere clear: just keep it on the screen
    if (!spot) spot = [Math.min(Math.max(it.x, it.w / 2 + m), W - it.w / 2 - m), Math.min(Math.max(it.y, top + it.h / 2 + m), H - it.h / 2 - m)];
    lastOff.set(it.e, [spot[0] - it.x, spot[1] - it.y]);
    done.push(box(spot[0], spot[1]));
    it.e.style.transform = `translate(${spot[0].toFixed(1)}px, ${spot[1].toFixed(1)}px) translate(-50%, -50%)`;
  }
}
