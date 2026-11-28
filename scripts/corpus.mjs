// Fetches the import test corpus (tests/corpus/manifest.json) into tests/corpus/files: real downloads, each pinned to a
// commit or dataset revision and checked against its SHA-256. They aren't kept in the repo (GPL, CC BY-SA and AGPL
// among their licences), only fetched to test with. Node built-ins only.
// Usage: node scripts/corpus.mjs [id-or-role-filter]      e.g. node scripts/corpus.mjs mesh   (or DC-011)
// Then: npm test corpus   ·   M2S_DIR=tests/corpus/files node bench/meshimport.mjs
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("../tests/corpus/", import.meta.url);
const { files } = JSON.parse(readFileSync(new URL("manifest.json", root), "utf8"));
const dir = new URL("files/", root);
mkdirSync(dir, { recursive: true });
const want = process.argv[2];
const sha = (b) => createHash("sha256").update(b).digest("hex");
let got = 0, had = 0, bad = 0;
for (const f of files) {
  if (want && f.id !== want && f.role !== want) continue;
  // (each file under its corpus id, so two files of the same name don't meet)
  const to = new URL(`${f.id}_${f.file}`, dir);
  if (existsSync(to) && sha(readFileSync(to)) === f.sha256) { had++; continue; }
  let ok = false;
  for (let attempt = 0; attempt < 3 && !ok; attempt++) {
    try {
      const r = await fetch(f.url, { redirect: "follow" });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const b = Buffer.from(await r.arrayBuffer());
      if (sha(b) !== f.sha256) throw new Error(`SHA-256 is ${sha(b)}, not ${f.sha256}`);
      writeFileSync(to, b);
      ok = true;
    } catch (e) {
      if (attempt === 2) { console.log(`${f.id} ${f.file}: ${e.message}`); bad++; }
      else await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
    }
  }
  if (ok) { got++; console.log(`${f.id} ${f.file}`); }
}
console.log(`${got} fetched, ${had} already here${bad ? `, ${bad} failed` : ""} → ${dir.pathname}`);
process.exit(bad ? 1 : 0);
