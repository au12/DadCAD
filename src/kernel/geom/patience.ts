// How hard to try. When the kernel refuses something, or gives a wrong answer, it's asked another way (geom/wasmlib's
// `boolean`, kernel/blend.ts): that's worth seconds for a step somebody made. Mesh import works out what a file was made
// of by trying hundreds of things to see which will do: there, no is as good an answer.

let patient = true, left = Infinity;
/** is what's refused asked for another way? */
export const isPatient = () => patient && left > 0;
/** so much work done: counted (never timed, so a phone gives the same part as a desktop) in faces gone over */
export const worked = (faces: number) => { left -= faces; };
/**
 * `f` with so much work in it before no is taken for an answer. Beside a tapped hole each try takes seconds, and a round that
 * runs into the thread was tried a hundred and more ways: four minutes to say it doesn't go on.
 */
export function withPatience<T>(faces: number, f: () => T): T {
  const was = left; left = faces;
  try { return f(); } finally { left = was; }
}
/** `f` (which may be async) taking the first no for an answer */
export function hasty<T>(f: () => T): T {
  const was = patient, back = () => { patient = was; };
  patient = false;
  let r: T;
  try { r = f(); } catch (e) { back(); throw e; }
  if (r instanceof Promise) return r.finally(back) as T;
  back();
  return r;
}
