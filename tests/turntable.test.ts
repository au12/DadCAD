// Turning the view (src/view/turntable.ts): a turntable about Z that reaches straight overhead and underneath and
// stops there, turns the Top view like any other, never ends up upside down or facing the other way after a quick
// flick, and brings a tilted view level as it goes.
import { check, near } from "./lib";
import { ORBIT_SPEED, UNROLL, orbitStep, tableOf, viewOf, type Table } from "../src/view/turntable";
import type { Vec3 } from "../src/core/types";

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => { const l = Math.hypot(...a); return [a[0] / l, a[1] / l, a[2] / l]; };
const same = (a: Vec3, b: Vec3, tol = 1e-9) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < tol;
const deg = (r: number) => (r * 180) / Math.PI;
/** screen-right of a view: level when its Z part is zero */
const right = (v: { dir: Vec3; up: Vec3 }) => cross(v.up, v.dir);
/** a drag of (dx, dy) pixels in `n` equal steps */
const drag = (t: Table, dx: number, dy: number, n = 1) => { for (let i = 0; i < n; i++) t = orbitStep(t, dx / n, dy / n); return t; };

const HOME: Vec3 = unit([1, -1, 1]), Z: Vec3 = [0, 0, 1];

// ---- angles there and back
{
  const t = tableOf(HOME, Z), v = viewOf(t);
  check("home: 45° round to the front right, 35.3° up, level", near(deg(t.az), -45, 1e-9) && near(deg(t.el), 35.2643897, 1e-6) && near(t.roll, 0, 1e-12), JSON.stringify(t));
  check("home: there and back gives the same view", same(v.dir, HOME) && near(dot(v.up, v.dir), 0, 1e-12) && v.up[2] > 0.8);
  check("a level view's right is level", near(right(v)[2], 0, 1e-12));
  let ok = true;
  for (let i = 0; i < 400; i++) {
    const r = (k: number) => Math.sin(i * 12.9898 + k * 78.233) * 43758.5453 % 1;
    const dir = unit([r(1), r(2), r(3)]); let up = unit([r(4), r(5), r(6)]);
    if (Math.abs(dot(dir, up)) > 0.95 || Math.hypot(dir[0], dir[1]) < 0.01) continue;
    up = unit([up[0] - dir[0] * dot(up, dir), up[1] - dir[1] * dot(up, dir), up[2] - dir[2] * dot(up, dir)]);
    const w = viewOf(tableOf(dir, up));
    if (!same(w.dir, dir, 1e-9) || !same(w.up, up, 1e-9)) ok = false;
  }
  check("any view (rolled too) comes back as it went in", ok);
}

// ---- the Top view turns like any other
{
  const top = tableOf(Z, [0, 1, 0]);
  check("Top (Y up): straight overhead, level, as if come up from the Front", near(deg(top.el), 90, 1e-9) && near(deg(top.az), -90, 1e-9) && top.roll === 0, JSON.stringify(top));
  const spun = viewOf(drag(top, 120, 0, 20));
  check("Top, drag across: still straight down — the view spins about Z", same(spun.dir, Z) && near(spun.up[2], 0, 1e-12) && near(right(spun)[2], 0, 1e-12), JSON.stringify(spun));
  check("…by the drag's angle", near(Math.acos(dot(spun.up, [0, 1, 0])), 120 * ORBIT_SPEED, 1e-9));
  const tipped = viewOf(drag(top, 0, -100, 10));
  check("Top, drag up: tips towards the Front, the world still upright", tipped.dir[1] < -0.3 && near(tipped.dir[0], 0, 1e-9) && tipped.up[2] > 0 && near(right(tipped)[2], 0, 1e-12), JSON.stringify(tipped));
  const stuck = viewOf(drag(top, 0, 200, 10));
  check("Top, drag down: nowhere further to go — it stays put", same(stuck.dir, Z) && same(stuck.up, [0, 1, 0]));
  // (before v0.25 this went on over the top and left the part upside down until Home was pressed)
  const both = viewOf(drag(drag(top, 120, 0, 20), 0, 240, 40));
  check("Top, across then down: never upside down", both.up[2] >= -1e-12 && near(right(both)[2], 0, 1e-12), JSON.stringify(both));
}

