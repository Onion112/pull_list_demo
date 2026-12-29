// Gets upcoming Marvel, DC and Image issues from Metron and saves them to
// metron-releases.json, which the demo can load. Needs Node 18 or newer.
//
//   node metron-sync.mjs
//
// It asks for your Metron API token and does not save it. To run it on a
// schedule, set the METRON_TOKEN environment variable instead.
//
// Kept light on Metron: the first run and one run a week copy the whole list.
// On other days it asks only for issues that changed since the last run, which
// is normally one request per publisher. Add --full to copy everything.
import { readFile, writeFile, rename } from "node:fs/promises";
import { createInterface } from "node:readline/promises";

const BASE = process.env.METRON_BASE || "https://metron.cloud/api/";
const PUBLISHERS = ["Marvel", "DC Comics", "Image Comics"];
const FULL_EVERY_DAYS = 7;
const CUTOFF_WEEKS = 12;
const PAUSE = Number(process.env.METRON_PAUSE ?? 3500);   // stays under 20 requests a minute
const OUT = "metron-releases.json";

let requests = 0;
const wait = ms => new Promise(r => setTimeout(r, ms));
const iso = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, "0")).join("-");

async function getToken() {
  if (process.env.METRON_TOKEN) return process.env.METRON_TOKEN.trim();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const t = await rl.question("Paste your Metron API token: ");
  rl.close();
  return t.trim();
}

async function get(url, token) {
  for (let attempt = 1; attempt <= 4; attempt++) {
    requests++;
    const r = await fetch(url, {
      headers: { Authorization: "Bearer " + token, Accept: "application/json", "User-Agent": "comic-shop-pull-list/0.1" },
      signal: AbortSignal.timeout(30000)
    });
    if (r.status === 401 || r.status === 403) throw new Error(`Metron refused the token (${r.status}). Create a new one and try again.`);
    if (r.status === 429 || r.status >= 500) {
      const s = Number(r.headers.get("retry-after")) || 20 * attempt;
      if (s > 300) throw new Error("Daily limit reached. Try again tomorrow.");
      console.log(`  Metron asked us to wait ${s} seconds...`);
      await wait(s * 1000);
      continue;
    }
    if (!r.ok) throw new Error("Metron answered with HTTP " + r.status);
    return r.json();
  }
  throw new Error("Metron did not answer after 4 tries.");
}

async function pages(query, token, each) {
  let url = `${BASE}issue/?${query}`;
  while (url) {
    const page = await get(url, token);
    page.results.forEach(each);
    // Only follow page links on the same site, so the token goes nowhere else.
    url = page.next && new URL(page.next).host === new URL(BASE).host ? page.next.replace(/^http:/, new URL(BASE).protocol) : null;
    await wait(PAUSE);
  }
}

try {
  const token = await getToken();
  if (!token) throw new Error("No token given.");
  const started = new Date(), today = iso(started);
  const since = iso(new Date(started.getTime() - 14 * 864e5));       // recent releases feed the delivery screen
  let old = null;
  try { old = JSON.parse(await readFile(OUT, "utf8")); } catch {}
  const age = d => (started - new Date(d)) / 864e5;
  const full = process.argv.includes("--full") || !old?.synced || !old.issues?.every(i => i.id && "image" in i) || !(age(old.full) < FULL_EVERY_DAYS - 0.5);
  const known = new Map(full ? [] : old.issues.map(i => [i.id, i]));
  for (const publisher of PUBLISHERS) {
    const q = new URLSearchParams({ publisher_name: publisher });
    // Full copy: everything still to be released. Daily: anything edited since the
    // last run (with a day of overlap), including issues that lost or moved their date.
    if (full) q.set("store_date_range_after", since);
    else q.set("modified_gt", new Date(new Date(old.synced) - 864e5).toISOString());
    if (!full) q.set("cover_date_range_after", iso(new Date(started - 45 * 864e5)));
    let n = 0;
    await pages(q, token, i => {
        if (!i.store_date || i.store_date < since) { known.delete(i.id); return; }
        known.set(i.id, { id: i.id, series_id: i.series.id, series: i.series.name, year: i.series.year_began, publisher: publisher.replace(" Comics", ""), number: i.number, cutoff: known.get(i.id)?.cutoff ?? null, release: i.store_date, image: i.image || null });
        n++;
    });
    console.log(`${publisher}: ${n} ${full ? "issues" : "new or changed"}`);
  }
  // The list leaves out order cutoffs, but can be filtered by them. One request per
  // week of cutoffs is far cheaper than one per issue: 12 weeks on a full copy, 1 daily.
  const monday = new Date(started.getFullYear(), started.getMonth(), started.getDate() - (started.getDay() + 6) % 7);
  for (let w = 0; w < (full ? CUTOFF_WEEKS : 1); w++) {
    const day = n => new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + (w + (full ? 0 : 1)) * 7 + n);
    const q = new URLSearchParams({ foc_date_range_after: iso(day(0)), foc_date_range_before: iso(day(6)) });
    await pages(q, token, i => { const k = known.get(i.id); if (k) k.cutoff = iso(day(0)); });
  }
  // Comics still to come whose cutoff has already passed: mark them closed.
  if (full) {
    const back = n => iso(new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() - n));
    const q = new URLSearchParams({ foc_date_range_after: back(180), foc_date_range_before: back(1), store_date_range_after: today });
    await pages(q, token, i => { const k = known.get(i.id); if (k) k.cutoff = back(7); });
  }
  const horizon = iso(new Date(started.getTime() + 200 * 864e5));   // skip far-off placeholder dates
  const issues = [...known.values()].filter(i => i.release >= since && i.release <= horizon).sort((a, b) => a.release.localeCompare(b.release) || a.id - b.id);
  if (!issues.length) throw new Error("Metron returned no upcoming issues, so nothing was saved.");
  if (full && old?.issues?.length > 60 && issues.length < old.issues.length / 2) throw new Error(`The list shrank from ${old.issues.length} to ${issues.length} issues, so the old one was kept. If that is right, delete ${OUT} and run again.`);
  await writeFile(OUT + ".tmp", JSON.stringify({ source: "Metron (metron.cloud), CC BY-SA 4.0", fetched: today, synced: started.toISOString(), full: full ? started.toISOString() : old.full, issues }, null, 1));
  await rename(OUT + ".tmp", OUT);                        // the old file survives a failed run
  console.log(`Saved ${issues.length} issues to ${OUT} using ${requests} requests (${full ? "full copy" : "changes only"})`);
} catch (e) {
  console.error("Stopped: " + e.message);
  process.exitCode = 1;
}
