// The mesh import's review picture: the mesh as it came in, each part shaded by what it came back as — a step
// (marigold), a real face of the solid (light), or flat facets (teal) — and the spots the rebuilt part misses marked
// red. Drag to turn it, pinch or scroll to zoom. A small renderer of its own: the main view stays as it was.
import * as THREE from "three";
import type { MeshView } from "../mesh2solid/pipeline";

export interface Preview { el: HTMLElement; show(v: MeshView | null): void; dispose(): void }

const css = (name: string, fallback: string) => getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback;

export function meshPreview(): Preview {
  const el = document.createElement("div");
  el.className = "m2s-preview";
  const canvas = document.createElement("canvas");
  el.append(canvas);
  let renderer: THREE.WebGLRenderer | null = null;
  try { renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true }); } catch { el.classList.add("off"); }
  const scene = new THREE.Scene();
  const cam = new THREE.PerspectiveCamera(30, 1, 0.1, 1e6);
  scene.add(new THREE.HemisphereLight(0xffffff, 0xb4bac0, 2.2));
  scene.add(new THREE.AmbientLight(0xffffff, 0.6));
  const key = new THREE.DirectionalLight(0xffffff, 1.4);
  scene.add(key);
  const group = new THREE.Group();
  scene.add(group);
  let radius = 1, dist = 3, yaw = -0.6, pitch = 0.55;
  const center = new THREE.Vector3();

  const draw = () => {
    if (!renderer) return;
    const w = el.clientWidth || 300, hgt = el.clientHeight || 220;
    renderer.setPixelRatio(Math.min(2, window.devicePixelRatio || 1));
    renderer.setSize(w, hgt, false);
    cam.aspect = w / hgt; cam.updateProjectionMatrix();
    const dir = new THREE.Vector3(Math.cos(pitch) * Math.cos(yaw), Math.cos(pitch) * Math.sin(yaw), Math.sin(pitch));
    cam.up.set(0, 0, 1);
    cam.position.copy(center).addScaledVector(dir, dist * radius);
    cam.lookAt(center);
    key.position.copy(cam.position).add(new THREE.Vector3(radius, radius, radius * 2));
    renderer.render(scene, cam);
  };

  // turn by dragging, zoom with the wheel or two fingers
  const pts = new Map<number, { x: number; y: number }>();
  let pinch = 0;
  canvas.addEventListener("pointerdown", (e) => { canvas.setPointerCapture(e.pointerId); pts.set(e.pointerId, { x: e.clientX, y: e.clientY }); });
  canvas.addEventListener("pointermove", (e) => {
    const p = pts.get(e.pointerId); if (!p) return;
    if (pts.size === 1) {
      yaw -= (e.clientX - p.x) * 0.01;
      pitch = Math.max(-1.5, Math.min(1.5, pitch + (e.clientY - p.y) * 0.01));
    }
    pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pts.size === 2) {
      const [a, b] = [...pts.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (pinch) dist = Math.max(1.2, Math.min(12, dist * pinch / d));
      pinch = d;
    }
    draw();
  });
  const up = (e: PointerEvent) => { pts.delete(e.pointerId); if (pts.size < 2) pinch = 0; };
  canvas.addEventListener("pointerup", up); canvas.addEventListener("pointercancel", up);
  canvas.addEventListener("wheel", (e) => { e.preventDefault(); dist = Math.max(1.2, Math.min(12, dist * Math.exp(e.deltaY * 0.001))); draw(); }, { passive: false });
  const ro = new ResizeObserver(() => draw());
  ro.observe(el);

  return {
    el,
    show(v) {
      for (const c of [...group.children]) { group.remove(c); (c as any).geometry?.dispose(); (c as any).material?.dispose(); }
      if (!v || !renderer) { draw(); return; }
      const colours = [new THREE.Color(css("--surface", "#ffffff")).lerp(new THREE.Color(css("--line", "#d3d9d6")), 0.6), new THREE.Color(css("--marigold", "#f2b33d")), new THREE.Color(css("--teal", "#2e8c86"))];
      const nt = v.F.length / 3;
      const pos = new Float32Array(nt * 9), col = new Float32Array(nt * 9);
      for (let t = 0; t < nt; t++) {
        const c = colours[v.role[t]] ?? colours[0];
        for (let j = 0; j < 3; j++) {
          const i = v.F[3 * t + j];
          pos.set([v.V[3 * i], v.V[3 * i + 1], v.V[3 * i + 2]], 9 * t + 3 * j);
          col.set([c.r, c.g, c.b], 9 * t + 3 * j);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute("position", new THREE.BufferAttribute(pos, 3));
      g.setAttribute("color", new THREE.BufferAttribute(col, 3));
      g.computeVertexNormals();
      g.computeBoundingSphere();
      group.add(new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.75, metalness: 0, flatShading: true, side: THREE.DoubleSide })));
      if (v.off.length) {
        const op = new Float32Array(v.off.length * 3);
        v.off.forEach((i, k) => op.set([v.V[3 * i], v.V[3 * i + 1], v.V[3 * i + 2]], 3 * k));
        const og = new THREE.BufferGeometry(); og.setAttribute("position", new THREE.BufferAttribute(op, 3));
        const pm = new THREE.PointsMaterial({ color: new THREE.Color(css("--red", "#c8473f")), size: 7, sizeAttenuation: false, depthTest: false });
        const points = new THREE.Points(og, pm); points.renderOrder = 2;
        group.add(points);
      }
      const s = g.boundingSphere!;
      center.copy(s.center); radius = s.radius || 1; dist = 3.2;
      cam.near = radius * 0.01; cam.far = radius * 100;
      draw();
    },
    dispose() { ro.disconnect(); for (const c of [...group.children]) { (c as any).geometry?.dispose(); (c as any).material?.dispose(); } renderer?.dispose(); },
  };
}
