/**
 * Data layer for /danmark/[region]/[municipality]/[shelter_slug] silo (SSG).
 * Fetches distinct regions, municipalities, and shelters from Supabase.
 */

import { unstable_cache } from "next/cache";
import { erIngenRaekke } from "@/lib/route-404";
import { createPublicClient } from "@/utils/supabase/server-public";
import { slugifySegment } from "@/lib/slug";
import { fetchAllShelterRows } from "@/lib/supabase-pagination";
import { SEARCH_SYNONYMS } from "@/lib/search-synonyms";

/** URL segment when kommune is null/empty in DB. Defineret i lib/shelter-href (klient-sikker). */
import { NO_KOMMUNE_SLUG } from "@/lib/shelter-href";
export { NO_KOMMUNE_SLUG };
import type { Shelter } from "@/types/shelter";
import { getLocationCoords, getDisplayScore, hasAnyImage } from "@/lib/shelter-detail";

export const PRIORITY_BY_CITY_NAMES = [
  "Aalborg",
  "Aarhus",
  "Billund",
  "Esbjerg",
  "Helsingør",
  "Herning",
  "Holstebro",
  "Horsens",
  "Kolding",
  "København",
  "Næstved",
  "Odense",
  "Randers",
  "Roskilde",
  "Silkeborg",
  "Svendborg",
  "Vejle",
  "Viborg",
] as const;

const PRIORITY_BY_CITY_NAME_SET = new Set<string>(PRIORITY_BY_CITY_NAMES);
const BY_LANDING_SEARCH_SYNONYM_KEYS: Partial<Record<(typeof PRIORITY_BY_CITY_NAMES)[number], string>> = {
  "København": "københavn",
};

const SHELTER_SELECT =
  "id, title, slug, description, location, image_url, image_urls, user_image_urls, google_rating, google_user_ratings_total, google_place_id, google_place_name, booking_url, booking_link_mode, duplicate_of_shelter_id, region, kommune, place, water, toilet, capacity, geofa_raw, display_score, featured_sort_boost, bookable_shelters(id), created_at, updated_at, google_places!shelters_google_place_id_fkey(photo_references), blur_data_url";
// By-siderne henter ALLE shelters på én gang (til filtrering + kort), så hvert
// unødigt felt ganges med ~1700 rækker. To ting er skåret væk her:
//   - `description`: ingen by-page-forbruger læser den (~840 kB)
//   - `geofa_raw` som fuld blob: ~4,4 MB, hvoraf kun 6 nøgler bruges til
//     facilitets-filtrene. De hentes i stedet enkeltvis nedenfor og samles til
//     et minimalt geofa_raw-objekt i getAllSheltersForByPages, så resten af
//     koden (filterShelter, getPetsAllowed, …) er uændret.
// Payloaden falder fra ~7,4 MB til ~2,3 MB.
const BY_PAGE_GEOFA_KEYS = [
  "baalplads",
  "handicap",
  "bord_baenk",
  "strand_naerhed",
  "bruser_bad",
  "hunde_tilladt",
] as const;
const BY_PAGE_SHELTER_SELECT =
  "id, title, slug, location, image_url, image_urls, user_image_urls, google_rating, google_user_ratings_total, google_place_id, google_place_name, booking_url, booking_link_mode, duplicate_of_shelter_id, region, kommune, place, water, toilet, capacity, display_score, featured_sort_boost, bookable_shelters(id), created_at, updated_at, blur_data_url, " +
  BY_PAGE_GEOFA_KEYS.map((k) => `geofa_${k}:geofa_raw->>${k}`).join(", ");

const SHELTER_SELECT_DETAIL =
  "id, title, slug, seo_title, description, seo_description, location, image_url, image_urls, user_image_urls, google_rating, google_user_ratings_total, google_place_id, google_place_name, booking_url, booking_provider, booking_link_mode, booking_lookup_key, booking_url_verified_at, booking_confidence, availability_provider, availability_mode, availability_lookup_key, availability_url, availability_verified_at, availability_confidence, duplicate_of_shelter_id, region, kommune, place, toilet, water, geofa_raw, area_slug, created_at, updated_at, google_places!shelters_google_place_id_fkey(photo_references), blur_data_url";