// ---- straight overhead and underneath: reached exactly, and no further
{
  const home = tableOf(HOME, Z);
  const slow = viewOf(drag(home, 0, 400, 80)), fast = viewOf(drag(home, 0, 400, 4)), one = viewOf(drag(home, 0, 4000, 1));
  check("dragged down far enough: exactly overhead", same(slow.dir, Z), JSON.stringify(slow.dir));
  check("a quick flick ends where a slow drag does (not over the top, facing the other way)", same(fast.dir, slow.dir) && same(fast.up, slow.up) && same(one.dir, slow.dir) && same(one.up, slow.up), JSON.stringify([fast, one]));
  check("overhead from home: what was behind is up on screen", same(slow.up, unit([-1, 1, 0])));
  const under = viewOf(drag(home, 0, -500, 80));
  check("dragged up far enough: exactly underneath, the same way round", same(under.dir, [0, 0, -1]) && same(under.up, unit([1, -1, 0])), JSON.stringify(under));
  const back = viewOf(drag(drag(home, 0, 400, 80), 0, -(Math.PI / 2 - home.el) / ORBIT_SPEED, 50));
  check("up to the top and back down by as much: home again", same(back.dir, HOME, 1e-9), JSON.stringify(back.dir));
  let level = true, upright = true;
  let t = home;
  for (let i = 0; i < 3000; i++) {
    const a = i * 0.37; t = orbitStep(t, Math.cos(a) * 23 + Math.sin(i * 0.011) * 60, Math.sin(a * 1.7) * 31);
    const v = viewOf(t);
    if (Math.abs(right(v)[2]) > 1e-9) level = false;
    if (v.up[2] < -1e-12) upright = false;
  }
  check("3000 random drags from home: the horizon is always level", level);
  check("…and the world never upside down", upright);
}

// ---- a view that isn't level (straight at a sketch on a tilted face) comes level as the drag goes on
{
  const dir: Vec3 = unit([0.3, -0.8, 0.52]);
  const lev = viewOf({ ...tableOf(dir, Z), roll: 0 });
  const tilt = (r: number) => viewOf({ ...tableOf(dir, Z), roll: r });
  const t0 = tableOf(tilt(0.6).dir, tilt(0.6).up);
  check("a tilted view's roll is read back", near(t0.roll, 0.6, 1e-9), String(t0.roll));
  check("no drag: nothing moves", near(orbitStep(t0, 0, 0).roll, 0.6, 1e-12) && near(orbitStep(t0, 0, 0).az, t0.az, 1e-12));
  const part = drag(t0, 20, 0, 5);
  check("a short drag takes some of the tilt out", near(part.roll, 0.6 - 20 * UNROLL, 1e-9), String(part.roll));
  const done = drag(t0, 60, 0, 30);
  check("a longer one all of it — and it stays out", done.roll === 0 && drag(done, -200, 80, 9).roll === 0);
  check("tilted the other way: out the other way", near(drag({ ...t0, roll: -0.6 }, 20, 0, 5).roll, -(0.6 - 20 * UNROLL), 1e-9));
  // upside down (a sketch whose up points down): comes right way up within about 240 px, never jumping
  let t = { ...t0, roll: Math.PI }, worst = 0, prev = t.roll;
  for (let i = 0; i < 300; i++) { t = orbitStep(t, 1, 0); worst = Math.max(worst, Math.abs(t.roll - prev)); prev = t.roll; }
  check("upside down: level again after about 240 px, a little at a time", t.roll === 0 && worst <= UNROLL + 1e-12, `${t.roll} ${worst}`);
  void lev;
}

// ---- nearly straight down counts as straight down (no wild roll from a hair's tilt)
{
  const t = tableOf(unit([1e-5, 0, 1]), [0, 1, 0]);
  check("a hair off overhead with Y up: overhead, level", near(deg(t.el), 90, 1e-9) && t.roll === 0 && near(deg(t.az), -90, 1e-6), JSON.stringify(t));
  const noUp = tableOf(Z, Z);
  check("overhead with no usable up: Y up, as the Top view", near(deg(noUp.az), -90, 1e-9));
}
