// IndexNow: fortaeller Bing (og Yandex, Seznam, Naver) at en side er aendret,
// saa den crawles igen uden at vente paa naeste sitemap-runde. ChatGPT, Copilot
// og andre AI-soegninger henter i hoej grad fra Bings indeks. Google bruger
// ikke IndexNow; for Google er sitemap'ets lastmod stadig signalet.
//
// Noeglen er offentlig af design: protokollen beviser ejerskab ved at samme
// streng ligger i public/<noegle>.txt paa domaenet.
//
// Send kun stier hvis indhold faktisk har aendret sig. Bing nedprioriterer
// sites der pinger uaendrede sider igen og igen.

export const INDEXNOW_KEY = "9ec4e97801a7575efaf93f20fb63ce1d";
export const INDEXNOW_HOST = "shelterdk.dk";
const ENDPOINT = "https://api.indexnow.org/indexnow";
// Protokollens graense pr. POST.
const MAX_URLS = 10_000;
const TIMEOUT_MS = 5_000;

/**
 * Goer stier og URL'er til absolutte shelterdk.dk-URL'er. Dropper alt der
 * ikke er en konkret side: fremmede domaener, rute-moenstre med [param],
 * query-strenge (samme side som uden) og dubletter.
 */
export function indexNowUrls(paths: string[]): string[] {
  const out = new Set<string>();
  for (const raw of paths) {
    if (typeof raw !== "string") continue;
    const p = raw.trim();
    if (!p || p.includes("[")) continue;
    let url: URL;
    try {
      url = new URL(p, `https://${INDEXNOW_HOST}`);
    } catch {
      continue;
    }
    if (url.hostname !== INDEXNOW_HOST && url.hostname !== `www.${INDEXNOW_HOST}`) continue;
    out.add(`https://${INDEXNOW_HOST}${url.pathname}`);
  }
  return Array.from(out);
}

export type IndexNowResultat =
  | { sendt: number; status: number }
  | { sendt: 0; sprunget: string }
  | { sendt: 0; fejl: string };

/**
 * POSTer URL'erne til IndexNow. Kaster aldrig: et mislykket ping maa ikke
 * vaelte den revalidering eller import der udloeste det.
 */
export async function submitIndexNow(
  paths: string[],
  fetchImpl: typeof fetch = fetch
): Promise<IndexNowResultat> {
  const urlList = indexNowUrls(paths).slice(0, MAX_URLS);
  if (urlList.length === 0) return { sendt: 0, sprunget: "ingen konkrete sider" };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=utf-8" },
      body: JSON.stringify({
        host: INDEXNOW_HOST,
        key: INDEXNOW_KEY,
        keyLocation: `https://${INDEXNOW_HOST}/${INDEXNOW_KEY}.txt`,
        urlList,
      }),
      signal: controller.signal,
      cache: "no-store",
    });
    // 200 og 202 er begge "modtaget".
    if (res.status === 200 || res.status === 202) return { sendt: urlList.length, status: res.status };
    return { sendt: 0, fejl: `HTTP ${res.status}` };
  } catch (err) {
    return { sendt: 0, fejl: err instanceof Error ? err.message : String(err) };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Kun produktionsdomaenet maa pinge. Lokal udvikling og deploy-previews
 * ville ellers melde shelterdk.dk-URL'er for indhold der ikke er live.
 */
export function erProduktionsHost(host: string | null | undefined): boolean {
  const h = (host ?? "").split(":")[0].toLowerCase();
  return h === INDEXNOW_HOST || h === `www.${INDEXNOW_HOST}`;
}
