import { createClient } from "@supabase/supabase-js";
import type { AffiliateProduct } from "@/lib/affiliate-products";
import { rentNavn } from "@/lib/produktnavn";
import { anvendPrisfald } from "@/lib/prisfald-opslag";

function getServiceClient() {
  return createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, {
    auth: { persistSession: false },
  });
}

export interface BuyingGuide {
  id: string;
  slug: string;
  title: string;
  category: string;
  intro: string | null;
  body_md: string | null;
  sources: { title: string; url: string }[] | null;
  faq: { q: string; a: string }[] | null;
  seo_title: string | null;
  seo_description: string | null;
  hero_image_url: string | null;
  status: "draft" | "published";
  last_reviewed_at: string | null;
  author: string | null;
  parent_slug: string | null;
  updated_at: string;
  created_at: string;
}

export interface GuideEntryWithProduct {
  id: string;
  rank: number;
  award_label: string | null;
  editorial_note: string;
  pros: string[];
  cons: string[];
  score: number | null;
  best_for: string | null;
  product: AffiliateProduct & { specs?: Record<string, unknown> | null };
}

/** Sortér entries efter rank; demotér udsolgte/blokerede til bunden (behold dem). */
export function rankGuideEntries(entries: GuideEntryWithProduct[]): GuideEntryWithProduct[] {
  const available = (e: GuideEntryWithProduct) => e.product.in_stock && !e.product.is_blocked;
  return [...entries].sort((a, b) => {
    const av = available(a) ? 0 : 1;
    const bv = available(b) ? 0 : 1;
    if (av !== bv) return av - bv;
    return a.rank - b.rank;
  });
}

/** Prædikater der betegner guidens hovedvinder — flyttes til et levende produkt. */
const DEFAULT_TOP_AWARD = "Vores valg";
const TOP_AWARDS = [/^vores valg$/i, /^bedst i test$/i, /^testvinder$/i, /^redaktionens valg$/i];

/**
 * Den vare siden udpeger som foerstevalg, eller null hvis den ikke udpeger én.
 *
 * Findes fordi to steder regnede det ud hver for sig og blev uenige.
 * resolveAwards nedenfor giver topprædikatet til den hoejest scorende vare paa
 * lager, mens getGuideTeasers tog den foerste efter rank. For fire guider var
 * det to forskellige varer, og hub-kortene og llms.txt navngav derfor et andet
 * foerstevalg end selve siden. Det skete for campingstol i det oejeblik to
 * entries blev fjernet, saa en anden vare blev foerst efter rank.
 *
 * llms.txt er det faktaark AI-assistenter laeser, saa en selvmodsigelse der er
 * vaerre end en manglende oplysning: derfor null frem for et gaet, naar siden
 * ikke selv kan vise et foerstevalg.
 */
export interface VinderKandidat {
  rank: number;
  score: number | null;
  award_label: string | null;
  /** Kan koebes lige nu: paa lager og ikke blokeret. */
  tilgaengelig: boolean;
}

export function vaelgVinder<T extends VinderKandidat>(entries: T[]): T | null {
  const efterRank = (a: T, b: T) => a.rank - b.rank;
  const levende = entries.filter((e) => e.tilgaengelig);
  if (!levende.length) return null;

  const medTop = levende
    .filter((e) => TOP_AWARDS.some((re) => re.test((e.award_label ?? "").trim())))
    .sort(efterRank);
  if (medTop.length) return medTop[0];

  // Samme arvefoelge som resolveAwards: hoejeste score blandt dem uden
  // praedikat. Er der ingen, viser siden intet foerstevalg, og saa skal der
  // heller ikke staa et i llms.txt.
  const arvinger = levende
    .filter((e) => !e.award_label)
    .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity) || efterRank(a, b));
  return arvinger[0] ?? null;
}

/**
 * Prædikater må aldrig sidde på noget, man ikke kan købe.
 *
 * Guidernes picks er statiske, mens feed'et er levende: da 37 produkter forsvandt
 * fra forhandlernes feeds, blev "Bedst i test" hængende på varer, der havde været
 * udsolgt i op til 162 dage — og /bedste/campingstol udpegede to forskellige
 * vindere på samme side. Her løses det ved render-tid, så det ikke kan rådne igen:
 * udsolgte mister deres prædikat, og topprædikatet gives til det højest scorende
 * produkt, der faktisk er på lager og ikke allerede har et.
 */
export function resolveAwards(entries: GuideEntryWithProduct[]): GuideEntryWithProduct[] {
  const available = (e: GuideEntryWithProduct) => e.product.in_stock && !e.product.is_blocked;
  const isTop = (label: string | null) => !!label && TOP_AWARDS.some((re) => re.test(label.trim()));

  // Topprædikatet mangler enten fordi det sidder på noget udsolgt, eller fordi
  // produktet er slettet helt (afmeldt fra forhandlerens feed). Begge dele skal
  // ende samme sted: svarkapslen udnævner altid et førstevalg, så badgen skal
  // sige det samme.
  const hasLivingTop = entries.some((e) => isTop(e.award_label) && available(e));
  const vacantTop = hasLivingTop
    ? null
    : entries.find((e) => isTop(e.award_label))?.award_label ?? DEFAULT_TOP_AWARD;

  const heir = vacantTop
    ? entries
        .filter((e) => available(e) && !e.award_label)
        .sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity))[0] ?? null
    : null;

  return entries.map((e) => {
    if (!available(e)) return e.award_label === null ? e : { ...e, award_label: null };
    if (heir && e.id === heir.id) return { ...e, award_label: vacantTop };
    return e;
  });
}

