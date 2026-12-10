import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { getDistinctRegions, slugifySegment, NO_KOMMUNE_SLUG, getMunicipalitiesWithCounts } from "@/lib/danmark-silo";
import { createPublicClient } from "@/utils/supabase/server-public";
import { segmentSlugToName } from "@/lib/slug";
import { kraevKandidater } from "@/lib/route-404";
import { canonicalMunicipalityHref } from "@/lib/municipality-by-redirects";
import { getSheltersPage, SOEG_PAGE_SIZE, type SoegFilters, type MapBbox } from "@/lib/soeg-db";
import { enrichSheltersWithGooglePhotoRef } from "@/lib/google-photo";
import { prepositionForRegionName } from "@/lib/area-db";
import { BreadcrumbSchema } from "@/components/seo/BreadcrumbSchema";
import { ShelterListSchema } from "@/components/seo/ShelterListSchema";
import { QuickAnswer } from "@/components/seo/QuickAnswer";
import { buildQuickAnswer } from "@/lib/quick-answer";
import { SoegContent } from "@/components/SoegContent";
import { getRegionContent, regionDisplayName } from "@/data/region-content";
import { DataSummaryBlock } from "@/components/DataSummaryBlock";
import { getFacilityCountsForRegion, getTopRatedShelters, getTopPlacesForRegion, getNewestShelterUpdatedAt } from "@/lib/fakta-db";
import { generateRegionPageFaq } from "@/lib/fakta-faq";
import { faqToJsonLd } from "@/lib/faq";
import { FILTER_CONFIGS, REGION_SLUGS, REGION_NAMES } from "@/lib/cross-page-config";
import { fetchPostnummerBbox, lookupPostnummer } from "@/lib/postnummer";
import { stedKandidater } from "@/lib/guide-links";
import { hentInFeedAnnonce } from "@/lib/infeed-annonce";

interface PageProps {
  params: Promise<{ region: string }>;
  searchParams: Promise<{
    q?: string;
    view?: string;
    anmeldelser?: string;
    bookbar?: string;
    vand?: string;
    toilet?: string;
    hund?: string;
    baalplads?: string;
    gratis?: string;
    handicap?: string;
    bord_baenk?: string;
    strand?: string;
    bruser?: string;
    min_pladser?: string;
  }>;
}

// true: med false blev siden 404 efter revalidatePath indtil naeste deploy
// (Next 14.2). 404 afgoeres derfor i generateMetadata, foer render-streamen,
// og kun de slugs generateStaticParams laver svarer (se erKanoniskRegionSlug).
export const dynamicParams = true;

/** ISR: cache og revalider hver 24. time. */
export const revalidate = 86400;

// Listen viser kun ~24 ad gangen (resten via infinite scroll), og kortet
// henter sine markører separat via /api/map/pins. Server-render derfor kun en
// lille første side i stedet for hele regionen — region-siderne sendte før
// ~1,4 MB gzippet HTML til mobilen (1.000 fulde shelter-objekter i payloaden).
const MAP_VIEW_PAGE_SIZE = 48;

type ViewMode = "list" | "map" | "split";

function resolveRegionName(regionSlug: string, regions: string[]): string | null {
  return REGION_NAMES[regionSlug] ?? segmentSlugToName(regionSlug, regions);
}

function resolveCanonicalRegionSlug(regionName: string, fallbackSlug: string): string {
  const mapped = Object.entries(REGION_NAMES).find(([, name]) => name === regionName)?.[0];
  return mapped ?? fallbackSlug;
}

/**
 * Samme maengde som generateStaticParams. resolveRegionName er lempelig
 * (store bogstaver, gamle slugs), og uden dette tjek ville de varianter svare
 * 200 som dubletter nu hvor dynamicParams er true.
 */
function erKanoniskRegionSlug(regionSlug: string, regionName: string): boolean {
  return regionSlug === resolveCanonicalRegionSlug(regionName, slugifySegment(regionName));
}

function parseFilters(params: Awaited<PageProps["searchParams"]>): SoegFilters {
  const filters: SoegFilters = {};
  // `billede` parses bevidst IKKE — chip'en er fjernet.
  if (params.anmeldelser === "1") filters.anmeldelser = true;
  if (params.bookbar === "1") filters.bookbar = true;
  if (params.vand === "1") filters.vand = true;
  if (params.toilet === "1") filters.toilet = true;
  if (params.hund === "1") filters.hund = true;
  if (params.baalplads === "1") filters.baalplads = true;
  if (params.bord_baenk === "1") filters.bord_baenk = true;
  if (params.strand === "1") filters.strand = true;
  if (params.bruser === "1") filters.bruser = true;
  // `gratis` parses bevidst IKKE (matcher /api/soeg): payment-data er
  // upålideligt, chip'en er fjernet, og en URL-styret usynlig filtrering
  // ville give en tilstand uden chip og uden "ryd filtre".
  if (params.handicap === "1") filters.handicap = true;
  const minPladser = parseInt(params.min_pladser ?? "0", 10);
  if (minPladser > 0) filters.min_pladser = minPladser;
  return filters;
}

