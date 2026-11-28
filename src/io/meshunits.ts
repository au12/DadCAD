// What units a mesh file is in. STL and OBJ don't say, so the likeliest reading is taken from its size, as the slicers
// do, and the others are offered with the size each would give. Shared by the app and the tests (no DOM).
import { readTriangles } from "../mesh2solid/mesh";

export interface UnitChoice { label: string; note?: string; scale: number }

/**
 * Mesh files (STL, OBJ) carry no units: the likely ones from the size. Read as millimetres unless that makes it
 * microscopic — the slicers' reading (Bambu Studio, OrcaSlicer): inches only when it holds less than a 2 mm cube
 * (8 mm³), so a 2 × 1 × 0.25 bracket is inches but a 5 mm watch pusher stays 5 mm (anything under 8 mm across was
 * taken for inches before v0.24, and came in 25.4 times too big); metres when it's under a millimetre across.
 * `volume`: what it holds, as read (mm³ if it's millimetres); without it, its box stands in.
 */
export function meshUnitChoices(maxDim: number, volume?: number): { choices: UnitChoice[]; pick: number } {
  const choices: UnitChoice[] = [
    { label: "Millimetres", note: "most 3D-printing files", scale: 1 },
    { label: "Inches", scale: 25.4 },
    { label: "Centimetres", scale: 10 },
    { label: "Metres", note: "some scans and CAD exports", scale: 1000 },
  ];
  const v = volume != null && Number.isFinite(volume) && volume > 0 ? volume : maxDim ** 3;
  const pick = maxDim < 1 ? 3 : v < 8 ? 1 : 0;
  return { choices, pick };
}

/** triangles as a binary STL, scaled by k */
export function soupToSTL(soup: Float64Array, k: number): Uint8Array {
  const n = soup.length / 9, buf = new ArrayBuffer(84 + 50 * n), dv = new DataView(buf);
  dv.setUint32(80, n, true);
  for (let t = 0; t < n; t++) for (let q = 0; q < 9; q++) dv.setFloat32(84 + 50 * t + 12 + 4 * q, soup[9 * t + q] * k, true);
  return new Uint8Array(buf);
}

/**
 * An STL or OBJ as the app reads it: its size as read, the unit choices and the likeliest one, and the file at any of
 * them (`bytes(scale)`: an STL; at scale 1 an STL is the file itself). Throws if it can't be read; `soup` is empty when
 * it has no triangles.
 */
export function meshAsRead(buf: Uint8Array, name: string) {
  const soup = readTriangles(buf, name);
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < soup.length; i++) { const a = i % 3; if (soup[i] < lo[a]) lo[a] = soup[i]; if (soup[i] > hi[a]) hi[a] = soup[i]; }
  const dims = [0, 1, 2].map((a) => hi[a] - lo[a]);
  // (what it holds, as read: the sum of each triangle's cone to the origin)
  let vol = 0;
  for (let i = 0; i + 8 < soup.length; i += 9) vol += soup[i] * (soup[i + 4] * soup[i + 8] - soup[i + 5] * soup[i + 7]) - soup[i + 1] * (soup[i + 3] * soup[i + 8] - soup[i + 5] * soup[i + 6]) + soup[i + 2] * (soup[i + 3] * soup[i + 7] - soup[i + 4] * soup[i + 6]);
  const { choices, pick } = meshUnitChoices(Math.max(...dims), Math.abs(vol) / 6);
  const obj = /\.obj$/i.test(name);
  const bytes = (k: number): Uint8Array => (k === 1 && !obj ? buf : soupToSTL(soup, k));
  return { soup, dims, choices, pick, bytes };
}
