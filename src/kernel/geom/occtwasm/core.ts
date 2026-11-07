// Low-level plumbing for the occt-wasm backend: the loaded module, typed-array access to its heap, std::vector
// in and out, and shape handles.
//
// occt-wasm's ownership model: every shape lives in one arena inside the kernel, named by a u32 id. Each call that
// makes a shape (a primitive, a boolean, every entry of getSubShapes…) adds an id; nothing is freed until release(id)
// (ids are never reused: a stale id throws "Invalid shape ID", it never names another shape). checkpoint() and
// releaseSince(mark) free everything made after a mark in one call — used here round blocks of temporaries.
// Ids handed to DadCAD are owned by one handle object each (Ow) and released by delete(), by a consuming transform,
// or by a FinalizationRegistry when the handle is collected.
//
// We drive the raw Embind kernel (getRawKernel) rather than the OcctKernel wrapper: the wrapper turns every point
// into {x,y,z} objects and copies through Array.from, and its booleanOp leaks the EvolutionData it gets back.
import { OcctKernel, type OcctRawKernel, type OcctWasmModule } from "occt-wasm";
import type { V3 } from "../api";

export let R: OcctRawKernel = null as unknown as OcctRawKernel;
export let M: OcctWasmModule = null as unknown as OcctWasmModule;
/** the OcctKernel wrapper, kept alive: its own FinalizationRegistry deletes the raw kernel when it's collected */
let owner: OcctKernel | null = null;

export async function initModule(wasm?: string | URL | ArrayBuffer | Uint8Array) {
  if (owner) return;
  owner = await OcctKernel.init(wasm ? { wasm } : undefined);
  R = owner.getRawKernel();
  M = owner.getRawModule();
}

/** the hash bound occt-wasm uses for the face / edge hashes it reports with meshes and wireframes */
export const HMAX = 2147483647;

// ---------------------------------------------------------------- heap views (rebuilt when the memory grows)
let buf: ArrayBuffer | null = null;
let hU32: Uint32Array, hI32: Int32Array, hF32: Float32Array, hF64: Float64Array;
function heap() {
  const b = M.HEAPU32.buffer as ArrayBuffer;
  if (b !== buf) { buf = b; hU32 = new Uint32Array(b); hI32 = new Int32Array(b); hF32 = new Float32Array(b); hF64 = new Float64Array(b); }
}
export const heapF32 = (ptr: number, n: number) => { heap(); return hF32.subarray(ptr >>> 2, (ptr >>> 2) + n); };
export const heapU32 = (ptr: number, n: number) => { heap(); return hU32.subarray(ptr >>> 2, (ptr >>> 2) + n); };
export const heapI32 = (ptr: number, n: number) => { heap(); return hI32.subarray(ptr >>> 2, (ptr >>> 2) + n); };

// ---------------------------------------------------------------- std::vector out (each read deletes the vector)
type Vec = { size(): number; dataPtr(): number; get(i: number): number; delete(): void };
/** a u32 vector (shape ids) as numbers */
export function idsOf(v: Vec): number[] {
  const n = v.size();
  if (!n) { v.delete(); return []; }
  const p = v.dataPtr();
  heap();
  const out = Array.from(hU32.subarray(p >>> 2, (p >>> 2) + n));
  v.delete();
  return out;
}
export function i32Of(v: Vec): Int32Array {
  const n = v.size();
  if (!n) { v.delete(); return new Int32Array(0); }
  const p = v.dataPtr();
  heap();
  const out = hI32.slice(p >>> 2, (p >>> 2) + n);
  v.delete();
  return out;
}
export function f64Of(v: Vec): Float64Array {
  const n = v.size();
  if (!n) { v.delete(); return new Float64Array(0); }
  const p = v.dataPtr();
  heap();
  const out = hF64.slice(p >>> 3, (p >>> 3) + n);
  v.delete();
  return out;
}
/** the first three doubles of a vector (a point or a direction) */
export function v3Of(v: Vec): V3 {
  const p = v.dataPtr();
  heap();
  const i = p >>> 3, out: V3 = [hF64[i], hF64[i + 1], hF64[i + 2]];
  v.delete();
  return out;
}

// ---------------------------------------------------------------- std::vector in (the caller deletes)
export function u32v(a: ArrayLike<number>): any {
  const n = a.length;
  if (n < 8) { const v = new M.VectorUint32(); for (let i = 0; i < n; i++) v.push_back(a[i]); return v; }
  const p = R.allocBytes(n * 4);
  heap();
  hU32.set(a, p >>> 2);
  try { return R.vectorU32FromHeap(p, n); } finally { R.freeBytes(p); }
}
export function f64v(a: ArrayLike<number>): any {
  const n = a.length;
  if (n < 8) { const v = new M.VectorDouble(); for (let i = 0; i < n; i++) v.push_back(a[i]); return v; }
  const p = R.allocBytes(n * 8);
  heap();
  hF64.set(a, p >>> 3);
  try { return R.vectorF64FromHeap(p, n); } finally { R.freeBytes(p); }
}
export function i32v(a: ArrayLike<number>): any {
  const n = a.length;
  if (n < 8) { const v = new M.VectorInt(); for (let i = 0; i < n; i++) v.push_back(a[i]); return v; }
  const p = R.allocBytes(n * 4);
  heap();
  hI32.set(a, p >>> 2);
  try { return R.vectorI32FromHeap(p, n); } finally { R.freeBytes(p); }
}
export const withU32 = <T>(a: ArrayLike<number>, fn: (v: any) => T): T => { const v = u32v(a); try { return fn(v); } finally { v.delete(); } };
export const withF64 = <T>(a: ArrayLike<number>, fn: (v: any) => T): T => { const v = f64v(a); try { return fn(v); } finally { v.delete(); } };

/** run `fn`, then free every shape id made while it ran */
export function scratch<T>(fn: () => T): T {
  const mark = R.checkpoint();
  try { return fn(); } finally { R.releaseSince(mark); }
}
/**
 * run `fn`, which makes one shape to keep (its id is returned) and any number of temporaries along the way: free
 * the temporaries. (Ids only grow, so the ones made after the kept shape go in one call, the ones before one by one.)
 */
export function build(fn: () => number): number {
  const mark = R.checkpoint();
  let id = 0;
  try { id = fn(); } finally {
    // (an id from before the mark is an input handed back: nothing made here is kept then)
    if (!id || id < mark) R.releaseSince(mark);
    else { for (let i = mark; i < id; i++) R.release(i); R.releaseSince(id + 1); }
  }
  return id;
}

// ---------------------------------------------------------------- 3D helpers
export const sub = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
export const dot = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };
/** the X direction OpenCascade's gp_Ax2(P, N) picks when given only a normal */
export function ax2X(n: V3): V3 {
  const [A, B, C] = n, a = Math.abs(A), b = Math.abs(B), c = Math.abs(C);
  let d: V3;
  if (b <= a && b <= c) d = a > c ? [-C, 0, A] : [C, 0, -A];
  else if (a <= b && a <= c) d = b > c ? [0, -C, B] : [0, C, -B];
  else d = a > b ? [-B, A, 0] : [B, -A, 0];
  return unit(d);
}
/** 3x4 row-major matrix taking local (x, y, z) to origin + x·X + y·Y + z·Z */
export const frameMatrix = (o: V3, X: V3, Y: V3, Z: V3) => [X[0], Y[0], Z[0], o[0], X[1], Y[1], Z[1], o[1], X[2], Y[2], Z[2], o[2]];
