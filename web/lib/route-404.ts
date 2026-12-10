/**
 * Hjaelpere til ruter der afgoer 404 selv (dynamicParams = true).
 *
 * Siderne genopfriskes hver dag (ISR). Svarer et opslag med en tom liste
 * fordi Supabase fejlede, maa det ikke blive til et 404, for det gemmes i
 * et doegn. En kastet fejl faar derimod ISR til at beholde den gamle side.
 */

/** PostgRESTs kode naar .single() ikke finder en raekke. */
const INGEN_RAEKKE = "PGRST116";

export function erIngenRaekke(error: { code?: string } | null | undefined): boolean {
  return error?.code === INGEN_RAEKKE;
}

/**
 * Kandidatlister (regioner, kommuner, byer) er aldrig tomme i virkeligheden.
 * Er de tomme, fejlede opslaget, og det skal kaste i stedet for at give 404.
 */
export function kraevKandidater<T>(liste: T[], hvad: string): T[] {
  if (liste.length === 0) {
    throw new Error(`Listen over ${hvad} er tom; opslaget fejlede formentlig`);
  }
  return liste;
}
