// The screens as they run inside the phone apps: the bridge (src/native/host.ts) with the phone's side played by this test, and a
// real server behind it. By itself, then connected with a password, a part sent up, files out and in, the storage cleared and
// brought back, signed out. (The phone's own side is tested in apps/android and apps/ios.)
// Usage: node tests/apps.mjs [url]     (a running build; the server to connect to is started here)
import { chromium } from "playwright";
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { strFromU8, unzipSync } from "fflate";
const url = process.argv[2] || "http://localhost:3000/", PORT = 4400 + Math.floor(Math.random() * 400), data = mkdtempSync(join(tmpdir(), "dadcad-apps-"));
const srv = spawn(process.execPath, ["server/server.mjs"], { env: { ...process.env, PORT: String(PORT), DATA_DIR: data, BASIC_AUTH_USER: "adam", BASIC_AUTH_PASS: "secret" }, stdio: "ignore" });
// (the whole browser, not Playwright's cut-down headless one: that one goes down with any read outside a WebAssembly memory, which is how the kernel falls here)
const browser = await chromium.launch({ ...(process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: "chromium" }), args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0; const step = async (name, f) => { try { await f(); console.log("  ok   " + name); } catch (e) { failed++; console.log(`  FAIL ${name}: ${e.message.split("\n")[0]}`); } };
const ok = (v, what) => { if (!v) throw new Error(what); };

const phone = { link: null, parts: new Map(), files: [], writing: new Map(), opened: [], awake: [], logs: [], n: 0 };
const base = `http://127.0.0.1:${PORT}/`;
async function answer(name, a) {
  const ask = (path, o = {}) => fetch(base + "api/" + path, { ...o, headers: { "X-DadCAD-App": "1", ...(o.headers ?? {}) } });
  switch (name) {
    case "http": { if (!phone.link) throw new Error("no server"); const r = await ask(a.path, { method: a.method, body: a.body ?? undefined, headers: { ...a.headers, Authorization: `Bearer ${phone.link.token}` } }); return { status: r.status, body: await r.text() }; }
    case "connect": {
      const r = await ask("devices", { method: "POST", body: JSON.stringify({ name: "Test phone" }), headers: a.user ? { Authorization: "Basic " + Buffer.from(`${a.user}:${a.password}`).toString("base64") } : {} });
      if (r.status === 401) throw new Error("password"); phone.link = await r.json(); return { url: base, name: "127.0.0.1", device: phone.link.id };
    }
    case "disconnect": await ask("devices/me", { method: "DELETE", headers: { Authorization: `Bearer ${phone.link.token}` } }); phone.link = null; return null;
    case "keep": phone.parts.set(a.id, a.json); return null;
    case "drop": phone.parts.delete(a.id); return null;
    case "kept": return [...phone.parts.keys()].reverse();
    case "keptOne": return phone.parts.get(a.id);
    case "fileBegin": { const id = `f${++phone.n}`; phone.writing.set(id, { name: a.name, type: a.type, data: [] }); return id; }
    case "filePart": phone.writing.get(a.id).data.push(Buffer.from(a.data, "base64")); return null;
    case "fileEnd": { const f = phone.writing.get(a.id); phone.files.push({ ...f, how: a.how, data: Buffer.concat(f.data) }); return true; }
    case "opened": return phone.opened.splice(0);
    case "awake": phone.awake.push(a.on); return null;
    case "bars": case "copy": case "shareText": phone.logs.push([name, a]); return null;
    case "log": return null;
    case "record": return { lines: "2026-01-01T00:00:00.000Z start 0.0.0\n", crash: null, state: { kept: phone.parts.size } };
    default: throw new Error("Unknown: " + name);
  }
}
const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
await ctx.exposeFunction("__phone", async (m) => { const { id, name, args } = JSON.parse(m); try { return JSON.stringify({ id, value: await answer(name, args) ?? null }); } catch (e) { return JSON.stringify({ id, error: e.message }); } });
await ctx.addInitScript(() => {
  if (location.protocol === "about:") return;
  // (an iPhone's keyboard lies over the page: the page stays as tall as it was, and only visualViewport says what's left — window.__left here)
  const real = window.visualViewport, seen = new EventTarget(); for (const k of ["width", "height", "offsetTop", "offsetLeft", "pageTop", "pageLeft", "scale"]) Object.defineProperty(seen, k, { get: () => (k === "height" && window.__left) || real[k] });
  for (const k of ["resize", "scroll"]) real.addEventListener(k, () => seen.dispatchEvent(new Event(k))); Object.defineProperty(window, "visualViewport", { value: seen, configurable: true });
  window.__DADCAD_HOST__ = { platform: "android", version: "0.0.0", device: "Test", system: "Android", server: JSON.parse(localStorage.getItem("srv") ?? "null") };
  window.DadCADHost = { onmessage: null, postMessage(m) { window.__phone(m).then((a) => this.onmessage?.({ data: a })); } };
});
// (the page itself must never ask a server: everything goes through the phone)
const asked = []; await ctx.route("**/api/**", (r) => { asked.push(r.request().url()); return r.abort(); });
const page = await ctx.newPage(); const errors = []; page.on("pageerror", (e) => errors.push(e.message)); page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
const up = async () => { await page.waitForFunction(() => window.dadcad?.kernel && !document.querySelector(".splash"), null, { timeout: 120000 }); await idle(400); };
const idle = async (ms = 250) => { await page.waitForTimeout(ms); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 120000 }); };
const until = async (what, f) => { for (let k = 0; k < 80; k++) { if (await f()) return; await page.waitForTimeout(100); } throw new Error(what); };
const settings = async () => { await page.evaluate(() => window.dadcad.settingsDialog()); await page.evaluate(() => [...document.querySelectorAll(".set-tab")].find((b) => b.textContent === "Server").click()); };
const text = () => page.evaluate(() => document.querySelector(".modal")?.innerText.replace(/\s+/g, " ") ?? "");
const press = (label) => page.evaluate((l) => { const b = [...document.querySelectorAll(".modal button")].find((x) => x.textContent.trim() === l); if (!b) throw new Error("no button " + l); b.click(); }, label);
const onServer = async () => (await fetch(base + "api/projects", { headers: { Authorization: "Basic " + Buffer.from("adam:secret").toString("base64") } })).json();
await page.goto(url); await up();

