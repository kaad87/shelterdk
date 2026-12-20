import { createPublicClient } from "@/utils/supabase/server-public";

// Resultatet af geofa_gentjek.py, gemt i shelter_geofa_checks (migration 070).
// Tabellen roerer aldrig shelters; se migrationen for hvorfor.

export type GeofaStatus =
  | "ok"
  | "afvigelse"
  | "aflyst"
  | "kladde"
  | "type_aendret"
  | "nyt_id"
  | "vaek";

/**
 * Datoen siden maa kalde "tjekket mod GeoFA": kun naar shelteren blev fundet
 * gaeldende, som shelter, samme sted og med de samme faciliteter. Ved enhver
 * anden status er der intet at vise, og fejl giver null (badgen falder
 * tilbage til sidens egen dato; det maa aldrig vaelte shelter-siden).
 */
export async function getGeofaTjekketDato(shelterId: string): Promise<string | null> {
  try {
    const { data, error } = await createPublicClient()
      .from("shelter_geofa_checks")
      .select("checked_at, status")
      .eq("shelter_id", shelterId)
      .maybeSingle();
    if (error || !data) return null;
    return data.status === "ok" ? (data.checked_at as string) : null;
  } catch {
    return null;
  }
}

export interface GeofaTjekOversigt {
  /** Nyeste tjek-dato (ISO). */
  tjekketDato: string;
  /** Antal shelters tjekket i alt. */
  tjekket: number;
  /** Heraf bekraeftet uaendret i GeoFA. */
  ok: number;
}

/** Til fakta-siden. Null hvis intet tjek er koert endnu eller opslaget fejler. */
export async function getGeofaTjekOversigt(): Promise<GeofaTjekOversigt | null> {
  try {
    const supabase = createPublicClient();
    const [nyeste, alle, ok] = await Promise.all([
      supabase
        .from("shelter_geofa_checks")
        .select("checked_at")
        .order("checked_at", { ascending: false })
        .limit(1)
        .maybeSingle(),
      supabase.from("shelter_geofa_checks").select("shelter_id", { count: "exact", head: true }),
      supabase
        .from("shelter_geofa_checks")
        .select("shelter_id", { count: "exact", head: true })
        .eq("status", "ok"),
    ]);
    if (nyeste.error || alle.error || ok.error || !nyeste.data) return null;
    return {
      tjekketDato: nyeste.data.checked_at as string,
      tjekket: alle.count ?? 0,
      ok: ok.count ?? 0,
    };
  } catch {
    return null;
  }
}
