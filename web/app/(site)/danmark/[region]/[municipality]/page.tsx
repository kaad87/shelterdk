import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BreadcrumbSchema } from "@/components/seo/BreadcrumbSchema";
import { ShelterListSchema } from "@/components/seo/ShelterListSchema";
import { QuickAnswer } from "@/components/seo/QuickAnswer";
import { buildQuickAnswer } from "@/lib/quick-answer";
import { ChevronRight } from "lucide-react";
import {
  getByLandingData,
  getRegionKommunePairs,
  getMunicipalitiesInRegion,
  getSheltersInMunicipality,
  slugifySegment,
  NO_KOMMUNE_SLUG,
  shouldRedirectMunicipalityToByPage,
} from "@/lib/danmark-silo";
import { enrichSheltersWithGooglePhotoRef } from "@/lib/google-photo";
import { segmentSlugToName } from "@/lib/slug";
import { canonicalRegionSlug } from "@/lib/cross-page-config";
import { prepositionForRegionName } from "@/lib/area-db";
import { Fragment, cache } from "react";
import { kraevKandidater } from "@/lib/route-404";
import { ShelterCard } from "@/components/ShelterCard";
import { InFeedSlot } from "@/components/InFeedSlot";
import { showInFeedAdAt, inFeedMaks, inFeedAdIndex } from "@/lib/adsense";
import { getWater, getToilet, getPetsAllowed } from "@/lib/shelter-detail";
import { isStructuredBookable } from "@shared/lib/shelter-detail";
import { generateMunicipalityPageFaq } from "@/lib/fakta-faq";
import { faqToJsonLd } from "@/lib/faq";
import type { Shelter } from "@/types/shelter";
import { stedKandidater } from "@/lib/guide-links";
import { hentInFeedAnnonce } from "@/lib/infeed-annonce";

interface PageProps {
  params: Promise<{ region: string; municipality: string }>;
}

// true: med false blev siden 404 efter revalidatePath indtil naeste deploy
// (Next 14.2). 404 afgoeres derfor i generateMetadata via resolveKommune, der
// kun godtager de slugs generateStaticParams laver.
export const dynamicParams = true;

/** ISR: cache og revalider hver 24. time. */
export const revalidate = 86400;

/**
 * Kommunesiden SERVERES fra 1 shelter, men INDEKSERES foerst fra 2.
 *
 * Foer byggede generateStaticParams sine params af getRegionKommunePairs(2),
 * og da ruten har dynamicParams = false gav en kommune med kun 1 shelter en
 * 404. Men der blev linket derhen alligevel — shelter-sidens breadcrumb
 * (baade <a href> og BreadcrumbList-JSON-LD), region-hubben og /fri-teltning.
 * Maalt 9/11 2026 var det 5 kommuner i Sjaelland og Oeerne (dragoer,
 * glostrup, hoersholm, ishoej, solroed), linket fra bl.a. /danmark/sjaelland.
 * Baade brugere og Google ramte altsaa en blindgyde.
 *
 * Taersklen fandtes for at holde thin content ude af indekset. Det goer
 * robots-noindex nedenfor i stedet, saa siden kan svare 200 uden at blive
 * indekseret. app/sitemap.ts har sin EGEN getRegionKommunePairs(2) og lister
 * derfor fortsat kun de tykke sider — saet ikke de to taerskler i afhaengighed
 * af hinanden, de svarer med vilje paa to forskellige spoergsmaal.
 */
const MIN_SHELTERE_FOR_SIDE = 1;
const MIN_SHELTERE_FOR_INDEKSERING = 2;

/**
 * Region og kommune for en URL, eller null for 404. Samme maengde som
 * generateStaticParams: segmentSlugToName er lempelig (store bogstaver, gamle
 * slugs), saa slug'en skal ogsaa vaere den eksakte. Tomme lister kaster, for
 * de betyder et fejlet opslag, og et 404 ville blive gemt i et doegn.
 */
