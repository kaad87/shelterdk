/**
 * Saetter display_image_url paa varer i udgivne guider, hvis feedets billede
 * ikke virker. Billedet hentes som og:image fra butikkens egen produktside.
 *
 *   npx tsx scripts/saet-produktbillede.ts                 # vis hvad der ville ske
 *   npx tsx scripts/saet-produktbillede.ts --skriv         # gem det
 *   npx tsx scripts/saet-produktbillede.ts --id <id> --url <billed-url> [--skriv]
 *   npx tsx scripts/saet-produktbillede.ts --fjern <id> [--skriv]
 *
 * Kraever migration 069 (display_image_url + visningsbillede).
 *
 * Baggrund: backpackerlifes feed bygger billed-URL'en ud af varens titel, og
 * den fil findes ikke (lib/affiliate-billede.ts). Rettes image_url, skriver
 * synken den igen kl. 03. display_image_url staar uden for synkens payload og
 * overlever, og siderne laeser `visningsbillede`, der tager den foerst.
 *
 * Regler, som scriptet holder:
 * - Partner-ads-linket hentes ALDRIG. Hvert kald er et klik paa vores konto.
 *   Butikkens side laeses ud af linkets htmlurl-parameter (butiksside()).
 * - Én side ad gangen med pause imellem. Butikkerne svarer 429 paa hurtige
 *   serier (outdoortid gjorde det 4/12-2026).
 * - Billedet gemmes kun, hvis det svarer 200 med en billed-content-type.
 * - Er samme og:image fundet for flere forskellige varer, er det sidens
 *   standardbillede (logo el.lign.) og ikke produktets, og ingen af dem faar det.
 * - Staar under halvdelen af varens ord i billedets filnavn, gemmes det ikke
 *   automatisk (filnavnLighed). og:image kan vaere en anden vare: Stanley-
 *   krusets side pegede 4/12-2026 paa en termoflaske. Saa listes det til
 *   gennemsyn, og et billede man har set, saettes med --id/--url.
 */
import { createClient } from "@supabase/supabase-js";
import { brugbartBillede, butiksside, filnavnLighed, ogBillede } from "../lib/affiliate-billede";

try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require("dotenv").config({ path: ".env.local" });
} catch {
  /* dotenv ikke tilgaengelig */
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!url || !key) {
  console.error("Mangler NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY");
  process.exit(2);
}
const sb = createClient(url, key, { auth: { persistSession: false } });

const UA = "Mozilla/5.0 (compatible; ShelterDK-billedtjek)";
const PAUSE_MS = 1500;
/** Mindste andel af varens ord i filnavnet for at gemme uden at se billedet. */
const MIN_LIGHED = 0.5;

type Vare = {
  id: string;
  product_name: string;
  retailer: string | null;
  image_url: string | null;
  display_image_url: string | null;
  affiliate_url: string | null;
};

function arg(navn: string): string | null {
  const i = process.argv.indexOf(navn);
  return i >= 0 ? process.argv[i + 1] ?? null : null;
}

const vent = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** True hvis URL'en svarer 200 med et billede. En timeout er ikke et ja. */
async function billedeSvarer(u: string): Promise<boolean> {
  try {
    const svar = await fetch(new URL(u).toString(), {
      method: "HEAD",
      headers: { "User-Agent": UA },
      signal: AbortSignal.timeout(20000),
    });
    return svar.ok && (svar.headers.get("content-type") ?? "").startsWith("image/");
  } catch {
    return false;
  }
}

async function skriv(id: string, vaerdi: string | null) {
  const { error } = await sb.from("affiliate_products").update({ display_image_url: vaerdi }).eq("id", id);
  if (error) throw new Error(`${id}: ${error.message}`);
}

/** Varer i udgivne guider. Det er dem guide-monitoren tjekker. */
async function varerIGuider(): Promise<Vare[]> {
  const { data: guider, error: gErr } = await sb.from("buying_guides").select("id").eq("status", "published");
  if (gErr) throw new Error(gErr.message);
  const ids = new Set<string>();
  const gids = (guider ?? []).map((g) => g.id);
  for (let i = 0; i < gids.length; i += 100) {
    const { data, error } = await sb
      .from("buying_guide_entries")
      .select("affiliate_product_id")
      .in("guide_id", gids.slice(i, i + 100));
    if (error) throw new Error(error.message);
    for (const e of data ?? []) if (e.affiliate_product_id) ids.add(e.affiliate_product_id);
  }
  const alle = [...ids];
  const ud: Vare[] = [];
  for (let i = 0; i < alle.length; i += 200) {
    const { data, error } = await sb
      .from("affiliate_products")
      .select("id, product_name, retailer, image_url, display_image_url, affiliate_url")
      .in("id", alle.slice(i, i + 200));
    if (error) throw new Error(error.message);
    ud.push(...((data ?? []) as Vare[]));
  }
  return ud;
}

