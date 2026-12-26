// The fast watcher inside a collector run: keeps checking while collect.mjs works and saves to store/fast.json.
import fs from "node:fs";
import { watch } from "./worker.js";
const F = `${process.env.STORE || "store"}/fast.json`, bets = new Map();
try { JSON.parse(fs.readFileSync(F, "utf8")).bets.forEach(b => { if (b.seen > Date.now() / 1000 - 2 * 86400) bets.set(b.cid, b); }); } catch {}
const write = () => { fs.writeFileSync(F + ".tmp", JSON.stringify({ bets: [...bets.values()] })); fs.renameSync(F + ".tmp", F); };
write();
const r = await watch({ claim: async b => bets.has(b.cid) ? false : (bets.set(b.cid, b), true),
  fill: async (cid, start, ask, us) => { Object.assign(bets.get(cid), { start, ask, us }); write(); const b = bets.get(cid); console.log(`Fast: ${b.title} / ${b.outcome}, ${b.seen - b.ts}s after`); } }, { ms: 280000 });
console.log(`Fast watcher: ${r.polls} checks, ${r.fails} failed`);