await step("by itself: starts with no server and says nothing of one", async () => {
  ok(await page.evaluate(() => getComputedStyle(document.querySelector(".sync")).display === "none"), "the server's sign shows");
  ok(!(await page.evaluate(() => navigator.serviceWorker?.controller)), "a service worker runs");
  await settings(); ok(/DadCAD works by itself/.test(await text()), await text());
});
await step("a part is kept among the app's own files as well", async () => {
  await page.evaluate(async () => { const a = window.dadcad; a.closeModal(); await a.newProject(); a.doc.name = "Spacer"; a.doc.features.push({ id: "b", name: "b", type: "primitive", shape: "box", params: { width: "40", depth: "30", height: "20" }, plane: { origin: [0, 0, 0], normal: [0, 0, 1], xDir: [1, 0, 0] }, offset: ["0", "0", "0"], rotate: "0", centered: false, op: "new", targets: [] }); a.commit("box"); });
  await idle(600); await until("it wasn't kept", () => [...phone.parts.values()].some((j) => JSON.parse(j).name === "Spacer"));
});
await step("Settings → Server: asks for the password only when the server does, then connects", async () => {
  await settings(); ok(!/Password/.test(await text()), "it asks for a password at once");
  // (typed and Return pressed, as on a phone: Return is Connect, and doesn't close the page while it connects)
  await page.locator(".modal input").first().fill(`127.0.0.1:${PORT}`); await page.keyboard.press("Enter"); await until("no password asked", async () => /Password/.test(await text()));
  await page.locator(".modal input").nth(1).fill("adam"); await page.locator(".modal input").nth(2).fill("nope"); await page.keyboard.press("Enter"); await until("a wrong password not said", async () => /not the user name and password/.test(await text()));
  // (the phone's keyboard up: the box it's typed into and the button under it both in sight)
  await page.locator(".modal input").nth(2).tap(); await page.setViewportSize({ width: 390, height: 430 }); await page.waitForTimeout(500);
  const seen = await page.evaluate(() => { const at = (e) => { const r = e.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; }; return [at(document.activeElement), at([...document.querySelectorAll(".modal button")].find((b) => b.textContent.trim() === "Connect")), document.body.classList.contains("kb")]; });
  ok(seen.join() === "true,true,true", `with the keyboard up: the box ${seen[0]}, the button ${seen[1]}, noticed ${seen[2]}`); await page.setViewportSize({ width: 390, height: 844 }); await page.waitForTimeout(300);
  // (and on an iPhone: the window between the clock and the keyboard, the box typed into and the next one in sight)
  const left = (h) => page.evaluate((h) => { window.__left = h; document.documentElement.style.setProperty("--safe-t", h ? "59px" : ""); window.visualViewport.dispatchEvent(new Event("resize")); }, h);
  await page.locator(".modal input").nth(1).tap(); await left(495); await page.waitForTimeout(500);
  const iphone = await page.evaluate(() => [document.querySelector(".modal-card"), ...[...document.querySelectorAll(".modal input")].slice(1)].map((e) => { const r = e.getBoundingClientRect(); return [Math.round(r.top), Math.round(r.bottom)]; }));
  ok(iphone.every(([a, b]) => a >= 59 && b <= 495), `on an iPhone, between 59 and 495: the window ${iphone[0].join("–")}, the user name ${iphone[1].join("–")}, the password ${iphone[2].join("–")}`); await left(0); await page.waitForTimeout(300);
  await page.locator(".modal input").nth(2).fill("secret"); await press("Connect"); await until("not connected", async () => /Connected to 127\.0\.0\.1/.test(await text()));
  await page.evaluate((b) => localStorage.setItem("srv", JSON.stringify({ url: b, name: "127.0.0.1", device: "x" })), base);
});
await step("…and the part goes up", async () => { await until("it didn't reach the server", async () => (await onServer()).some((p) => p.name === "Spacer")); ok(!asked.length, `the page asked by itself: ${asked[0]}`); });
await step("an export goes to the share sheet, whole", async () => {
  await page.evaluate(() => { const a = window.dadcad; a.closeModal(); return a.deliver(new Uint8Array(1500000).map((_, i) => (i * 7) & 255), "Spacer.stl", "model/stl", a.exportVia()); });
  const f = phone.files.at(-1); ok(f?.name === "Spacer.stl" && f.how === "share" && f.data.length === 1500000 && f.data[1234567] === ((1234567 * 7) & 255), `got ${f?.name} ${f?.how} ${f?.data.length}`);
});
await step("a file opened with DadCAD opens", async () => {
  const doc = { ...JSON.parse([...phone.parts.values()].find((j) => JSON.parse(j).name === "Spacer")), name: "From Files" };
  phone.opened.push({ url: "data:application/json;base64," + Buffer.from(JSON.stringify(doc)).toString("base64"), name: "From Files.dadcad" });
  await page.evaluate(() => window.dispatchEvent(new Event("dadcad-opened"))); await until("it didn't open", () => page.evaluate(() => window.dadcad.doc.name === "From Files"));
});
await step("something broken on purpose: Check everything is right again after it, and the report names it", async () => {
  await page.evaluate(() => window.dadcad.kernel.call("fall", {}).catch(() => {})); await idle(800); errors.length = 0;
  await page.evaluate(() => { window.dadcad.settingsDialog(); [...document.querySelectorAll(".set-tab")].find((b) => b.textContent === "About").click(); });
  await press("Check everything"); await until("the check never ended", async () => /The modeler Builds a part right/.test(await text())); ok(/The server Answers/.test(await text()), await text());
  const n = phone.files.length; await press("Make a report"); await until("no report", () => phone.files.length > n);
  const z = unzipSync(phone.files.at(-1).data), all = Object.values(z).map((u) => strFromU8(u)).join("\n"), sum = strFromU8(z["summary.md"]);
  ok(/kernel fall failed/.test(sum), "the summary doesn't name it: " + sum.slice(-700)); for (const w of ["Spacer", "From Files", "127.0.0.1", "secret", "adam"]) ok(!all.includes(w), `the report has “${w}” in it: ${all.split("\n").find((l) => l.includes(w))}`);
});
await step("the web view's storage cleared: the parts come back from the app's files", async () => {
  await idle(1500); await page.goto("about:blank"); const p = phone.link; phone.link = null;
  const cdp = await ctx.newCDPSession(page); await cdp.send("Storage.clearDataForOrigin", { origin: new URL(url).origin, storageTypes: "all" }); phone.link = null;
  await page.goto(url); await up(); const names = await page.evaluate(async () => (await window.dadcad.store.list()).map((x) => x.name)); ok(names.includes("Spacer") && names.includes("From Files"), names.join()); phone.link = p;
});
await step("disconnecting signs this phone out on the server", async () => {
  await page.evaluate((b) => localStorage.setItem("srv", JSON.stringify({ url: b, name: "127.0.0.1", device: "x" })), base); await page.reload(); await up(); const t = phone.link.token;
  await settings(); await press("Disconnect"); await press("Disconnect"); await until("still connected", async () => /works by itself/.test(await text()));
  ok((await fetch(base + "api/projects", { headers: { Authorization: `Bearer ${t}` } })).status === 401, "its key still works");
});
if (errors.length) { failed++; console.log("  FAIL nothing on the console: " + errors[0]); }
await browser.close(); srv.kill(); rmSync(data, { recursive: true, force: true });
console.log(failed ? `\n${failed} failed` : "\nall passed"); process.exit(failed ? 1 : 0);
