// A magnifier above the finger while placing or dragging a point on a phone: the finger hides the exact spot it's
// snapping to, so a circle above it shows the view there, three times bigger, centred on where the point will land
// (snap mark and all), with a crosshair. It copies the view as drawn — the viewport keeps its last frame — after the
// frame being drawn now, so it always shows the point where it is.
import type { Vec3 } from "../core/types";
import type { Viewport } from "../view/viewport";
import { h } from "../ui/dom";

const SIZE = 130, ZOOM = 3; // css px across, and magnification

export class Loupe {
  private el: HTMLCanvasElement | null = null;
  private raf = 0;
  private want: { fx: number; fy: number; at: Vec3 } | null = null;
  constructor(private vp: Viewport) {}

  /** show it above a finger at (fx, fy) (client px), magnifying round `at` (a world point) */
  show(fx: number, fy: number, at: Vec3) {
    this.want = { fx, fy, at };
    if (this.raf) return;
    // after the frame being drawn now (the viewport draws in the next animation frame)
    this.raf = requestAnimationFrame(() => { this.raf = requestAnimationFrame(() => { this.raf = 0; this.draw(); }); });
  }
  hide() {
    this.want = null;
    if (this.raf) { cancelAnimationFrame(this.raf); this.raf = 0; }
    this.el?.remove(); this.el = null;
  }
  get shown() { return !!this.el; }

  private draw() {
    const w = this.want; if (!w) return;
    const vp = this.vp, src = vp.canvas, r = vp.el.getBoundingClientRect(), cr = src.getBoundingClientRect();
    if (!cr.width || !cr.height) return;
    if (!this.el) {
      this.el = h("canvas", { class: "sk-loupe", width: String(SIZE * 2), height: String(SIZE * 2), "aria-hidden": "true" }) as HTMLCanvasElement;
      vp.el.append(this.el);
    }
    // up and to the side of the finger (clear of the snap's tag right above it), towards the side with more room;
    // below, near the top edge — kept inside the view
    const fx = w.fx - r.left, fy = w.fy - r.top;
    const side = fx > r.width / 2 ? -1 : 1;
    let x = fx + side * (SIZE / 2 + 56), y = fy - (SIZE / 2 + 84);
    // (no room above: beside the finger, further out; and only then below it)
    if (y - SIZE / 2 < 4) { x = fx + side * (SIZE / 2 + 84); y = Math.max(SIZE / 2 + 4, fy - SIZE / 2); }
    if ((side > 0 ? x + SIZE / 2 > r.width - 4 : x - SIZE / 2 < 4) && fy - (SIZE / 2 + 84) - SIZE / 2 < 4) { x = fx; y = fy + (SIZE / 2 + 60); }
    x = Math.max(SIZE / 2 + 4, Math.min(r.width - SIZE / 2 - 4, x));
    this.el.style.transform = `translate(${(x - SIZE / 2).toFixed(0)}px, ${(y - SIZE / 2).toFixed(0)}px)`;
    // the spot it's centred on, in the canvas's own pixels
    const s = vp.worldToScreen(w.at); // (px from the canvas's top-left)
    const k = src.width / cr.width; // device px per css px
    const half = (SIZE / ZOOM / 2) * k;
    const sx = s[0] * k, sy = s[1] * k;
    const g = this.el.getContext("2d")!;
    const S = 2, c = SIZE; // drawn at 2× for sharp edges; c: the middle, in its pixels
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, SIZE * S, SIZE * S);
    g.save();
    g.beginPath(); g.arc(c, c, c - 2, 0, Math.PI * 2); g.clip();
    const bg = getComputedStyle(vp.el).getPropertyValue("--paper").trim() || "#f4f2ee";
    g.fillStyle = bg; g.fillRect(0, 0, SIZE * S, SIZE * S);
    g.imageSmoothingEnabled = true; g.imageSmoothingQuality = "high";
    try { g.drawImage(src, sx - half, sy - half, half * 2, half * 2, 0, 0, SIZE * S, SIZE * S); } catch { /* (canvas not ready) */ }
    g.restore();
    // crosshair, with a gap so the exact spot stays visible
    const acc = getComputedStyle(vp.el).getPropertyValue("--marigold").trim() || "#f2b33d";
    const gap = 6 * S, len = 22 * S;
    g.lineCap = "round";
    const cross = (color: string, wd: number) => {
      g.strokeStyle = color; g.lineWidth = wd;
      g.beginPath();
      g.moveTo(c - len, c); g.lineTo(c - gap, c); g.moveTo(c + gap, c); g.lineTo(c + len, c);
      g.moveTo(c, c - len); g.lineTo(c, c - gap); g.moveTo(c, c + gap); g.lineTo(c, c + len);
      g.stroke();
    };
    cross("rgba(0,0,0,.45)", 4); cross(acc, 2);
    g.beginPath(); g.arc(c, c, c - 2, 0, Math.PI * 2); g.lineWidth = 3; g.strokeStyle = "#fff"; g.stroke();
  }
}