async function manuel(gem: boolean) {
  const fjern = arg("--fjern");
  const id = fjern ?? arg("--id");
  const ny = fjern ? null : arg("--url");
  if (!id || (!fjern && !ny)) {
    console.error("Brug --id <id> --url <billed-url>, eller --fjern <id>");
    process.exit(2);
  }
  if (ny) {
    const ren = brugbartBillede(ny);
    if (!ren || !(await billedeSvarer(ren))) {
      console.error(`Billedet svarer ikke med 200 og en billed-type: ${ny}`);
      process.exit(1);
    }
    // Manuelt valgt billede gemmes, men et lavt tal skal ses. Varenavnet
    // hentes kun til denne advarsel.
    const { data } = await sb.from("affiliate_products").select("product_name").eq("id", id).maybeSingle();
    if (!data) {
      console.error(`Ingen vare med id ${id}`);
      process.exit(1);
    }
    const lighed = filnavnLighed(ren, data.product_name);
    if (lighed < MIN_LIGHED) {
      console.warn(
        `Advarsel: kun ${Math.round(lighed * 100)} % af ordene i "${data.product_name}" staar i filnavnet. Tjek at billedet viser varen.`
      );
    }
  }
  console.log(`${id}: display_image_url -> ${ny ?? "(null, altsaa feedets billede)"}`);
  if (gem) await skriv(id, ny ? new URL(ny).href : null);
  else console.log("\nIntet skrevet. Koer med --skriv for at gemme.");
}

async function automatisk(gem: boolean) {
  const varer = await varerIGuider();

  // Hvilke har et billede der ikke virker? Har en vare allerede et manuelt
  // billede, tjekkes det i stedet: doer det, skal det findes igen.
  // Billedfilerne ligger paa CDN'er og taaler 20 ad gangen, som i
  // guide-health-report.ts. Det er produktsiderne herunder der skal skaanes.
  const doede: Vare[] = [];
  for (let i = 0; i < varer.length; i += 20) {
    const svar = await Promise.all(
      varer.slice(i, i + 20).map(async (v) => {
        const vises = brugbartBillede(brugbartBillede(v.display_image_url) ?? v.image_url);
        return { v, ok: !!vises && (await billedeSvarer(vises)) };
      })
    );
    for (const s of svar) if (!s.ok) doede.push(s.v);
  }
  console.log(`${varer.length} varer i udgivne guider, ${doede.length} uden et billede der svarer\n`);

  const fund = new Map<string, string>();
  const udenFund: string[] = [];
  for (const v of doede) {
    const side = butiksside(v.affiliate_url);
    if (!side) {
      udenFund.push(`${v.id}: ingen htmlurl i affiliate-linket, saettes med --id/--url`);
      continue;
    }
    await vent(PAUSE_MS);
    let html = "";
    try {
      const svar = await fetch(side, { headers: { "User-Agent": UA }, signal: AbortSignal.timeout(25000) });
      if (!svar.ok) {
        udenFund.push(`${v.id}: butikkens side svarede ${svar.status} (${side})`);
        continue;
      }
      html = await svar.text();
    } catch (e) {
      udenFund.push(`${v.id}: kunne ikke hente ${side} (${(e as Error).message})`);
      continue;
    }
    const billede = ogBillede(html, side);
    if (!billede) {
      udenFund.push(`${v.id}: intet og:image paa ${side}`);
      continue;
    }
    const lighed = filnavnLighed(billede, v.product_name);
    if (lighed < MIN_LIGHED) {
      udenFund.push(
        `${v.id}: filnavnet ligner ikke varen (${Math.round(lighed * 100)} % af ordene), se billedet og saet det med --id/--url: ${billede}`
      );
      continue;
    }
    if (!(await billedeSvarer(billede))) {
      udenFund.push(`${v.id}: og:image svarer ikke (${billede})`);
      continue;
    }
    fund.set(v.id, billede);
  }

  // Samme billede til flere varer = sidens standardbillede, ikke produktets.
  const antal = new Map<string, number>();
  for (const b of fund.values()) antal.set(b, (antal.get(b) ?? 0) + 1);
  for (const [id, b] of [...fund]) {
    if ((antal.get(b) ?? 0) > 1) {
      fund.delete(id);
      udenFund.push(`${id}: og:image deles med andre varer, ligner sidens standardbillede (${b})`);
    }
  }

  const navn = new Map(varer.map((v) => [v.id, v.product_name]));
  for (const [id, b] of fund) {
    console.log(`${id}  ${navn.get(id)}`);
    console.log(`   nu:  ${b}`);
  }
  if (udenFund.length) {
    console.log(`\nIkke fundet (${udenFund.length}):`);
    for (const l of udenFund) console.log(`   ${l}`);
  }

  if (!gem) {
    console.log(`\n${fund.size} billeder fundet. Intet skrevet. Koer med --skriv for at gemme.`);
    return;
  }
  for (const [id, b] of fund) await skriv(id, b);
  console.log(`\n${fund.size} billeder gemt i display_image_url. Revalidér de berørte /bedste-sider.`);
}

async function main() {
  const gem = process.argv.includes("--skriv");
  if (process.argv.includes("--id") || process.argv.includes("--fjern")) await manuel(gem);
  else await automatisk(gem);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
