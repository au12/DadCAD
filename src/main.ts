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
import { note } from "./record";
import { host } from "./native/host";
import { blockPageZoom } from "./ui/nozoom";
import { registerSW } from "virtual:pwa-register";

if (host) note("app", `in the ${host.info.platform} app ${host.info.version}, ${host.info.system}`);
blockPageZoom();
const app = new App();
(window as any).dadcad = app; // handy for debugging from the console
// (the sketch solver is plain TypeScript, ready at once: it runs on the UI thread so dragging stays instant)
app.start(document.getElementById("app")!);

// (in the app everything's already on the device, and a new version comes with the app)
if (!host) {
  // (installed on a phone there's no reload button to press: the new version is a tap away in the toast, the File menu
  // and Settings → About)
  const updateSW = registerSW({
    immediate: true,
    onNeedRefresh() { app.updateReady(() => updateSW(true)); },
    onOfflineReady() { app.toast("DadCAD is ready to work offline"); },
  });
}
