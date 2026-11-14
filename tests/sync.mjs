// Several devices, one server: a phone and a desktop on the same part. A device back in front with nothing of its own
// is brought up to the other's changes (no question asked, and opening a part never sends it back over a newer one);
// when both changed it, the second to save is asked which to keep, and Keep both keeps both.
// Usage: node tests/sync.mjs [url]   (DadCAD served at the url, default http://localhost:3000/)
import { chromium } from "playwright";
const url = process.argv[2] || "http://localhost:3000/";
const browser = await chromium.launch({ args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"] });
let failed = 0;
const check = (ok, what) => { if (ok) console.log(`  ok   ${what}`); else { failed++; console.log(`  FAIL ${what}`); } };

async function device(phone) {
  const ctx = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1280, height: 800 } });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => document.querySelector(".splash") == null && window.dadcad?.kernel, null, { timeout: 180000 });
  await page.evaluate(() => window.dadcad.newProject());
  await page.waitForTimeout(500);
  return { ctx, page, errors };
}
const idle = async (page) => { await page.waitForTimeout(200); await page.waitForFunction(() => window.dadcad.kernel.busy === 0, null, { timeout: 180000 }); await page.waitForTimeout(300); };
/** wait until the server has this device's copy of the part */
async function synced(page) {
  for (let k = 0; k < 150; k++) {
    await page.waitForTimeout(200);
    const done = await page.evaluate(async () => {
      const a = window.dadcad;
      if (a.saveTimer || a.store.hasUnsynced(a.doc.id) || !a.store.onServer(a.doc.id)) return false;
      const r = await fetch(`api/projects/${a.doc.id}?meta=1`, { cache: "no-store" });
      return r.ok && (await r.json()).modified === a.doc.modified;
    });
    if (done) return true;
  }
  return false;
}
const rename = (page, name) => page.evaluate((n) => { const a = window.dadcad; a.doc.name = n; a.commit("Rename", false); }, name);
const name = (page) => page.evaluate(() => window.dadcad.doc.name);
/** the device back in front (the page shown again) */
const resume = async (page) => { await page.evaluate(() => window.dadcad.resumed()); await page.waitForTimeout(1500); };

const desk = await device(false), phone = await device(true);
const tag = `Sync ${Date.now().toString(36)}`;
await desk.page.evaluate((n) => { const a = window.dadcad; a.doc.name = n; a.startFeature("primitive", "box"); }, tag); await idle(desk.page);
await desk.page.evaluate(() => window.dadcad.okFeature()); await idle(desk.page);
check(await synced(desk.page), "the desktop's part is on the server");
const id = await desk.page.evaluate(() => window.dadcad.doc.id);
await phone.page.evaluate(async (id) => { const a = window.dadcad; a.loadDoc(await a.store.load(id)); }, id); await idle(phone.page);
check(await name(phone.page) === tag, "the phone opens it");
await phone.page.waitForTimeout(1500); // (opening it rebuilt it, and saved its picture: that stays on the phone)

// the phone changes it; the desktop, back in front with nothing new of its own, is brought up to date
await rename(phone.page, `${tag} phone`);
check(await synced(phone.page), "the phone's change is on the server");
await resume(desk.page);
check(await name(desk.page) === `${tag} phone` && !(await desk.page.evaluate(() => !!document.querySelector(".modal"))), `the desktop, back in front, has the phone's change, no question asked (${await name(desk.page)})`);
await desk.page.waitForTimeout(1500);

// both change it: the second to save is asked which to keep — nobody's work is thrown away
await rename(desk.page, `${tag} desk`);
check(await synced(desk.page), "the desktop's change is on the server");
await rename(phone.page, `${tag} phone 2`);
const asked = await phone.page.waitForFunction(() => !!document.querySelector(".modal.sync-conflict"), null, { timeout: 20000 }).then(() => true).catch(() => false);
check(asked, "the phone, saving over the desktop's newer change, is asked which to keep");
const onServer = async () => (await desk.page.evaluate(async () => (await (await fetch("api/projects", { cache: "no-store" })).json()).map((p) => p.name)));
check((await onServer()).includes(`${tag} desk`), "…and meanwhile the desktop's version is still the one on the server");
if (asked) await phone.page.locator(".modal.sync-conflict .btn.primary").tap();
await phone.page.waitForTimeout(2500);
const names = (await onServer()).filter((n) => n.startsWith(tag));
check(names.includes(`${tag} phone 2`) && names.includes(`${tag} desk (other device)`), `Keep both: the phone's version is the part, the desktop's kept beside it (${JSON.stringify(names)})`);
await resume(desk.page);
check(await name(desk.page) === `${tag} phone 2`, `the desktop, back in front, has the version that was kept (${await name(desk.page)})`);
for (const [who, d] of [["desktop", desk], ["phone", phone]]) check(!d.errors.length, `no page errors on the ${who}${d.errors.length ? ": " + d.errors.join("; ") : ""}`);
await browser.close();
console.log(failed ? `${failed} failed` : "all passed");
process.exit(failed ? 1 : 0);