export async function generateStaticParams() {
  const regions = await getDistinctRegions();
  const slugs = new Set<string>(REGION_SLUGS);
  for (const region of regions) {
    slugs.add(resolveCanonicalRegionSlug(region, slugifySegment(region)));
  }
  return [...slugs].map((region) => ({ region }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { region: regionSlug } = await params;
  const regions = kraevKandidater(await getDistinctRegions(), "regioner");
  const regionName = resolveRegionName(regionSlug, regions);
  if (!regionName || !erKanoniskRegionSlug(regionSlug, regionName)) notFound();
  const prep = prepositionForRegionName(regionName);
  // Titel/H1 bruger den korte form ("Sjælland", ikke "Sjælland og Øerne") —
  // det er formen folk søger på. DB-opslag bruger stadig regionName.
  const displayName = regionDisplayName(regionName);
  // CTR: konkret antal + aktuelt årstal (samme mønster som by-siderne, der har
  // bedst CTR). Let head-count (ingen rækker overføres); begge dele dynamiske.
  const year = new Date().getFullYear();
  let shelterCount = 0;
  try {
    const { count } = await createPublicClient()
      .from("shelters")
      .select("id", { count: "exact", head: true })
      .eq("region", regionName)
      .is("duplicate_of_shelter_id", null);
    shelterCount = count ?? 0;
  } catch {
    shelterCount = 0;
  }
  const title =
    shelterCount > 0
      ? `Shelters ${prep} ${displayName} (${year}) – ${shelterCount} pladser | ShelterDK`
      : `Shelters ${prep} ${displayName} (${year}) – kort & liste | ShelterDK`;
  const description =
    shelterCount > 0
      ? `${shelterCount} shelters ${prep} ${displayName} – gratis og bookbare pladser med kort, billeder og faciliteter. Opdateret ${year}.`
      : `Find alle shelters ${prep} ${displayName}. Kort, billeder, faciliteter og booking. Opdateret ${year}.`;
  const canonicalRegionSlug = resolveCanonicalRegionSlug(regionName, regionSlug);
  const canonicalPath = `/danmark/${canonicalRegionSlug}`;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: `https://shelterdk.dk${canonicalPath}` },
    openGraph: {
      title,
      description,
      url: canonicalPath,
      // OG-billedet genereres dynamisk af ./opengraph-image.tsx (branded kort
      // med region + shelter-antal) i stedet for at hotlinke et generisk foto.
    },
    // "danmark" er bucket-region for shelters uden region — listen duplikerer
    // /danmark-hubben og skal ikke selv indekseres.
    ...(canonicalRegionSlug === "danmark" && { robots: { index: false, follow: true } }),
  };
}

