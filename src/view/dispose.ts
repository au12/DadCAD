// Letting go of what was drawn. three.js keeps a little on the graphics card for every shape it has ever been shown
// (and more in its own books) until the shape is disposed of — taking it out of the scene isn't enough. A sketch
// redraws its preview on every move of the pointer and a tool redraws the sketches on every step of a drag: left
// undisposed, that grows for as long as the page is open, and a phone's browser ends up throwing the page away.
import * as THREE from "three";

/**
 * free an object's (and its children's) geometry: the part that sits on the graphics card. Materials are left to the
 * garbage collector on purpose: disposing of the last material of a kind makes three.js throw its compiled shader away,
 * and a view redrawn on every move would compile it again each time (13 ms a redraw, measured). The shaders kept this
 * way are one per kind of material, however many shapes were drawn. Textures are left alone too: they're shared.
 */
export function disposeObject(o: THREE.Object3D) {
  o.traverse((x: any) => { x.geometry?.dispose?.(); });
}
/** take everything out of a group and free it */
export function emptyGroup(g: THREE.Object3D) {
  for (const c of [...g.children]) { g.remove(c); disposeObject(c); }
}
/** a group that owns what's put in it: `clear()` frees its contents as well as removing them */
export class OwnGroup extends THREE.Group {
  override clear(): this { emptyGroup(this); return this; }
}
