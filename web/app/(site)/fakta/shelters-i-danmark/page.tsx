import type { Metadata } from "next";
import { FaktaPage } from "@/components/FaktaPage";
import {
  getTotalShelterCount,
  getCountPerRegion,
  getTopRatedShelters,
  getFacilityCounts,
  getAverageRating,
  getRegistreringerPrAar,
  getHelaarsaabneCount,
} from "@/lib/fakta-db";
import { getGeofaTjekOversigt } from "@/lib/geofa-tjek";
import { slugifySegment } from "@/lib/slug";
import { canonicalRegionSlug } from "@/lib/cross-page-config";
import { DEFAULT_OG_IMAGE } from "@/lib/seo-meta";

export const revalidate = 86400;

const CANONICAL = "/fakta/shelters-i-danmark";

// Aarstallet i titel og tekst foelger kalenderen: ISR genbygger siden inden
// for et doegn efter nytaar, saa der aldrig staar et gammelt aar.
function aarstalDK(): number {
  return Number(
    new Intl.DateTimeFormat("en-GB", { year: "numeric", timeZone: "Europe/Copenhagen" }).format(new Date())
  );
}

// Foer 2021 er registrets opstart (2020: kommunerne lagde alle eksisterende
// pladser ind paa een gang), saa de aar samles i een raekke.
const FOERSTE_AAR = 2021;

function formatDato(iso: string): string {
  return new Date(iso).toLocaleDateString("da-DK", {
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "Europe/Copenhagen",
  });
}

export async function generateMetadata(): Promise<Metadata> {
  const [total, prAar] = await Promise.all([getTotalShelterCount(), getRegistreringerPrAar()]);
  const aar = aarstalDK();
  const title = `Shelters i Danmark ${aar} \u2013 ${total} p\u00e5 kort & liste | ShelterDK`;
  const description = `Der er ${total} shelters i Danmark i ${aar}, heraf ${prAar.get(aar) ?? 0} nye i \u00e5r. Se statistik over regioner, faciliteter, nye shelters \u00e5r for \u00e5r og bed\u00f8mmelser. Data fra GeoFA, Naturstyrelsen og udinaturen.dk.`;
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: `https://shelterdk.dk${CANONICAL}` },
    openGraph: { title, description, url: CANONICAL, images: [DEFAULT_OG_IMAGE] },
    robots: { index: true, follow: true },
  };
}