export default async function DanmarkRegionPage({ params, searchParams }: PageProps) {
  const { region: regionSlug } = await params;
  const urlParams = await searchParams;
  const regions = kraevKandidater(await getDistinctRegions(), "regioner");
  const regionName = resolveRegionName(regionSlug, regions);
  // MAA kunne naa at saette 404: segmentet havde foer en route-level
  // loading.tsx, og den laegger en Suspense-graense om siden, saa svaret var
  // begyndt at streame naar notFound() blev kaldt. Next kunne ikke saette
  // status laengere, og /danmark/<noget-opdigtet> svarede 200 med kun layoutet
  // (ingen <h1>) — en soft-404 for Google. dynamicParams = false raekker ikke,
  // for siden laeser searchParams og er derfor ikke ren statisk; den renderes
  // for enhver slug, og title'en "Region ikke fundet" kom herfra.
  //
  // loading.tsx er derfor fjernet. Genindfoer den ikke, og laeg heller ikke
  // valideringen i et layout: maalt gav notFound() fra et layout korrekt 404,
  // men en helt tom 404-side (app/not-found.tsx rendrede ikke). Soestersiden
  // [municipality] har heller ingen loading.tsx og svarer korrekt 404.
  if (!regionName) notFound();
  if (!erKanoniskRegionSlug(regionSlug, regionName)) notFound();
  const canonicalRegionSlug = resolveCanonicalRegionSlug(regionName, regionSlug);
  // Kommune- og shelter-ruterne genereres under slugifySegment(regionName)
  // (fx "sjaelland-og-oeerne"), IKKE den korte kanoniske region-slug
  // ("sjaelland"). For ét-ords-regioner er de ens; kun "Sjælland og Øerne"
  // afviger — og dér gav den korte slug 404 på alle kommune-links.
  const childRegionSlug = slugifySegment(regionName);

  const prep = prepositionForRegionName(regionName);
  const displayName = regionDisplayName(regionName);
  const q = urlParams.q?.trim() || null;
  const viewParam = (urlParams.view ?? "split").toLowerCase();
  const view: ViewMode =
    viewParam === "map" ? "map" : viewParam === "list" ? "list" : "split";
  const filters = parseFilters(urlParams);
  const initialPageSize =
    view === "map" || view === "split" ? MAP_VIEW_PAGE_SIZE : SOEG_PAGE_SIZE;

  let resolvedQ = q;
  let postalBbox: MapBbox | undefined;
  if (q) {
    const postalCode = /^\d{4}$/.test(q)
      ? q
      : (q.match(/\((\d{4})\)$/) ?? [])[1] ?? null;
    if (postalCode) {
      const bbox = await fetchPostnummerBbox(postalCode);
      if (bbox) {
        postalBbox = bbox;
        resolvedQ = null;
      } else {
        const cityName = lookupPostnummer(postalCode);
        if (cityName) resolvedQ = cityName;
      }
    }
  }

  // Aktiv søgning/filter/postnr gør siden ikke-kanonisk og snævrer resultatet;
  // dér beskriver tal/top-steder den hentede delmængde. På den kanoniske
  // ufiltrerede side (det Google indekserer) bruges region-brede tal, så vi
  // ikke skal server-rendere hele regionen bare for at tælle.
  const hasActiveQuery = Boolean(resolvedQ || postalBbox || Object.keys(filters).length);

  const [{ shelters: rawShelters, hasMore: initialHasMore }, facilityCounts, topRated, municipalities, regionTopPlaces, regionDataUpdatedAt] =
    await Promise.all([
      getSheltersPage(
        regionName,
        resolvedQ,
        1,
        initialPageSize,
        Object.keys(filters).length ? filters : undefined,
        postalBbox
      ),
      getFacilityCountsForRegion(regionName),
      getTopRatedShelters(1, 3),
      getMunicipalitiesWithCounts(regionName),
      hasActiveQuery ? Promise.resolve([]) : getTopPlacesForRegion(regionName, 8),
      getNewestShelterUpdatedAt(regionName),
    ]);
  const initialShelters = await enrichSheltersWithGooglePhotoRef(rawShelters);

  let topPlaces: { name: string; count: number; slug: string }[];
  if (hasActiveQuery) {
    const placeCounts = new Map<string, number>();
    for (const shelter of initialShelters) {
      const place = shelter.place?.trim();
      if (!place) continue;
      placeCounts.set(place, (placeCounts.get(place) ?? 0) + 1);
    }
    topPlaces = [...placeCounts.entries()]
      .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0].localeCompare(b[0], "da")))
      .slice(0, 8)
      .map(([name, count]) => ({ name, count, slug: slugifySegment(name) }));
  } else {
    topPlaces = regionTopPlaces.map((p) => ({ ...p, slug: slugifySegment(p.name) }));
  }

  const totalCount = hasActiveQuery ? initialShelters.length : facilityCounts.total;
  const freeCount = facilityCounts.gratis;
  // Kandidaterne styrer in-feed-annoncens kort. Guide-blokken, der brugte
  // samme liste, blev fjernet fra steds- og temasiderne 4/12-2026: 13 klik
  // paa 26 dage, og siderne tabte placeringer i november-updaten.
  const inFeedKandidater = stedKandidater({
    antal: totalCount,
    medVand: facilityCounts.water,
    maaned: new Date().getMonth() + 1,
  });
  // Stien er den kanoniske, ikke den fra params: /danmark/sjaelland-og-oeerne
  // redirecter til /danmark/sjaelland, og armen skal foelge den side folk
  // faktisk lander paa, ellers passer den ikke med affiliate_clicks.path.
  const inFeedAnnonce = await hentInFeedAnnonce(
    `/danmark/${canonicalRegionSlug}`,
    inFeedKandidater
  );
  const topInRegion = topRated.find(
    (s) => (s.region ?? "").trim() === regionName
  );

  const faqItems = generateRegionPageFaq(regionName, prep, {
    totalCount,
    freeCount,
    facilityCounts,
    avgRating: null,
    topShelterName: topInRegion?.title?.trim() ?? null,
  });

  const crossPageLinks = Object.values(FILTER_CONFIGS)
    .slice(0, 5)
    .map((c) => ({
      label: `${c.filterLabelLong} ${prep} ${displayName}`,
      href: `${c.parentHref}/${regionSlug}`,
    }));

  const breadcrumbItems = [
    { label: "Hjem", href: "/" },
    { label: "Danmark", href: "/danmark" },
    { label: displayName },
  ];

  const capPrep = `${prep.charAt(0).toUpperCase()}${prep.slice(1)}`;
  const quickAnswer = buildQuickAnswer(`${capPrep} ${displayName}`, {
    count: totalCount,
    bookable: facilityCounts.bookbar,
    toilet: facilityCounts.toilet,
    water: facilityCounts.water,
  });

  return (
    <>
      <BreadcrumbSchema items={breadcrumbItems} />
      <ShelterListSchema
        name={`Shelters ${prep} ${displayName}`}
        shelters={initialShelters}
        url={`https://shelterdk.dk/danmark/${childRegionSlug}`}
        dateModified={regionDataUpdatedAt}
        hrefFn={(s) => {
          const sh = initialShelters.find((x) => x.id === s.id);
          const m = sh?.kommune ? slugifySegment(sh.kommune) : NO_KOMMUNE_SLUG;
          return `/danmark/${childRegionSlug}/${m}/${s.slug}`;
        }}
      />
      <div className="min-h-screen bg-background">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-8">
          <nav className="mb-8 flex flex-wrap items-center gap-3">
            <Link href="/" className="text-primary/80 hover:text-accent text-sm font-medium">
              ← Til forsiden
            </Link>
            <span className="text-primary/40" aria-hidden>|</span>
            <Link href="/danmark" className="text-primary/80 hover:text-accent text-sm font-medium">
              Danmark
            </Link>
          </nav>

          <h1 className="font-serif text-3xl font-bold text-primary mb-2">
            Shelters {prep} {displayName}
          </h1>
          <p className="text-primary/80 mb-8">
            Udforsk overnatningspladser i naturen {prep} {displayName} på kort og liste.{" "}
            <Link href="/omraade" className="text-accent hover:underline">
              Shelter efter område →
            </Link>
          </p>

          <QuickAnswer
            url={`https://shelterdk.dk/danmark/${canonicalRegionSlug}`}
            heading={`Hurtigt svar om shelters ${prep} ${displayName}`}
            answer={quickAnswer}
            questionHint={`Siden besvarer spørgsmål som “shelter ${prep} ${displayName}”, “kan man booke shelter ${prep} ${displayName}” og “findes der shelter med toilet eller vand ${prep} ${displayName}”.`}
          />

          <DataSummaryBlock
            headline={`${displayName} har ${totalCount} shelters. ${freeCount} er gratis, ${facilityCounts.toilet} har toilet.`}
            crossPageLinks={crossPageLinks}
          />

          {topPlaces.length > 0 && (
            <section className="mb-10">
              <h2 className="font-serif text-xl font-bold text-primary mb-4">
                Populære byer i {displayName}
              </h2>
              <div className="flex flex-wrap gap-2">
                {topPlaces.map((place) => (
                  <Link
                    key={place.slug}
                    prefetch={false}
                    href={`/by/${place.slug}`}
                    className="rounded-full border border-primary/10 bg-white px-4 py-2 text-sm font-medium text-primary hover:border-accent/30 hover:text-accent transition-colors"
                  >
                    Shelter {place.name}
                    <span className="ml-2 text-primary/40">{place.count}</span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          {municipalities.length > 0 && (
            <section className="mb-10">
              <h2 className="font-serif text-xl font-bold text-primary mb-4">
                Kommuner med shelters {prep} {displayName}
              </h2>
              <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2">
                {municipalities.map((m) => (
                  <Link
                    key={m.name}
                    prefetch={false}
                    href={canonicalMunicipalityHref(
                      `/danmark/${childRegionSlug}/${slugifySegment(m.name)}`
                    )}
                    className="flex items-center justify-between rounded-lg border border-primary/10 bg-white px-3 py-2.5 text-sm hover:border-accent/30 hover:shadow-sm transition-all group"
                  >
                    <span className="text-primary group-hover:text-accent transition-colors font-medium truncate">
                      {m.name}
                    </span>
                    <span className="text-primary/40 text-xs ml-2 shrink-0">
                      {m.count}
                    </span>
                  </Link>
                ))}
              </div>
            </section>
          )}

          <Suspense fallback={<div className="h-14 bg-primary/5 rounded-xl animate-pulse mb-8" />}>
            <SoegContent
              key={`${regionSlug}-${q ?? ""}-${Object.entries(filters)
                .sort()
                .map(([k, v]) => `${k}:${v}`)
                .join(",")}`}
              initialShelters={initialShelters}
              initialHasMore={initialHasMore}
              initialRegion={regionName}
              initialQuery={q}
              initialArea={null}
              initialFilters={filters}
              view={view}
              basePath={`/danmark/${canonicalRegionSlug}`}
              inFeedAnnonce={inFeedAnnonce}
            />
          </Suspense>

          {(() => {
            const content = getRegionContent(regionName);
            if (!content) return null;
            return (
              <section className="mt-12 pt-8 border-t border-primary/10 prose prose-primary max-w-none text-primary/90">
                <p className="text-lg leading-relaxed">{content.intro}</p>

                <div className="flex flex-wrap gap-3 my-6 not-prose">
                  {content.highlights.map((h) => (
                    <span key={h} className="bg-accent/10 text-accent text-sm font-medium px-3 py-1 rounded-full">
                      {h}
                    </span>
                  ))}
                </div>

                {content.sections.map((s) => (
                  <div key={s.heading}>
                    <h2 className="font-serif text-xl font-bold text-primary mt-8 mb-3">{s.heading}</h2>
                    <p>{s.text}</p>
                    {s.links && s.links.length > 0 && (
                      <p className="not-prose mt-3 flex flex-wrap gap-2">
                        {s.links.map((l) => (
                          <Link
                            key={l.href}
                            href={l.href}
                            className="text-sm text-accent bg-accent/10 hover:bg-accent/20 px-3 py-1 rounded-full"
                          >
                            {l.label}
                          </Link>
                        ))}
                      </p>
                    )}
                  </div>
                ))}

                <p className="mt-8">
                  Udforsk shelters med specifikke faciliteter:{" "}
                  <Link href="/shelter-med-toilet" className="text-accent hover:underline">shelter med toilet</Link>,{" "}
                  <Link href="/shelter-med-vand" className="text-accent hover:underline">shelter med vand</Link>,{" "}
                  <Link href="/shelter-med-hund" className="text-accent hover:underline">hundevenlige shelters</Link>{" "}
                  eller{" "}
                  <Link href="/shelter-med-baalplads" className="text-accent hover:underline">shelter med bålplads</Link>.
                </p>
                <p className="mt-4">
                  Læs også vores{" "}
                  <Link href="/guides/pakkeliste-til-sheltertur" className="text-accent hover:underline">pakkeliste til sheltertur</Link>,{" "}
                  <Link href="/guides/regler-for-shelter-og-teltning-i-danmark" className="text-accent hover:underline">regler for shelter og teltning</Link>{" "}
                  og{" "}
                  <Link href="/guides/shelter-for-begyndere-forste-tur" className="text-accent hover:underline">begynderguiden</Link>.{" "}
                  Se også{" "}
                  <Link href="/blog/de-bedste-regioner" className="text-accent hover:underline">de bedste regioner for shelterture</Link>,{" "}
                  <Link href="/blog/gratis-shelters-i-danmark" className="text-accent hover:underline">gratis shelters i Danmark</Link>{" "}
                  og{" "}
                  <Link href="/fakta/shelters-i-danmark" className="text-accent hover:underline">tal og fakta om shelters</Link>.
                </p>
              </section>
            );
          })()}

          {/* FAQ with JSON-LD */}

          <section className="mt-12 pt-8 border-t border-primary/10">
            <h2 className="font-serif text-xl font-bold text-primary mb-6">
              Ofte stillede spørgsmål om shelters {prep} {displayName}
            </h2>
            <dl className="space-y-6">
              {faqItems.map((item) => (
                <div key={item.question}>
                  <dt className="font-semibold text-primary mb-1">{item.question}</dt>
                  <dd className="text-primary/80 leading-relaxed">{item.answer}</dd>
                </div>
              ))}
            </dl>
            <script
              type="application/ld+json"
              dangerouslySetInnerHTML={{ __html: JSON.stringify(faqToJsonLd(faqItems)) }}
            />
          </section>
        </div>
      </div>
    </>
  );
}
