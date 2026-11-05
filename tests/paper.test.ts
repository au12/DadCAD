// Photo underlay: finding the paper in a photo, and the lens bulge from its edges
import { check } from "./lib";
import { cornersFromSides, distort, edgePoints, findPaper, fitLens, type Gray, type Lens } from "../src/sketcher/paper";
import type { V2 } from "../src/core/types";

/** a photo of a sheet: a bright quad on a darker, noisy table, bent by a lens with bulge k */
function photo(w: number, h: number, quad: V2[], k: number, bright = true): { g: Gray; lens: Lens } {
  const lens: Lens = { k, c: [w / 2, h / 2], R: Math.hypot(w, h) / 2 };
  const v = new Float32Array(w * h);
  let seed = 7; const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
  const inside = (p: V2) => { for (let i = 0; i < 4; i++) { const a = quad[i], b = quad[(i + 1) % 4]; if ((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]) < 0) return false; } return true; };
  // supersampled 3×3 for soft, true edges
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let n = 0;
    for (let sy = 0; sy < 3; sy++) for (let sx = 0; sx < 3; sx++) {
      const pd: V2 = [x + (sx + 0.5) / 3, y + (sy + 0.5) / 3];
      // where this pixel of the bent picture really looks: undistort it
      const dx = (pd[0] - lens.c[0]) / lens.R, dy = (pd[1] - lens.c[1]) / lens.R, f = 1 / (1 + k * (dx * dx + dy * dy));
      if (inside([lens.c[0] + dx * f * lens.R, lens.c[1] + dy * f * lens.R])) n++;
    }
    const paper = n / 9;
    v[y * w + x] = (bright ? 70 + 150 * paper : 210 - 140 * paper) + (rnd() - 0.5) * 18;
  }
  return { g: { w, h, v }, lens };
}
const near = (a: V2, b: V2) => Math.hypot(a[0] - b[0], a[1] - b[1]);
// counter-clockwise in image coordinates (y down) the way findPaper reports isn't fixed: match each to the nearest
const worst = (found: V2[], truth: V2[]) => Math.max(...truth.map((t) => Math.min(...found.map((f) => near(f, t)))));

const W = 640, H = 480;
// a Letter sheet seen at an angle (corners in undistorted pixels, going round)
const quad: V2[] = [[150, 90], [500, 110], [560, 400], [100, 380]];
{
  const { g } = photo(W, H, quad, 0);
  const c = findPaper(g);
  check("finds a sheet's corners", !!c && worst(c, quad) < 1.5, JSON.stringify(c));
  const lens = fitLens(edgePoints(g, c ?? quad), W, H);
  check("a straight-edged sheet means no lens bulge", lens.k === 0, String(lens.k));
}
{
  const { g, lens } = photo(W, H, quad, -0.12);
  const seen = quad.map((p) => distort(p, lens));
  const c = findPaper(g);
  check("finds the corners of a sheet bent by the lens (near enough to fine-tune)", !!c && worst(c, seen) < 6, JSON.stringify(c) + " vs " + JSON.stringify(seen));
  const sides = edgePoints(g, c ?? seen);
  const fit = fitLens(sides, W, H);
  check("measures the lens bulge from the bowed edges", Math.abs(fit.k - -0.12) < 0.025, String(fit.k));
  const flat = cornersFromSides(sides, fit, c ?? seen);
  check("straightened corners land where the sheet really is", worst(flat, quad) < 2, JSON.stringify(flat));
}
{
  // a dark card on a white table
  const card: V2[] = [[220, 150], [430, 160], [420, 300], [230, 310]];
  const { g } = photo(W, H, card, 0, false);
  const c = findPaper(g);
  check("finds a dark card on a light table", !!c && worst(c, card) < 1.5, JSON.stringify(c));
}