export default async function SheltersIDanmarkPage() {
  const [total, regions, topShelters, facilities, avgRating, prAar, helaarsaabne, geofaTjek] = await Promise.all([
    getTotalShelterCount(),
    getCountPerRegion(),
    getTopRatedShelters(6),
    getFacilityCounts(),
    getAverageRating(),
    getRegistreringerPrAar(),
    getHelaarsaabneCount(),
    getGeofaTjekOversigt(),
  ]);
  const aar = aarstalDK();
  const nyeIAar = prAar.get(aar) ?? 0;
  const nyeSidsteAar = prAar.get(aar - 1) ?? 0;
  const foerFoersteAar = Array.from(prAar.entries())
    .filter(([a]) => a < FOERSTE_AAR)
    .reduce((sum, [, n]) => sum + n, 0);
  const aarRaekker: { label: string; antal: number }[] = [
    { label: `${FOERSTE_AAR - 1} og f\u00f8r`, antal: foerFoersteAar },
  ];
  for (let a = FOERSTE_AAR; a <= aar; a++) {
    aarRaekker.push({ label: a === aar ? `${a} (indtil nu)` : String(a), antal: prAar.get(a) ?? 0 });
  }
  const nyeSaetning = `I ${aar} er der indtil nu kommet ${nyeIAar} nye shelters til, mod ${nyeSidsteAar} i hele ${aar - 1}.`;
  const helaarsSaetning = `${helaarsaabne.toLocaleString("da-DK")} er \u00e5bne hele \u00e5ret.`;

  return (
    <FaktaPage
      title="Shelters i Danmark"
      heroStat={`Der er ${total.toLocaleString("da-DK")} shelters i Danmark i ${aar}`}
      summary={`Danmark har ${total.toLocaleString("da-DK")} registrerede shelters fordelt p\u00e5 ${regions.length} regioner. ${regions[0]?.region ?? "Jylland"} har flest med ${regions[0]?.count ?? 0} shelters. ${facilities.gratis} shelters er gratis, og ${facilities.toilet} har toilet. ${helaarsSaetning} ${nyeSaetning}${avgRating ? ` Den gennemsnitlige Google-bed\u00f8mmelse er ${avgRating} ud af 5.` : ""}`}
      breakdownTitle="Shelters per region"
      breakdownRows={regions.map((r) => ({
        label: r.region,
        value: r.count,
        href: `/danmark/${canonicalRegionSlug(r.region)}`,
      }))}
      topSheltersTitle="Højest bedømte shelters i Danmark"
      topShelters={topShelters}
      faqItems={[
        { question: "Hvor mange shelters er der i Danmark?", answer: `Der er ${total} shelters registreret i Danmark p\u00e5 ShelterDK. Data stammer fra GeoFA, Naturstyrelsen og udinaturen.dk.` },
        { question: "Hvilken region har flest shelters?", answer: `${regions[0]?.region ?? "Jylland"} har flest shelters med ${regions[0]?.count ?? 0}, efterfulgt af ${regions[1]?.region ?? "Sj\u00e6lland"} (${regions[1]?.count ?? 0}) og ${regions[2]?.region ?? "Fyn"} (${regions[2]?.count ?? 0}).` },
        { question: "Er shelters i Danmark gratis?", answer: `${facilities.gratis} ud af ${total} shelters er gratis (f\u00f8rst-til-m\u00f8lle). De \u00f8vrige kan kr\u00e6ve booking eller et mindre gebyr.` },
        { question: "Hvor mange shelters har toilet?", answer: `${facilities.toilet} shelters i Danmark har toilet (vandskyllende eller muldtoilet).` },
        { question: "Kan man booke et shelter i Danmark?", answer: `Ja, ${facilities.bookbar} shelters kan bookes p\u00e5 forh\u00e5nd via udinaturen.dk eller book.naturstyrelsen.dk.` },
        { question: `Hvor mange nye shelters kom der i ${aar}?`, answer: `${nyeSaetning} T\u00e6llingen f\u00f8lger datoen, hvor shelteren blev registreret i GeoFA, kommunernes og Naturstyrelsens f\u00e6lles register over friluftsfaciliteter.` },
        { question: "Hvor mange shelters er \u00e5bne hele \u00e5ret?", answer: `${helaarsaabne} af ${total} shelters er registreret som hel\u00e5rs\u00e5bne. For mange af de \u00f8vrige oplyser ejeren ingen s\u00e6son, s\u00e5 tjek shelterets egen side f\u00f8r en vintertur.` },
        { question: "Hvad er den gennemsnitlige bed\u00f8mmelse?", answer: avgRating ? `Den gennemsnitlige Google-bed\u00f8mmelse for shelters i Danmark er ${avgRating} ud af 5.` : "Vi har endnu ikke nok data til at beregne en samlet gennemsnitsbed\u00f8mmelse." },
      ]}
      relatedLinks={[
        { label: "Bedste shelters", href: "/fakta/bedste-shelters" },
        { label: "Gratis shelters", href: "/fakta/gratis-shelters" },
        { label: "Faciliteter", href: "/fakta/shelters-med-faciliteter" },
        { label: "Nationalparker", href: "/fakta/shelters-i-nationalparker" },
        { label: "Shelter til cykeltur", href: "/shelter-til-cykeltur" },
        { label: "Shelter nær vand", href: "/shelter-naer-vand" },
        { label: "Shelter til familier", href: "/shelter-til-familier" },
        { label: "Handicapvenlige shelters", href: "/handicapvenlige-shelters" },
        { label: "Guide for begyndere", href: "/guides/shelter-for-begyndere-forste-tur" },
        { label: "Regler for shelter", href: "/guides/regler-for-shelter-og-teltning-i-danmark" },
        { label: "De bedste regioner", href: "/blog/de-bedste-regioner" },
        { label: "Shelter vs. teltplads", href: "/blog/shelter-vs-teltplads" },
      ]}
      datasetName="Shelters i Danmark - Komplet statistik"
      datasetDescription={`Opdateret statistik over alle ${total} shelters i Danmark`}
      canonicalPath={CANONICAL}
      variableMeasured={["shelter count", "facility availability", "Google rating", "new shelters per year"]}
      dataUpdatedAt={geofaTjek?.tjekketDato}
    >
      <section className="mb-12">
        <h2 className="font-serif text-xl font-bold text-primary mb-2">Nye shelters år for år</h2>
        <p className="text-sm text-primary/70 mb-4 leading-relaxed">
          {nyeSaetning} Tallene følger datoen, hvor shelteren blev registreret i GeoFA. Det er ikke
          nødvendigvis det år, den blev bygget: i {FOERSTE_AAR - 1} lagde kommunerne deres eksisterende pladser
          ind i registret på én gang.
        </p>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-primary/10">
                <th className="py-2 pr-4 text-sm font-semibold text-primary/70">Registreret</th>
                <th className="py-2 text-sm font-semibold text-primary/70 text-right">Nye shelters</th>
              </tr>
            </thead>
            <tbody>
              {aarRaekker.map((r) => (
                <tr key={r.label} className="border-b border-primary/5">
                  <td className="py-2 pr-4 text-sm text-primary">{r.label}</td>
                  <td className="py-2 text-sm text-primary font-medium text-right">{r.antal}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {geofaTjek && (
          <p className="mt-4 text-sm text-primary/70 leading-relaxed">
            Den {formatDato(geofaTjek.tjekketDato)} slåede vi alle {geofaTjek.tjekket.toLocaleString("da-DK")} shelters
            op i GeoFA igen. {geofaTjek.ok.toLocaleString("da-DK")} stod uændret, som shelter, samme sted og med
            de samme faciliteter. Dem er markeret &quot;Tjekket mod GeoFA&quot; på deres egen side.
          </p>
        )}
      </section>
    </FaktaPage>
  );
}
