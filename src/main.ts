import "@fontsource/geist-sans/400.css";
import "@fontsource/geist-sans/500.css";
import "@fontsource/geist-sans/600.css";
import "@fontsource/geist-sans/700.css";
import "@fontsource/geist-sans/800.css";
import "@fontsource/geist-mono/400.css";
import "@fontsource/geist-mono/500.css";
import "@fontsource/geist-mono/600.css";
import "./ui/icons3d.css";
import "./styles.css";
import { App } from "./app";
import { blockPageZoom } from "./ui/nozoom";
import { registerSW } from "virtual:pwa-register";

blockPageZoom();
const app = new App();
(window as any).dadcad = app; // handy for debugging from the console
// (the sketch solver is plain TypeScript, ready at once: it runs on the UI thread so dragging stays instant)
app.start(document.getElementById("app")!);

registerSW({
  immediate: true,
  onNeedRefresh() { app.toast("A new version of DadCAD is ready — reload to update"); },
  onOfflineReady() { app.toast("DadCAD is ready to work offline"); },
});
