// One-off fuzzing of the importers (v0.26): mutated STL / OBJ / 3MF / STEP files — from the corpus and the fixtures,
// broken a byte, a number or a tag at a time — fed to the readers, to mesh preparation, to the whole mesh → solid
// import and to the STEP reader. Each batch runs in a child process of its own, so a hang or a kernel crash is caught
// and pinned on the case that caused it. Anything that isn't a clean answer or a refusal with a reason is written to
// FUZZ_OUT (default /tmp/importfuzz) with the bytes that did it.
// Usage: node bench/importfuzz.mjs [target] [cases] [seed]
//   target: parse | prepare | convert | step | all (default all)   cases: per target (defaults below)   seed: number
// (needs the corpus for most of its seeds: node scripts/corpus.mjs)
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";

if (process.argv[2] === "child") {
  const { createServer } = await import("vite");
  const server = await createServer({ server: { middlewareMode: true, hmr: false, ws: false }, appType: "custom", logLevel: "error", optimizeDeps: { noDiscovery: true } });
  try { await server.ssrLoadModule("/bench/importfuzz.bench.ts"); }
  catch (e) { console.error(e?.stack ?? e); process.exitCode = 1; }
  await server.close();
  process.exit(process.exitCode ?? 0);
}

const targets = { parse: { n: 20000, batch: 4000, ms: 120_000 }, prepare: { n: 1500, batch: 150, ms: 300_000 }, convert: { n: 300, batch: 12, ms: 600_000 }, step: { n: 3000, batch: 300, ms: 300_000 } };
const which = process.argv[2] && process.argv[2] !== "all" ? [process.argv[2]] : Object.keys(targets);
const out = process.env.FUZZ_OUT ?? "/tmp/importfuzz";
mkdirSync(out, { recursive: true });
const seed = +(process.argv[4] ?? 1);
const summary = {};
for (const t of which) {
  const spec = targets[t];
  const n = +(process.argv[3] ?? spec.n);
  const res = `${out}/${t}.jsonl`, prog = `${out}/${t}.progress`;
  rmSync(res, { force: true });
  let from = 0;
  const t0 = Date.now();
  while (from < n) {
    const to = Math.min(n, from + spec.batch);
    rmSync(prog, { force: true });
    const env = { ...process.env, FUZZ_TARGET: t, FUZZ_FROM: String(from), FUZZ_TO: String(to), FUZZ_SEED: String(seed), FUZZ_RES: res, FUZZ_PROG: prog, FUZZ_OUT: out };
    const child = spawn(process.execPath, ["--max-old-space-size=3072", new URL(import.meta.url).pathname, "child"], { env, stdio: ["ignore", "inherit", "inherit"] });
    let timedOut = false;
    // (a case gets its share of the batch's time; the batch as a whole a generous allowance)
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL"); }, spec.ms);
    const code = await new Promise((r) => child.on("exit", (c, s) => r(c ?? s)));
    clearTimeout(timer);
    const last = existsSync(prog) ? readFileSync(prog, "utf8").trim().split("\n").pop() : "";
    const at = last ? +last.split(" ")[0] : from;
    if (code === 0 && !timedOut) { from = to; continue; }
    // the case it was on when it fell over or ran out of time: written down, and the batch picks up after it
    const why = timedOut ? "hang" : `crash (${code})`;
    writeFileSync(res, JSON.stringify({ i: at, target: t, outcome: why, detail: last }) + "\n", { flag: "a" });
    console.log(`  ${t} #${at}: ${why} — ${last}`);
    from = Math.max(at + 1, from + 1);
  }
  const lines = existsSync(res) ? readFileSync(res, "utf8").trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)) : [];
  const count = {};
  for (const l of lines) count[l.outcome] = (count[l.outcome] ?? 0) + 1;
  summary[t] = { cases: n, seconds: Math.round((Date.now() - t0) / 1000), problems: count };
  console.log(`${t}: ${n} cases in ${summary[t].seconds} s — ${lines.length ? JSON.stringify(count) : "nothing wrong"}`);
}
writeFileSync(`${out}/summary.json`, JSON.stringify(summary, null, 1));
console.log(JSON.stringify(summary));
