// Graphite: Inter for the interface, JetBrains Mono for values (bundled, so they work offline)
import "@fontsource/inter/latin-400.css";
import "@fontsource/inter/latin-500.css";
import "@fontsource/inter/latin-600.css";
import "@fontsource/inter/latin-700.css";
import "@fontsource/jetbrains-mono/latin-400.css";
import "@fontsource/jetbrains-mono/latin-500.css";
import "./ui/icons3d.css";
import "./styles.css";
import { App } from "./app";
import { blockPageZoom } from "./ui/nozoom";
import { registerSW } from "virtual:pwa-register";
import { initSolver } from "./core/solver";
import gcsWasm from "@salusoft89/planegcs/dist/planegcs_dist/planegcs.wasm?url";

blockPageZoom();
const app = new App();
(window as any).dadcad = app; // handy for debugging from the console
// the sketch solver also runs on the UI thread so dragging stays instant
initSolver(gcsWasm).catch((e) => console.error("solver init failed", e)).finally(() => app.start(document.getElementById("app")!));

registerSW({
  immediate: true,
  onNeedRefresh() { app.toast("A new version of DadCAD is ready — reload to update"); },
  onOfflineReady() { app.toast("DadCAD is ready to work offline"); },
});