const SHELTER_SELECT_DETAIL_FALLBACK =
  "id, title, slug, seo_title, description, seo_description, location, image_url, image_urls, user_image_urls, google_rating, google_user_ratings_total, google_place_id, google_place_name, booking_url, booking_provider, booking_link_mode, booking_lookup_key, booking_url_verified_at, booking_confidence, availability_provider, availability_mode, availability_lookup_key, availability_url, availability_verified_at, availability_confidence, duplicate_of_shelter_id, region, kommune, place, toilet, water, geofa_raw, area_slug, created_at, updated_at, google_places!shelters_google_place_id_fkey(photo_references), blur_data_url";

const distinctByLandingPagesCache = new Map<number, Promise<{ place: string; count: number }[]>>();
const byLandingDataCache = new Map<string, Promise<{
  shelters: Shelter[];
  placeCount: number;
  municipalityCount: number;
  usesMunicipalityExpansion: boolean;
}>>();

function buildByLandingMunicipalitySynonyms(placeName: string): string[] {
  const synonymKey = BY_LANDING_SEARCH_SYNONYM_KEYS[placeName as keyof typeof BY_LANDING_SEARCH_SYNONYM_KEYS];
  if (!synonymKey) return [];
  return (SEARCH_SYNONYMS[synonymKey] ?? []).map((synonym) => synonym.trim()).filter(Boolean);
}

/** Rå række fra BY_PAGE_SHELTER_SELECT: geofa-nøglerne kommer som flade felter. */
type ByPageRow = Omit<Shelter, "geofa_raw"> & Record<string, unknown>;

/** Samler de flade geofa_*-felter tilbage til et minimalt geofa_raw-objekt. */
function withMinimalGeofaRaw(row: ByPageRow): Shelter {
  const geofa_raw: Record<string, unknown> = {};
  for (const key of BY_PAGE_GEOFA_KEYS) {
    const value = row[`geofa_${key}`];
    if (value != null && value !== "") geofa_raw[key] = value;
    delete row[`geofa_${key}`];
  }
  return { ...row, geofa_raw } as Shelter;
}

async function fetchAllSheltersForByPages(): Promise<Shelter[]> {
  try {
    const rows = await fetchAllShelterRows<ByPageRow>(BY_PAGE_SHELTER_SELECT);
    const shelters = (rows ?? []).map(withMinimalGeofaRaw);
    shelters.sort(sortByImageAndScore);
    return shelters;
  } catch (error) {
    console.error("Supabase error (all shelters for by pages):", error);
    return [];
  }
}

// BEVIDST IKKE unstable_cache: selv slanket er payloaden ~2,3 MB, og Next.js'
// Data Cache afviser alt over 2 MB ("Failed to set Next.js data cache"). Cachen
// har derfor aldrig virket her — queryen kørte mod databasen ved HVER render.
// Vi cacher i stedet i proces-hukommelsen med TTL (samme mønster som
// custom-redirect-lookup.ts). Det rammer ingen størrelsesgrænse.
//
// `inflight` giver samtidig coalescing: ved build kalder snesevis af sider
// (/by/*, /omraade/*, /shelter-med-*, forsiden) denne SAMTIDIGT med kold cache,
// og uden coalescing stampeder de alle den samme tunge query → DB mættes →
// 57014 statement-timeout → sider timer ud → deploy fejler.
const BY_PAGES_TTL_MS = 60 * 60 * 1000; // 1 time
let byPagesCache: { shelters: Shelter[]; expires: number } | null = null;
let byPagesInflight: Promise<Shelter[]> | null = null;

function getAllSheltersForByPages(): Promise<Shelter[]> {
  if (byPagesCache && byPagesCache.expires > Date.now()) {
    return Promise.resolve(byPagesCache.shelters);
  }
  if (byPagesInflight) return byPagesInflight;

  byPagesInflight = fetchAllSheltersForByPages()
    .then((shelters) => {
      // Cach kun et brugbart resultat — ellers ville en fejlet hentning låse
      // tomme lister fast i en time.
      if (shelters.length > 0) {
        byPagesCache = { shelters, expires: Date.now() + BY_PAGES_TTL_MS };
      }
      return shelters;
    })
    .finally(() => {
      byPagesInflight = null;
    });

  return byPagesInflight;
}

