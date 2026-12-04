/**
 * Billed-URL'er fra affiliate-feeds, og den ene fejl der kan ses uden at spoerge.
 *
 * MAALT 14. NOVEMBER 2026. Guide-monitoren meldte 11 varer i 11 forskellige
 * guider med et billede der ikke svarede. Alle 11 var fra backpackerlife. Ved
 * at tjekke hele deres sortiment viste der sig et rent moenster:
 *
 *   billed-URL MED mellemrum :  79 varer ->   0 levende,  79 doede
 *   billed-URL UDEN mellemrum : 100 stikproeve -> 100 levende, 0 doede
 *
 * Ingen undtagelser i nogen af retningerne. Forklaringen er at WordPress
 * saniterer filnavne ved upload og aldrig gemmer en fil med mellemrum i
 * navnet, saa de URL'er har ALDRIG eksisteret — feedet har bygget dem ud af
 * varens titel i stedet for at skrive den rigtige vedhaeftning.
 * "Dry bag med kompression  -  Sea to Summit Evac  -  8 liter" bliver til
 * ".../Dry-bag-med-kompression- - -Sea-to-Summit-Evac- - -8-liter-1-1.png".
 * Hverken mellemrummene fjernet, erstattet af bindestreger eller af
 * understregninger giver en fil der findes; der er ikke noget at gaette paa.
 *
 * Et raat mellemrum er i oevrigt ugyldigt i en URL (RFC 3986) uanset
 * forhandler, saa reglen kan ikke komme til at kassere et billede der virker.
 * Den gaelder derfor alle feeds og ikke kun backpackerlife.
 *
 * VIGTIGT: reglen maa ikke bruges til at goere problemet tavst. Synken
 * undlader at gemme URL'en, men guide-monitoren melder stadig varen, fordi
 * den ser efter et BRUGBART billede og ikke kun efter en doed URL. Uden det
 * ville guiderne stille og roligt miste deres produktfotos, og et produktfoto
 * er et koebssignal.
 *
 * LOESNINGEN pr. vare (4. december 2026): butikkens egen produktside peger i
 * og:image paa den fil der faktisk findes. Den gemmes i
 * affiliate_products.display_image_url (migration 069), som synken ikke
 * roerer, og siderne laeser `visningsbillede`, der tager den foer feedets.
 * scripts/saet-produktbillede.ts finder og gemmer dem med butiksside() og
 * ogBillede() herunder.
 */

/** Hvidt tegn hvor som helst i en URL. Kodet mellemrum (%20) er i orden. */
const RAAT_MELLEMRUM = /\s/;

/**
 * URL'en hvis den overhovedet kan pege paa en fil, ellers null.
 * Kaldes baade naar feedet laeses (synken) og naar billedet vises, saa en
 * raekke der allerede ligger i databasen ogsaa haandteres rigtigt.
 */
export function brugbartBillede(url: string | null | undefined): string | null {
  const u = (url ?? "").trim();
  if (!u) return null;
  if (RAAT_MELLEMRUM.test(u)) return null;
  return u;
}

/**
 * Butikkens egen produktside, laest ud af et partner-ads-link.
 *
 * Linket er `partner-ads.com/dk/klikbanner.php?...&htmlurl=<butikkens side>`.
 * Tracking-linket maa ALDRIG hentes af et script: hvert kald registreres som
 * et klik paa vores konto. Derfor laeses adressen ud af parameteren, og kun
 * butikkens egen side hentes. Null hvis linket ikke har en htmlurl, eller
 * hvis den ikke er en http(s)-adresse.
 */
export function butiksside(affiliateUrl: string | null | undefined): string | null {
  if (!affiliateUrl) return null;
  let side: string | null;
  try {
    side = new URL(affiliateUrl).searchParams.get("htmlurl");
  } catch {
    return null;
  }
  if (!side) return null;
  try {
    const u = new URL(side);
    return u.protocol === "https:" || u.protocol === "http:" ? u.href : null;
  } catch {
    return null;
  }
}

/** Ord til sammenligning: smaa bogstaver, aeoeaa som WordPress skriver dem. */
function ord(tekst: string): Set<string> {
  const ren = tekst
    .toLowerCase()
    .replace(/æ/g, "ae")
    .replace(/ø/g, "oe")
    .replace(/å/g, "aa")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "");
  return new Set(ren.split(/[^a-z0-9]+/).filter((o) => o.length >= 3 && /[a-z]/.test(o)));
}

/**
 * Andelen af varens ord der staar i billedets filnavn, fra 0 til 1.
 *
 * og:image er ikke altid produktets billede. Den 4. december 2026 pegede
 * backpackerlifes side for Stanley Everyday Camp Mug paa en Stanley-
 * termoflaske; kun "stanley" gik igen (1 af 6 ord), mens galleriets billede
 * af kruset havde 4 af 6. Backpackerlife og outmore navngiver filerne efter
 * varen (89 og 95 % af feedets billeder har mindst halvdelen af ordene), saa
 * et lavt tal betyder "se paa det foer det gemmes". Outdoortid navngiver dem
 * ikke efter varen og faar altid et lavt tal.
 *
 * Fanger IKKE en anden stoerrelse af samme model: Nevada 2.1's side viser
 * "Nevada 4.1 - 4 personer", og alle ordene gaar igen.
 */
export function filnavnLighed(billedUrl: string, produktnavn: string): number {
  const varensOrd = ord(produktnavn);
  if (varensOrd.size === 0) return 0;
  let filnavn: string;
  try {
    filnavn = decodeURIComponent(new URL(billedUrl).pathname.split("/").pop() ?? "");
  } catch {
    return 0;
  }
  const filensOrd = ord(filnavn.replace(/\.[a-z0-9]+$/i, ""));
  let fundet = 0;
  for (const o of varensOrd) if (filensOrd.has(o)) fundet++;
  return fundet / varensOrd.size;
}

const OG_IMAGE = [
  /<meta[^>]+property=["']og:image(?::secure_url)?["'][^>]*content=["']([^"']+)["']/i,
  /<meta[^>]+content=["']([^"']+)["'][^>]*property=["']og:image(?::secure_url)?["']/i,
];

/**
 * Produktbilledet fra butikkens side, som en URL der kan gemmes.
 *
 * Feedet bygger sin billed-URL ud af varens titel, men butikkens egen side
 * peger i og:image paa den fil der faktisk ligger paa serveren. Det er
 * samme produkt og samme foto, ikke et laant billede fra en anden vare.
 *
 * URL'en normaliseres med `new URL().href`, saa ikke-ASCII i filnavnet
 * ("Stol-–-Treklife-Low-back-UL-Chair-3-1.jpg") bliver procentkodet. En
 * relativ adresse loeses mod siden. Null hvis siden ikke har et og:image,
 * eller hvis det ikke er en http(s)-adresse der kan bruges.
 */
export function ogBillede(html: string, sideUrl: string): string | null {
  for (const moenster of OG_IMAGE) {
    const m = html.match(moenster);
    if (!m) continue;
    const raa = m[1]
      .replace(/&amp;/g, "&")
      .replace(/&#0?38;/g, "&")
      .replace(/&quot;/g, '"')
      .trim();
    try {
      const u = new URL(raa, sideUrl);
      if (u.protocol !== "https:" && u.protocol !== "http:") return null;
      return brugbartBillede(u.href);
    } catch {
      return null;
    }
  }
  return null;
}