const resolveKommune = cache(
  async (
    regionSlug: string,
    municipalitySlug: string
  ): Promise<{ regionName: string; municipalityName: string | null } | null> => {
    const pairs = kraevKandidater(await getRegionKommunePairs(2), "region/kommune-par");
    const regions = [...new Set(pairs.map((p) => p.region))];
    const regionName = segmentSlugToName(regionSlug, regions);
    if (!regionName || slugifySegment(regionName) !== regionSlug) return null;

    if (municipalitySlug === NO_KOMMUNE_SLUG) {
      const alle = kraevKandidater(
        await getRegionKommunePairs(MIN_SHELTERE_FOR_SIDE),
        "region/kommune-par"
      );
      const findes = alle.some((p) => p.region === regionName && !p.kommune);
      return findes ? { regionName, municipalityName: null } : null;
    }

    const municipalities = kraevKandidater(
      await getMunicipalitiesInRegion(regionName, MIN_SHELTERE_FOR_SIDE),
      `kommuner i ${regionName}`
    );
    const municipalityName = segmentSlugToName(municipalitySlug, municipalities);
    if (!municipalityName || slugifySegment(municipalityName) !== municipalitySlug) return null;
    return { regionName, municipalityName };
  }
);

async function getMunicipalityPageContext(
  regionName: string,
  municipalityName: string | null
): Promise<{
  shelters: Shelter[];
  redirectBySlug: string | null;
}> {
  const shelters = await getSheltersInMunicipality(regionName, municipalityName);

  if (!municipalityName) {
    return { shelters, redirectBySlug: null };
  }

  const byLanding = await getByLandingData(municipalityName);
  const redirectBySlug = shouldRedirectMunicipalityToByPage(
    municipalityName,
    shelters,
    byLanding.shelters
  )
    ? slugifySegment(municipalityName)
    : null;

  return { shelters, redirectBySlug };
}

export async function generateStaticParams() {
  const pairs = await getRegionKommunePairs(MIN_SHELTERE_FOR_SIDE);
  return pairs.map(({ region, kommune }) => ({
    region: slugifySegment(region),
    municipality: kommune ? slugifySegment(kommune) : NO_KOMMUNE_SLUG,
  }));
}

export async function generateMetadata({ params }: PageProps): Promise<Metadata> {
  const { region: regionSlug, municipality: municipalitySlug } = await params;
  const kommune = await resolveKommune(regionSlug, municipalitySlug);
  if (!kommune) notFound();
  const { regionName } = kommune;
  const municipalityName = kommune.municipalityName ?? "Ukendt kommune";
  const { shelters, redirectBySlug } = await getMunicipalityPageContext(
    regionName,
    municipalityName === "Ukendt kommune" ? null : municipalityName
  );
  const count = shelters.length;
  const bookable = shelters.filter((s) => isStructuredBookable(s)).length;
  const withWater = shelters.filter((s) => getWater(s) === true).length;
  // Kort titel (<60 tegn) så den ikke afkortes i Google. Detaljerne ligger i
  // description; titlen holder keyword + kommune + antal forrest.
  const title = count > 0
    ? `Shelter i ${municipalityName} Kommune – ${count} pladser | ShelterDK`
    : `Shelter i ${municipalityName} Kommune | ShelterDK`;
  const statParts: string[] = [];
  if (bookable > 0) statParts.push(`${bookable} kan bookes`);
  if (withWater > 0) statParts.push(`${withWater} med vand`);
  const statsText = statParts.length > 0 ? ` – ${statParts.join(", ")}` : "";
  const description = count > 0
    ? `Find shelter i ${municipalityName} Kommune. Se ${count} shelters${statsText}, med kort, faciliteter, billeder og lokale bysider.`
    : `Find shelter i ${municipalityName} Kommune med kort, faciliteter, billeder og praktisk info på ShelterDK.`;
  const canonicalPath = redirectBySlug
    ? `/by/${redirectBySlug}`
    : `/danmark/${regionSlug}/${municipalitySlug}`;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: `https://shelterdk.dk${canonicalPath}` },
    openGraph: {
      title,
      description,
      url: canonicalPath,
      // OG-billedet genereres dynamisk af ./opengraph-image.tsx (branded kort
      // med kommune + shelter-antal) i stedet for at hotlinke et generisk foto.
    },
    ...(shelters.length < MIN_SHELTERE_FOR_INDEKSERING && {
      robots: { index: false, follow: true },
    }),
  };
}

