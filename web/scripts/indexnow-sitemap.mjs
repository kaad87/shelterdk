#!/usr/bin/env node
// Melder sitemappets URL'er til IndexNow i een POST.
//
//   node scripts/indexnow-sitemap.mjs                     # toerkoersel: taeller kun
//   node scripts/indexnow-sitemap.mjs --send              # alle URL'er (foerste gang)
//   node scripts/indexnow-sitemap.mjs --since 2027-01-01 --send   # kun lastmod >= dato
//
// Koer foerst --send naar noeglefilen er live (https://shelterdk.dk/<noegle>.txt),
// ellers afviser IndexNow med 403. Efter den foerste indsendelse: brug --since,
// saa uaendrede sider ikke meldes igen.
//
// Noeglen staar ogsaa i lib/indexnow.ts; de to skal vaere ens.

const KEY = "9ec4e97801a7575efaf93f20fb63ce1d";
const HOST = "shelterdk.dk";
const MAX_URLS = 10_000;

const args = process.argv.slice(2);
const send = args.includes("--send");
const sinceIdx = args.indexOf("--since");
const since = sinceIdx >= 0 ? args[sinceIdx + 1] : null;
if (since && !/^\d{4}-\d{2}-\d{2}$/.test(since)) {
  console.error("--since skal vaere YYYY-MM-DD");
  process.exit(1);
}

const keyRes = await fetch(`https://${HOST}/${KEY}.txt`, { cache: "no-store" });
const keyBody = keyRes.ok ? (await keyRes.text()).trim() : "";
if (keyBody !== KEY) {
  console.error(`Noeglefilen er ikke live endnu (HTTP ${keyRes.status}). Deploy foerst.`);
  process.exit(1);
}

const xml = await (await fetch(`https://${HOST}/sitemap.xml`, { cache: "no-store" })).text();
const entries = [...xml.matchAll(/<url>([\s\S]*?)<\/url>/g)].map((m) => ({
  loc: m[1].match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim(),
  lastmod: m[1].match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]?.trim() ?? null,
}));

const urls = entries
  .filter((e) => e.loc && new URL(e.loc).hostname === HOST)
  .filter((e) => !since || (e.lastmod && e.lastmod.slice(0, 10) >= since))
  .map((e) => e.loc);

console.log(`${entries.length} URL'er i sitemappet, ${urls.length} udvalgt${since ? ` (lastmod >= ${since})` : ""}.`);
if (urls.length > MAX_URLS) {
  console.error(`Over ${MAX_URLS}: protokollen tager hoejst ${MAX_URLS} pr. POST. Del op med --since.`);
  process.exit(1);
}
if (!send) {
  console.log("Toerkoersel. Tilfoej --send for at indsende.");
  process.exit(0);
}
if (urls.length === 0) process.exit(0);

const res = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "Content-Type": "application/json; charset=utf-8" },
  body: JSON.stringify({
    host: HOST,
    key: KEY,
    keyLocation: `https://${HOST}/${KEY}.txt`,
    urlList: urls,
  }),
});
console.log(`IndexNow svarede HTTP ${res.status}${res.status === 200 || res.status === 202 ? " (modtaget)" : ""}.`);
if (res.status !== 200 && res.status !== 202) {
  console.log((await res.text()).slice(0, 300));
  process.exit(1);
}
