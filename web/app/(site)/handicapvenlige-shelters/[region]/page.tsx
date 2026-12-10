import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { kraevKandidater } from "@/lib/route-404";
import { CrossFilterRegionPage } from "@/components/CrossFilterRegionPage";
import { getFilterRegionCount, getSheltersForFilterRegion, getKommuneBreakdownForFilterRegion, getFreeCountForFilterRegion } from "@/lib/fakta-db";
import { generateCrossPageFaq } from "@/lib/fakta-faq";
import { FILTER_CONFIGS, REGION_NAMES, REGION_SLUGS, getOtherRegionLinks, getOtherFilterLinks } from "@/lib/cross-page-config";
import { prepositionForRegionName } from "@/lib/area-db";
import { regionDisplayName } from "@/data/region-content";

const FILTER = FILTER_CONFIGS["handicap"];
const MIN_SHELTERS = FILTER.minSheltersForRegion;

export const revalidate = 86400;
// true: med false blev siden 404 efter revalidatePath indtil naeste deploy
// (Next 14.2). 404 afgoeres derfor i generateMetadata, foer render-streamen.
export const dynamicParams = true;

/** Samme taerskel som generateStaticParams; kaster ved fejl i stedet for 0. */
async function harNokShelters(regionName: string): Promise<boolean> {
  const antal = await getFilterRegionCount(FILTER.filterKey, regionName, { kastVedFejl: true });
  return antal >= MIN_SHELTERS;
}

interface PageProps { params: Promise<{ region: string }> }

export async function generateStaticParams() {
  const params: { region: string }[] = [];
  for (const slug of REGION_SLUGS) {
    const count = await getFilterRegionCount(FILTER.filterKey, REGION_NAMES[slug]);
    if (count >= MIN_SHELTERS) params.push({ region: slug });
  }
  return params;
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { region: regionSlug } = await params;
  const regionName = REGION_NAMES[regionSlug];
  if (!regionName || !(await harNokShelters(regionName))) notFound();
  const prep = prepositionForRegionName(regionName);
  const displayName = regionDisplayName(regionName); // "Sjælland", ikke "Sjælland og Øerne"
  const title = `Handicapvenlige shelters ${prep} ${displayName} – kort og info | ShelterDK`;
  const description = `Find handicapvenlige shelters ${prep} ${displayName}. Se kort, liste og info om tilgængelighed.`;
  const canonical = `${FILTER.parentHref}/${regionSlug}`;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: `https://shelterdk.dk${canonical}` },
    openGraph: { title, description, url: canonical },
    robots: { index: true, follow: true },
  };
}

export default async function Page({ params }: PageProps) {
  const { region: regionSlug } = await params;
  const regionName = REGION_NAMES[regionSlug];
  if (!regionName || !(await harNokShelters(regionName))) notFound();
  const prep = prepositionForRegionName(regionName);

  const [shelters, kommuneBreakdown] = await Promise.all([
    getSheltersForFilterRegion(FILTER.filterKey, regionName),
    getKommuneBreakdownForFilterRegion(FILTER.filterKey, regionName),
  ]);

  kraevKandidater(shelters, `shelters (${FILTER.filterKey}, ${regionName})`);

  const freeCount = await getFreeCountForFilterRegion(FILTER.filterKey, regionName);

  const rated = shelters.filter((s) => s.google_rating != null);
  const topShelter = rated.sort((a, b) => (b.google_rating ?? 0) - (a.google_rating ?? 0))[0];

    const validSlugs: string[] = [];
  for (const slug of REGION_SLUGS) {
    const count = await getFilterRegionCount(FILTER.filterKey, REGION_NAMES[slug]);
    if (count >= MIN_SHELTERS) validSlugs.push(slug);
  }

  const faqItems = generateCrossPageFaq(FILTER.filterKey, regionName, prep, {
    count: shelters.length,
    avgRating: rated.length > 0 ? Math.round((rated.reduce((s, r) => s + (r.google_rating ?? 0), 0) / rated.length) * 10) / 10 : null,
    freeCount,
    topShelterName: topShelter?.title ?? null,
  });

  return (
    <CrossFilterRegionPage
      filterKey={FILTER.filterKey}
      filterLabel={FILTER.filterLabel}
      filterLabelLong={FILTER.filterLabelLong}
      regionName={regionName}
      preposition={prep}
      parentFilterHref={FILTER.parentHref}
      shelters={shelters}
      kommuneBreakdown={kommuneBreakdown}
      faqItems={faqItems}
      otherRegions={getOtherRegionLinks(FILTER, regionSlug, validSlugs)}
      otherFilters={getOtherFilterLinks(FILTER.filterKey, regionSlug)}
      relatedLinks={[
        { label: `Alle shelters ${prep} ${regionDisplayName(regionName)}`, href: `/danmark/${regionSlug}` },
        ...FILTER.relatedBlogLinks,
      ]}
    />
  );
}