function shelterHref(region: string, kommune: string | null, slug: string): string {
  const r = slugifySegment(region);
  const m = kommune ? slugifySegment(kommune) : NO_KOMMUNE_SLUG;
  return `/danmark/${r}/${m}/${slug}`;
}

function MunicipalityProse({
  shelters,
  displayName,
  regionName,
  regionSlug,
  placeLinks,
}: {
  shelters: Shelter[];
  displayName: string;
  regionName: string;
  regionSlug: string;
  placeLinks: { name: string; slug: string; count: number }[];
}) {
  const total = shelters.length;
  const withToilet = shelters.filter((s) => {
    const t = getToilet(s);
    return t && t !== "none" && t !== "unknown";
  }).length;
  const withWater = shelters.filter((s) => getWater(s) === true).length;
  const withPets = shelters.filter((s) => getPetsAllowed(s) === true).length;
  const bookable = shelters.filter((s) => isStructuredBookable(s)).length;
  const rated = shelters.filter((s) => s.google_rating && s.google_rating > 0);
  const avgRating = rated.length > 0
    ? (rated.reduce((sum, s) => sum + (s.google_rating ?? 0), 0) / rated.length).toFixed(1)
    : null;
  const prep = prepositionForRegionName(regionName);

  // Build facility sentence parts
  const parts: string[] = [];
  if (withToilet > 0) parts.push(`${withToilet} har toilet`);
  if (withWater > 0) parts.push(`${withWater} har adgang til vand`);
  if (withPets > 0) parts.push(`${withPets} er hundevenlige`);
  if (bookable > 0) parts.push(`${bookable} kan bookes online`);
  const facilityText = parts.length > 0 ? `, hvoraf ${parts.join(", ")}` : "";

  return (
    <section className="prose prose-primary max-w-none text-primary/90">
      <h2 className="font-serif text-xl font-bold text-primary mb-4">
        Shelters i {displayName} Kommune
      </h2>
      <p>
        I {displayName} Kommune {prep} {regionName} finder du {total} shelter{total !== 1 ? "s" : ""}{facilityText}.
        {avgRating && ` Den gennemsnitlige Google-rating er ${avgRating} stjerner baseret på ${rated.length} bedømte pladser.`}
        {" "}Kommunesiden samler alle shelters i kommunen, mens bysiderne giver dig de mere præcise
        oversigter over shelter i de enkelte byer og lokalområder.
      </p>
      <p>
        {bookable > 0 ? (
          <>Flere af pladserne i {displayName} Kommune kan bookes i forvejen via udinaturen.dk eller
          Naturstyrelsen, hvilket er praktisk i højsæsonen. </>
        ) : (
          <>De fleste shelters i {displayName} Kommune fungerer efter først-til-mølle-princippet,
          så det kan betale sig at komme tidligt, særligt i højsæsonen. </>
        )}
        Husk at følge lokal skiltning og regler for overnatning, og efterlad altid pladsen
        pænere end du fandt den.
      </p>
      <p>
        {placeLinks.length > 0 && (
          <>
            Populære bysider i kommunen:
            {" "}
            {placeLinks.map((place, index) => (
              <span key={place.slug}>
                <Link href={`/by/${place.slug}`} className="text-accent hover:underline">
                  Shelter {place.name}
                </Link>
                {index < placeLinks.length - 1 ? ", " : ". "}
              </span>
            ))}
          </>
        )}
        Se alle shelters{" "}
        <Link href={`/danmark/${canonicalRegionSlug(regionName)}`} className="text-accent hover:underline">
          {prep} {regionName}
        </Link>
        , eller udforsk shelters med specifikke faciliteter:{" "}
        <Link href="/shelter-med-toilet" className="text-accent hover:underline">
          toilet
        </Link>
        ,{" "}
        <Link href="/shelter-med-vand" className="text-accent hover:underline">
          vand
        </Link>
        ,{" "}
        <Link href="/shelter-med-hund" className="text-accent hover:underline">
          hund
        </Link>
        {" "}eller{" "}
        <Link href="/shelter-med-baalplads" className="text-accent hover:underline">
          bålplads
        </Link>
        . Læs også vores{" "}
        <Link href="/guides/pakkeliste-til-sheltertur" className="text-accent hover:underline">
          pakkeliste til sheltertur
        </Link>
        .
      </p>
    </section>
  );
}

