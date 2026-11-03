// DadCAD is an app, not a page: the page itself never zooms — not by pinching (fingers or a trackpad), double-tapping,
// Ctrl/⌘ + the mouse wheel, or Ctrl/⌘ with + − 0. The 3D view still zooms, with its own pinch and wheel handling.
// (The viewport meta tag and `touch-action` on the page do most of this; these cover what browsers ignore them for.)
export function blockPageZoom(): void {
  // Ctrl/⌘ + wheel, and a trackpad pinch (which arrives as one): the 3D view handles its own on the canvas first
  window.addEventListener("wheel", (e) => { if (e.ctrlKey || e.metaKey) e.preventDefault(); }, { passive: false });
  // Safari's pinch — a trackpad on a Mac, or fingers on an iPhone / iPad (iOS ignores user-scalable=no)
  for (const t of ["gesturestart", "gesturechange", "gestureend"]) document.addEventListener(t, (e) => e.preventDefault(), { passive: false });
  // iOS again: a pinch that's already under way reports its scale on the touches
  document.addEventListener("touchmove", (e) => { const s = (e as TouchEvent & { scale?: number }).scale; if (e.touches.length > 1 && s !== undefined && s !== 1) e.preventDefault(); }, { passive: false });
  // Ctrl/⌘ with + − = 0 (the browser's zoom keys)
  window.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && ["+", "-", "=", "_", "0"].includes(e.key)) e.preventDefault(); }, true);
}