const PRODUCT_COLS =
  "id, retailer, brand, product_name, display_name, display_brand, ean, description, category_mapped, price, price_original, discount_pct, in_stock, stock_count, image_url:visningsbillede, affiliate_url, is_blocked, shipping_cost, updated_at, last_seen_at, specs";

export async function getPublishedGuides(): Promise<BuyingGuide[]> {
  const sb = getServiceClient();
  const { data } = await sb
    .from("buying_guides")
    .select("*")
    .eq("status", "published")
    .order("updated_at", { ascending: false });
  return (data as BuyingGuide[]) ?? [];
}

export async function getPublishedGuideSlugs(): Promise<string[]> {
  return (await getPublishedGuides()).map((g) => g.slug);
}

export async function getGuideBySlug(
  slug: string
): Promise<{ guide: BuyingGuide; entries: GuideEntryWithProduct[] } | null> {
  const sb = getServiceClient();
  const { data: guide } = await sb
    .from("buying_guides")
    .select("*")
    .eq("slug", slug)
    .eq("status", "published")
    .maybeSingle();
  if (!guide) return null;

  const { data: rawEntries } = await sb
    .from("buying_guide_entries")
    .select("id, rank, award_label, editorial_note, pros, cons, score, best_for, affiliate_product_id")
    .eq("guide_id", guide.id);

  const ids = (rawEntries ?? []).map((e) => e.affiliate_product_id as string);
  if (ids.length === 0) return { guide: guide as BuyingGuide, entries: [] };

  const { data: products } = await sb.from("affiliate_products").select(PRODUCT_COLS).in("id", ids);
  // Feedets foer-pris byttes ud med vores egen her, ved laesning, saa
  // overblik, tabel, produktkort og /grej-siderne alle viser det samme og
  // ingen af dem kan vise butikkens paastand. Maalt 16/11 2026: 40 af 360
  // guidekort viste en rabat vi aldrig havde set opstaa. Se lib/prisfald.ts.
  const medFald = await anvendPrisfald((products ?? []) as GuideEntryWithProduct["product"][]);
  const byId = new Map<string, GuideEntryWithProduct["product"]>(medFald.map((p) => [p.id, p]));

  const entries: GuideEntryWithProduct[] = (rawEntries ?? [])
    .map((e) => {
      const product = byId.get(e.affiliate_product_id as string);
      if (!product) return null;
      return {
        id: e.id as string,
        rank: e.rank as number,
        award_label: (e.award_label as string | null) ?? null,
        editorial_note: (e.editorial_note as string | null) ?? "",
        pros: (e.pros as string[] | null) ?? [],
        cons: (e.cons as string[] | null) ?? [],
        score: (e.score as number | null) ?? null,
        best_for: (e.best_for as string | null) ?? null,
        product,
      } satisfies GuideEntryWithProduct;
    })
    .filter((e): e is GuideEntryWithProduct => e !== null);

  return { guide: guide as BuyingGuide, entries: resolveAwards(rankGuideEntries(entries)) };
}

export interface GuideTeaser {
  winnerName: string | null;
  winnerScore: number | null;
  minPrice: number | null;
  /** Højeste pris blandt de købbare — llms.txt angiver prisspænd. */
  maxPrice: number | null;
  /** Antal produkter der kan købes lige nu. */
  buyable: number;
  /** Foerstevalgets best_for, saa llms.txt kan baere begrundelsen med. */
  winnerReason: string | null;
}

/**
 * Førstevalg + prisspænd pr. guide til hub-kortene — én batch-query for
 * alle guides (rank/score + live-pris fra produkterne).
 */
export async function getGuideTeasers(guideIds: string[]): Promise<Map<string, GuideTeaser>> {
  const out = new Map<string, GuideTeaser>();
  if (guideIds.length === 0) return out;
  const sb = getServiceClient();
  const { data: entries } = await sb
    .from("buying_guide_entries")
    .select("guide_id, rank, score, award_label, best_for, affiliate_product_id")
    .in("guide_id", guideIds);
  if (!entries || entries.length === 0) return out;
  const ids = [...new Set(entries.map((e) => e.affiliate_product_id))];
  const { data: products } = await sb
    .from("affiliate_products")
    // brand + display_* skal med, fordi rentNavn() sætter mærket foran, og
    // 203 af guide-varerne har intet brand-felt.
    .select("id, product_name, brand, display_name, display_brand, price, in_stock, is_blocked")
    .in("id", ids);
  const byId = new Map((products ?? []).map((p) => [p.id, p]));
  for (const gid of guideIds) {
    const ge = entries
      .filter((e) => e.guide_id === gid)
      .sort((a, b) => a.rank - b.rank);
    const available = ge.filter((e) => {
      const pr = byId.get(e.affiliate_product_id);
      return pr && pr.in_stock && !pr.is_blocked;
    });
    // Samme udregning som siden selv. Var `available[0]`, altsaa den foerste
    // efter rank, og det gav et andet foerstevalg end badgen paa siden.
    const winner = vaelgVinder(
      ge.map((e) => {
        const pr = byId.get(e.affiliate_product_id);
        return {
          ...e,
          tilgaengelig: !!pr && pr.in_stock && !pr.is_blocked,
        };
      })
    );
    const winnerProduct = winner ? byId.get(winner.affiliate_product_id) : null;
    const prices = available
      .map((e) => byId.get(e.affiliate_product_id)?.price)
      .filter((n): n is number => typeof n === "number");
    out.set(gid, {
      winnerName: winnerProduct ? rentNavn(winnerProduct) : null,
      winnerScore: winner?.score ?? null,
      winnerReason: (winner as { best_for?: string | null } | null)?.best_for ?? null,
      minPrice: prices.length ? Math.min(...prices) : null,
      maxPrice: prices.length ? Math.max(...prices) : null,
      buyable: available.length,
    });
  }
  return out;
}