export default async function DanmarkMunicipalityPage({ params }: PageProps) {
  const { region: regionSlug, municipality: municipalitySlug } = await params;
  const kommune = await resolveKommune(regionSlug, municipalitySlug);
  if (!kommune) notFound();
  const { regionName, municipalityName } = kommune;

  // Kommuner hvis side er en ren dublet af /by/<kommune> 308'er i
  // next.config.js, FØR routing. Siden må ikke selv kalde redirect(): ruten er
  // statisk prerendret, og Next 14 kan ikke sende en 308 fra en build-render —
  // den skriver en <meta http-equiv="refresh">-side ud med status 200 og kun
  // layoutet, hvilket Google læser som soft-404. Rammer en sådan URL alligevel
  // siden (fx hvis listen i data/municipality-by-redirects.json er bagud),
  // rendrer vi rigtigt indhold med canonical mod /by/<kommune> — en dublet med
  // korrekt canonical, ikke en tom 200.
  const { shelters: rawShelters } = await getMunicipalityPageContext(
    regionName,
    municipalityName
  );
  const shelters = await enrichSheltersWithGooglePhotoRef(rawShelters);
  const displayName = municipalityName ?? "Ukendt kommune";

  const withToilet = shelters.filter((s) => {
    const t = getToilet(s);
    return t && t !== "none" && t !== "unknown";
  }).length;
  const withWater = shelters.filter((s) => getWater(s) === true).length;
  const bookable = shelters.filter((s) => isStructuredBookable(s)).length;
  const freeCount = shelters.filter((s) => !isStructuredBookable(s)).length;
  // Kandidaterne styrer in-feed-annoncens kort. Guide-blokken, der brugte
  // samme liste, blev fjernet fra steds- og temasiderne 4/12-2026: 13 klik
  // paa 26 dage, og siderne tabte placeringer i november-updaten.
  const inFeedKandidater = stedKandidater({
    antal: shelters.length,
    medVand: withWater,
    maaned: new Date().getMonth() + 1,
  });
  const inFeedAnnonce = await hentInFeedAnnonce(`/danmark/${regionSlug}/${municipalitySlug}`, inFeedKandidater);

  const quickAnswer = buildQuickAnswer(`I ${displayName} Kommune`, {
    count: shelters.length,
    bookable,
    toilet: withToilet,
    water: withWater,
  });

  const municipalityFaq = generateMunicipalityPageFaq(displayName, {
    totalCount: shelters.length,
    freeCount,
    toiletCount: withToilet,
    waterCount: withWater,
  });
  const placeCounts = new Map<string, number>();
  for (const shelter of shelters) {
    const place = (shelter.place ?? "").trim();
    if (!place) continue;
    placeCounts.set(place, (placeCounts.get(place) ?? 0) + 1);
  }
  const placeLinks = [...placeCounts.entries()]
    .map(([name, count]) => ({ name, count, slug: slugifySegment(name) }))
    .filter((place) => place.slug)
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "da"))
    .slice(0, 5);

  return (
    <>
    <BreadcrumbSchema items={[
      { label: "Hjem", href: "/" },
      { label: regionName, href: `/danmark/${canonicalRegionSlug(regionName)}` },
      { label: displayName },
    ]} />
  <ShelterListSchema
      name={`Shelters i ${displayName} Kommune, ${regionName}`}
      shelters={shelters}
      hrefFn={(s) => shelterHref(regionName, shelters.find((x) => x.id === s.id)?.kommune ?? null, s.slug)}
    />
    <div className="min-h-screen bg-background">
      <div className="mx-auto max-w-5xl px-4 sm:px-6 lg:px-8 py-8 lg:py-12">
        <nav className="mb-6 flex flex-wrap items-center gap-2 text-sm text-primary/70 py-2">
          <Link href="/" className="py-1 -my-1 hover:text-accent transition-colors touch-manipulation">
            Hjem
          </Link>
          <ChevronRight size={14} className="text-primary/50 shrink-0" />
          <Link
            href={`/danmark/${canonicalRegionSlug(regionName)}`}
            className="py-1 -my-1 hover:text-accent transition-colors touch-manipulation"
          >
            {regionName}
          </Link>
          <ChevronRight size={14} className="text-primary/50" />
          <span className="text-primary font-medium">{displayName}</span>
        </nav>

        <header className="mb-10">
          <h1 className="font-serif text-3xl md:text-4xl font-bold text-primary mb-2">
            Shelters i {displayName} Kommune
          </h1>
          <p className="text-primary/80 text-lg">
            {shelters.length} shelter{shelters.length !== 1 ? "s" : ""} i {displayName}, {regionName}.{" "}
            <Link href="/by" className="text-accent font-medium hover:underline">
              Se shelter efter by
            </Link>
          </p>
        </header>

        <QuickAnswer
          url={`https://shelterdk.dk/danmark/${regionSlug}/${municipalitySlug}`}
          heading={`Hurtigt svar om shelter i ${displayName} Kommune`}
          answer={quickAnswer}
          questionHint={`Siden besvarer spørgsmål som “shelter i ${displayName} Kommune”, “kan man booke shelter i ${displayName}” og “findes der shelter med toilet eller vand i ${displayName} Kommune”.`}
        />

        <section className="mb-12">
          <div className="grid grid-flow-row-dense grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-6">
            {shelters.map((shelter, i) => (
              <Fragment key={shelter.id}>
                {showInFeedAdAt(i, shelters.length, inFeedMaks(inFeedAnnonce)) && <InFeedSlot nr={inFeedAdIndex(i)} annonce={inFeedAnnonce} />}
                <ShelterCard
                  shelter={shelter}
                  href={shelterHref(regionName, shelter.kommune ?? null, shelter.slug)}
                />
              </Fragment>
            ))}
          </div>
        </section>

        <MunicipalityProse
          shelters={shelters}
          displayName={displayName}
          regionName={regionName}
          regionSlug={regionSlug}
          placeLinks={placeLinks}
        />

        {/* FAQ with JSON-LD */}
        {shelters.length > 0 && (
          <section className="mt-12 pt-8 border-t border-primary/10">
            <h2 className="font-serif text-xl font-bold text-primary mb-6">
              Ofte stillede spørgsmål om shelters i {displayName}
            </h2>
            <dl className="space-y-6">
              {municipalityFaq.map((item) => (
                <div key={item.question}>
                  <dt className="font-semibold text-primary mb-1">{item.question}</dt>
                  <dd className="text-primary/80 leading-relaxed">{item.answer}</dd>
                </div>
              ))}
            </dl>
            <script
              type="application/ld+json"
              dangerouslySetInnerHTML={{ __html: JSON.stringify(faqToJsonLd(municipalityFaq)) }}
            />
          </section>
        )}
      </div>
    </div>
    </>
  );
}