async function getSheltersForByLanding(
  placeName: string,
  municipalitySynonyms: string[]
): Promise<Shelter[]> {
  const normalizedMunicipalitySynonyms = new Set(
    municipalitySynonyms.map((term) => term.trim()).filter(Boolean)
  );
  const allShelters = await getAllSheltersForByPages();
  const unique = new Map<string | number, Shelter>();

  for (const shelter of allShelters) {
    const place = (shelter.place || "").trim();
    const kommune = (shelter.kommune || "").trim();
    if (
      place === placeName ||
      kommune === placeName ||
      normalizedMunicipalitySynonyms.has(kommune)
    ) {
      unique.set(shelter.id, shelter);
    }
  }

  return [...unique.values()].sort(sortByImageAndScore);
}

function sortByImageAndScore(a: Shelter, b: Shelter): number {
  const aBoost = a.featured_sort_boost ?? 0;
  const bBoost = b.featured_sort_boost ?? 0;
  if (bBoost !== aBoost) return bBoost - aBoost;
  const aHas = hasAnyImage(a) ? 1 : 0;
  const bHas = hasAnyImage(b) ? 1 : 0;
  if (bHas !== aHas) return bHas - aHas;
  const diff = (b.display_score ?? getDisplayScore(b)) - (a.display_score ?? getDisplayScore(a));
  return diff !== 0 ? diff : (a.title || "").localeCompare(b.title || "");
}

/** Distinct regions that have at least one shelter (no duplicates, exclude null/empty). */
export async function getDistinctRegions(): Promise<string[]> {
  let data: { region: string }[];
  try {
    data = await fetchAllShelterRows<{ region: string }>("region", (query) =>
      query.not("region", "is", null).neq("region", "")
    );
  } catch (error) {
    console.error("Supabase error (distinct regions):", error);
    return [];
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of data) {
    const r = (row.region || "").trim();
    if (!r || seen.has(r)) continue;
    seen.add(r);
    out.push(r);
  }
  return out.sort((a, b) => a.localeCompare(b, "da"));
}

/** Distinct (region, kommune) pairs; kommune can be null – we treat as "Ukendt kommune" for routing.
 *  When minShelters is set, only returns pairs with at least that many shelters. */
export async function getRegionKommunePairs(
  minShelters?: number
): Promise<{ region: string; kommune: string | null }[]> {
  let rows: { region: string; kommune: string | null }[];
  try {
    rows = await fetchAllShelterRows<{ region: string; kommune: string | null }>(
      "region, kommune",
      (query) => query.not("region", "is", null).neq("region", "")
    );
  } catch (error) {
    console.error("Supabase error (region/kommune pairs):", error);
    return [];
  }

  if (minShelters != null && minShelters > 0) {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const region = (row.region || "").trim();
      const kommune =
        row.kommune && String(row.kommune).trim() ? String(row.kommune).trim() : null;
      if (!region) continue;
      const key = `${region}\n${kommune ?? ""}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const seen = new Set<string>();
    const out: { region: string; kommune: string | null }[] = [];
    for (const row of rows) {
      const region = (row.region || "").trim();
      const kommune =
        row.kommune && String(row.kommune).trim() ? String(row.kommune).trim() : null;
      const key = `${region}\n${kommune ?? ""}`;
      if (!region || seen.has(key) || (counts.get(key) ?? 0) < minShelters) continue;
      seen.add(key);
      out.push({ region, kommune });
    }
    return out.sort((a, b) => {
      const c = a.region.localeCompare(b.region, "da");
      return c !== 0 ? c : (a.kommune ?? "").localeCompare(b.kommune ?? "", "da");
    });
  }

  const seen = new Set<string>();
  const out: { region: string; kommune: string | null }[] = [];
  for (const row of rows) {
    const region = (row.region || "").trim();
    const kommune =
      row.kommune && String(row.kommune).trim() ? String(row.kommune).trim() : null;
    const key = `${region}\n${kommune ?? ""}`;
    if (!region || seen.has(key)) continue;
    seen.add(key);
    out.push({ region, kommune });
  }
  return out.sort((a, b) => {
    const c = a.region.localeCompare(b.region, "da");
    return c !== 0 ? c : (a.kommune ?? "").localeCompare(b.kommune ?? "", "da");
  });
}

/** All shelters with region and kommune for generateStaticParams (shelter_slug pages). */
export async function getSheltersForStaticParams(): Promise<
  { region: string; kommune: string | null; slug: string }[]
> {
  let rows: { region: string; kommune: string | null; slug: string }[];
  try {
    rows = await fetchAllShelterRows<{ region: string; kommune: string | null; slug: string }>(
      "region, kommune, slug",
      (query) =>
        query
          .not("region", "is", null)
          .neq("region", "")
          .not("slug", "is", null)
          // Dubletter UD af static params. Deres side 308'er til det kanoniske
          // shelter (se [shelter_slug]/layout.tsx), og et redirect under
          // build-prerender kan Next 14 ikke sende som 308 — det bliver en
          // <meta http-equiv="refresh">-side med status 200 og kun layoutet,
          // altså en soft-404 (samme fælde som kommunesiderne i ab19c61).
          // Uden for static params renderes de on-demand, hvor redirectet
          // bliver en rigtig 308. Sitemappet udelader dem i forvejen.
          .is("duplicate_of_shelter_id", null)
    );
  } catch (error) {
    console.error("Supabase error (shelters for params):", error);
    return [];
  }

  const out: { region: string; kommune: string | null; slug: string }[] = [];
  for (const row of rows) {
    const region = (row.region || "").trim();
    const kommune = row.kommune && String(row.kommune).trim() ? String(row.kommune).trim() : null;
    const slug = (row.slug || "").trim();
    if (!region || !slug) continue;
    out.push({ region, kommune, slug });
  }
  return out;
}

/** Municipalities with shelter counts for a given region. Sorted by count desc, then name. */
export async function getMunicipalitiesWithCounts(
  region: string
): Promise<{ name: string; count: number }[]> {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("shelters")
    .select("kommune")
    .is("duplicate_of_shelter_id", null)
    .eq("region", region)
    .not("kommune", "is", null)
    .neq("kommune", "");

  if (error) {
    console.error("Supabase error (municipalities with counts):", error);
    return [];
  }

  const counts = new Map<string, number>();
  for (const row of (data as { kommune: string }[]) ?? []) {
    const k = (row.kommune || "").trim();
    if (!k) continue;
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }

  return [...counts.entries()]
    .map(([name, count]) => ({ name, count }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "da"));
}

/** Municipalities (kommune) in a given region. When minShelters is set, only returns
 *  municipalities with at least that many shelters. */
export async function getMunicipalitiesInRegion(
  region: string,
  minShelters?: number
): Promise<string[]> {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("shelters")
    .select("kommune")
    .is("duplicate_of_shelter_id", null)
    .eq("region", region)
    .not("kommune", "is", null)
    .neq("kommune", "");

  if (error) {
    console.error("Supabase error (municipalities in region):", error);
    return [];
  }

  const rows = (data as { kommune: string }[]) ?? [];

  if (minShelters != null && minShelters > 0) {
    const counts = new Map<string, number>();
    for (const row of rows) {
      const k = (row.kommune || "").trim();
      if (!k) continue;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const out: string[] = [];
    const seen = new Set<string>();
    for (const row of rows) {
      const k = (row.kommune || "").trim();
      if (!k || seen.has(k) || (counts.get(k) ?? 0) < minShelters) continue;
      seen.add(k);
      out.push(k);
    }
    return out.sort((a, b) => a.localeCompare(b, "da"));
  }

  const seen = new Set<string>();
  const out: string[] = [];
  for (const row of rows) {
    const k = (row.kommune || "").trim();
    if (!k || seen.has(k)) continue;
    seen.add(k);
    out.push(k);
  }
  return out.sort((a, b) => a.localeCompare(b, "da"));
}

/** Top shelters in a region (for region landing page). Sorted by display_score / image. */
export async function getTopSheltersInRegion(
  region: string,
  limit: number = 12
): Promise<Shelter[]> {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("shelters")
    .select(SHELTER_SELECT)
    .is("duplicate_of_shelter_id", null)
    .eq("region", region)
    .order("featured_sort_boost", { ascending: false, nullsFirst: false })
    .order("display_score", { ascending: false, nullsFirst: false })
    .order("title", { ascending: true })
    .limit(Math.min(limit, 100));

  if (error) {
    console.error("Supabase error (top shelters region):", error);
    return [];
  }
  const list = (data as Shelter[]) ?? [];
  list.sort(sortByImageAndScore);
  return list.slice(0, limit);
}

/** Shelters in a region + municipality. Pass null/empty for "unknown municipality". */
export async function getSheltersInMunicipality(
  region: string,
  kommune: string | null
): Promise<Shelter[]> {
  const supabase = createPublicClient();
  let query = supabase
    .from("shelters")
    .select(SHELTER_SELECT)
    .is("duplicate_of_shelter_id", null)
    .eq("region", region)
    .order("featured_sort_boost", { ascending: false, nullsFirst: false })
    .order("display_score", { ascending: false, nullsFirst: false })
    .order("title", { ascending: true });

  if (kommune != null && kommune !== "") {
    query = query.eq("kommune", kommune);
  } else {
    query = query.or("kommune.is.null,kommune.eq.");
  }

  const { data, error } = await query;

  if (error) {
    console.error("Supabase error (shelters municipality):", error);
    return [];
  }
  const list = (data as Shelter[]) ?? [];
  list.sort(sortByImageAndScore);
  return list;
}

/** Reviews for a Google Place (for shelter detail page). */
type GoogleReview = {
  author_name: string | null;
  rating: number | null;
  text: string | null;
  relative_time_description: string | null;
  time: string | null;
};

// Google-reviews kommer fra en periodisk synket tabel og er ens for alle besøgende.
// Cachet 24t (= sidens ISR) fjerner ~228k pr-render-opslag + 63 min DB-tid uden
// mærkbar staleness; en ny anmeldelse vises blot lidt senere.
const cachedReviews = unstable_cache(
  async (googlePlaceId: string): Promise<GoogleReview[]> => {
    const supabase = createPublicClient();
    const { data } = await supabase
      .from("google_place_reviews")
      .select("author_name, rating, text, relative_time_description, time")
      .eq("google_place_id", googlePlaceId)
      .order("time", { ascending: false })
      .limit(5);
    return (data || []) as GoogleReview[];
  },
  ["get-google-reviews"],
  { revalidate: 86400 }
);

export async function getReviews(googlePlaceId: string | null): Promise<GoogleReview[]> {
  if (!googlePlaceId) return [];
  return cachedReviews(googlePlaceId);
}

/** Single shelter by slug (for detail page). Returns full detail for gallery, features, etc. */
export async function getShelterBySlugInSilo(slug: string): Promise<{
  shelter: Shelter | null;
  region: string | null;
  kommune: string | null;
}> {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("shelters")
    .select(SHELTER_SELECT_DETAIL)
    .eq("slug", slug)
    .is("duplicate_of_shelter_id", null)
    .single();

  if (error?.code === "42703") {
    const { data: fallback, error: fallbackError } = await supabase
      .from("shelters")
      .select(SHELTER_SELECT_DETAIL_FALLBACK)
      .eq("slug", slug)
      .is("duplicate_of_shelter_id", null)
      .single();
    if (fallbackError && !erIngenRaekke(fallbackError)) {
      throw new Error(`Shelter-opslag for ${slug} fejlede: ${fallbackError.message}`);
    }
    if (!fallback) {
      return { shelter: null, region: null, kommune: null };
    }
    const row = fallback as Shelter & { region?: string; kommune?: string | null };
    return {
      shelter: row as Shelter,
      region: (row.region ?? "").trim() || null,
      kommune: row.kommune && String(row.kommune).trim() ? String(row.kommune).trim() : null,
    };
  }

  // En rigtig fejl KASTES: siden genopfriskes dagligt, og et 404 fra et
  // fejlet opslag ville blive gemt i et doegn. Kun "ingen raekke" er 404.
  if (error && !erIngenRaekke(error)) {
    throw new Error(`Shelter-opslag for ${slug} fejlede: ${error.message}`);
  }
  if (!data) {
    return { shelter: null, region: null, kommune: null };
  }
  const row = data as Shelter & { region?: string; kommune?: string | null };
  return {
    shelter: row as Shelter,
    region: (row.region ?? "").trim() || null,
    kommune: row.kommune && String(row.kommune).trim() ? String(row.kommune).trim() : null,
  };
}

/** Get shelter by slug inkl. duplicates. Til brug ved fallback – hvis slug matcher en duplicate, returnerer vi den. */
export async function getShelterBySlugIncludingDuplicates(slug: string): Promise<{
  shelter: Shelter | null;
  region: string | null;
  kommune: string | null;
}> {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("shelters")
    .select(`${SHELTER_SELECT_DETAIL}, duplicate_of_shelter_id`)
    .eq("slug", slug)
    .single();

  if (error?.code === "42703") {
    const { data: fallback, error: fallbackError } = await supabase
      .from("shelters")
      .select(`${SHELTER_SELECT_DETAIL_FALLBACK}, duplicate_of_shelter_id`)
      .eq("slug", slug)
      .single();
    if (fallbackError || !fallback) {
      return { shelter: null, region: null, kommune: null };
    }
    const row = fallback as Shelter & { region?: string; kommune?: string | null };
    return {
      shelter: row as Shelter,
      region: (row.region ?? "").trim() || null,
      kommune: row.kommune && String(row.kommune).trim() ? String(row.kommune).trim() : null,
    };
  }

  if (error || !data) {
    return { shelter: null, region: null, kommune: null };
  }
  const row = data as Shelter & { region?: string; kommune?: string | null };
  return {
    shelter: row as Shelter,
    region: (row.region ?? "").trim() || null,
    kommune: row.kommune && String(row.kommune).trim() ? String(row.kommune).trim() : null,
  };
}

/** Hent kanonisk shelter (fra duplicate_of_shelter_id) med region/kommune/slug til silo-URL. */
export async function getCanonicalShelterForRedirect(
  duplicateOfId: string
): Promise<{ region: string; kommune: string | null; slug: string } | null> {
  const supabase = createPublicClient();
  const { data, error } = await supabase
    .from("shelters")
    .select("region, kommune, slug")
    .eq("id", duplicateOfId)
    .is("duplicate_of_shelter_id", null)
    .single();

  if (error || !data) return null;
  const row = data as { region: string | null; kommune: string | null; slug: string };
  const region = (row.region ?? "").trim();
  const slug = (row.slug ?? "").trim();
  if (!region || !slug) return null;
  const kommune = row.kommune && String(row.kommune).trim() ? String(row.kommune).trim() : null;
  return { region, kommune, slug };
}

/** Distinct `place` values with shelter counts. Only returns places with >= minCount shelters. */
export async function getDistinctPlacesWithCounts(
  minCount = 1
): Promise<{ place: string; count: number }[]> {
  let data: { place: string | null }[];
  try {
    data = await fetchAllShelterRows<{ place: string | null }>("place");
  } catch (error) {
    console.error("Supabase error (distinct places):", error);
    return [];
  }

  const counts = new Map<string, number>();
  for (const row of data) {
    const p = (row.place || "").trim();
    if (!p) continue;
    counts.set(p, (counts.get(p) ?? 0) + 1);
  }

  return [...counts.entries()]
    .filter(([, c]) => c >= minCount)
    .map(([place, count]) => ({ place, count }))
    .sort((a, b) => a.place.localeCompare(b.place, "da"));
}

/** Distinct `kommune` values with shelter counts. Only returns municipalities with >= minCount shelters. */
export async function getDistinctMunicipalitiesWithCounts(
  minCount = 1
): Promise<{ kommune: string; count: number }[]> {
  let data: { kommune: string | null }[];
  try {
    data = await fetchAllShelterRows<{ kommune: string | null }>("kommune");
  } catch (error) {
    console.error("Supabase error (distinct municipalities):", error);
    return [];
  }

  const counts = new Map<string, number>();
  for (const row of data) {
    const kommune = (row.kommune || "").trim();
    if (!kommune) continue;
    counts.set(kommune, (counts.get(kommune) ?? 0) + 1);
  }

  return [...counts.entries()]
    .filter(([, c]) => c >= minCount)
    .map(([kommune, count]) => ({ kommune, count }))
    .sort((a, b) => a.kommune.localeCompare(b.kommune, "da"));
}

export function buildDistinctByLandingPages(
  shelterRows: { id: string | number; place: string | null; kommune: string | null }[],
  minCount = 1
): { place: string; count: number }[] {
  const placeIds = new Map<string, Set<string | number>>();
  const kommuneIds = new Map<string, Set<string | number>>();

  for (const row of shelterRows) {
    const id = row.id;
    const place = (row.place || "").trim();
    const kommune = (row.kommune || "").trim();

    if (place) {
      if (!placeIds.has(place)) placeIds.set(place, new Set());
      placeIds.get(place)!.add(id);
    }
    if (kommune) {
      if (!kommuneIds.has(kommune)) kommuneIds.set(kommune, new Set());
      kommuneIds.get(kommune)!.add(id);
    }
  }

  const pageNames = new Set<string>([...placeIds.keys(), ...PRIORITY_BY_CITY_NAMES]);

  const pages: { place: string; count: number }[] = [];
  for (const placeName of pageNames) {
    const exactPlaceIds = placeIds.get(placeName) ?? new Set<string | number>();
    const matchingMunicipalityIds = kommuneIds.get(placeName) ?? new Set<string | number>();
    const municipalitySynonyms = buildByLandingMunicipalitySynonyms(placeName);
    const synonymIds = new Set<string | number>();
    for (const term of municipalitySynonyms) {
      for (const id of kommuneIds.get(term) ?? []) synonymIds.add(id);
    }

    const usesMunicipalityExpansion =
      matchingMunicipalityIds.size > exactPlaceIds.size || synonymIds.size > 0;

    const effectiveIds = usesMunicipalityExpansion
      ? new Set<string | number>([
          ...exactPlaceIds,
          ...matchingMunicipalityIds,
          ...synonymIds,
        ])
      : exactPlaceIds;

    if (effectiveIds.size >= minCount) {
      pages.push({ place: placeName, count: effectiveIds.size });
    }
  }

  return pages.sort((a, b) => a.place.localeCompare(b.place, "da"));
}

/**
 * Landing pages for `/by/*`.
 * Uses distinct `place` values as the default page universe, upgrades counts when a municipality
 * with the same name has more shelters, and adds municipality-only fallbacks for key city pages.
 */
export async function getDistinctByLandingPages(
  minCount = 1
): Promise<{ place: string; count: number }[]> {
  const cached = distinctByLandingPagesCache.get(minCount);
  if (cached) return cached;

  const promise = (async () => {
    let data: { id: string | number; place: string | null; kommune: string | null }[];
    try {
      data = await fetchAllShelterRows<{ id: string | number; place: string | null; kommune: string | null }>(
        "id, place, kommune"
      );
    } catch (error) {
      console.error("Supabase error (by landing pages):", error);
      return [];
    }

    return buildDistinctByLandingPages(data, minCount);
  })();

  distinctByLandingPagesCache.set(minCount, promise);
  return promise;
}

/** All shelters whose `place` matches the given value. */
export async function getSheltersByPlace(place: string): Promise<Shelter[]> {
  const allShelters = await getAllSheltersForByPages();
  return allShelters
    .filter((shelter) => (shelter.place || "").trim() === place)
    .sort(sortByImageAndScore);
}

/** All shelters whose `kommune` matches the given value. */
export async function getSheltersByMunicipalityName(kommune: string): Promise<Shelter[]> {
  const allShelters = await getAllSheltersForByPages();
  return allShelters
    .filter((shelter) => (shelter.kommune || "").trim() === kommune)
    .sort(sortByImageAndScore);
}

/**
 * Data for `/by/[slug]` pages.
 * We primarily use `place`, but if a municipality with the same name contains more shelters,
 * we expand the page to cover the broader by/kommune-intent users typically search for.
 */
export async function getByLandingData(placeName: string): Promise<{
  shelters: Shelter[];
  placeCount: number;
  municipalityCount: number;
  usesMunicipalityExpansion: boolean;
}> {
  const cached = byLandingDataCache.get(placeName);
  if (cached) return cached;

  const promise = (async () => {
    const municipalitySynonyms = buildByLandingMunicipalitySynonyms(placeName);

    const [placeShelters, municipalityShelters, effectiveShelters] = await Promise.all([
      getSheltersByPlace(placeName),
      getSheltersByMunicipalityName(placeName),
      getSheltersForByLanding(placeName, municipalitySynonyms),
    ]);

    const usesMunicipalityExpansion =
      municipalityShelters.length > placeShelters.length || municipalitySynonyms.length > 0;

    return {
      shelters: usesMunicipalityExpansion ? effectiveShelters : placeShelters,
      placeCount: placeShelters.length,
      municipalityCount: municipalityShelters.length,
      usesMunicipalityExpansion,
    };
  })();

  byLandingDataCache.set(placeName, promise);
  return promise;
}

export function shouldRedirectMunicipalityToByPage(
  municipalityName: string,
  municipalityShelters: Array<Pick<Shelter, "id">>,
  byShelters: Array<Pick<Shelter, "id">>
): boolean {
  if (!PRIORITY_BY_CITY_NAME_SET.has(municipalityName)) return false;
  if (municipalityShelters.length === 0 || byShelters.length === 0) return false;
  if (byShelters.length < municipalityShelters.length) return false;

  const byIds = new Set(byShelters.map((shelter) => shelter.id));
  return municipalityShelters.every((shelter) => byIds.has(shelter.id));
}

export { slugifySegment };
