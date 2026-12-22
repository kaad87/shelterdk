// Hvordan et shelter bookes, sagt eet sted, saa "Kort fortalt" og Fakta-boksen
// ikke kan sige hver sin ting. Foer 22/12 2026 stod der "via ShelterDK eller
// tilknyttet booking" paa alle bookbare shelters, ogsaa dem der slet ikke kan
// bookes hos os, og Fakta-boksen skrev "Foerste til moelle" paa shelters der
// kraever booking men ikke har et link.

import { inferProviderFromUrl } from "@shared/lib/shelter-detail";

export type BookingVej =
  | "shelterdk" // egne bookingenheder: bookes her paa siden
  | "link" // eksternt bookinglink
  | "naturstyrelsen_soeg" // kraever booking, intet direkte link: soeg paa book.naturstyrelsen.dk
  | "kontakt" // kraever booking, intet link: kontakt ejeren
  | "foerst_til_moelle";

export function bookingVej(input: {
  harShelterDkBooking: boolean;
  bookingUrl: string | null | undefined;
  kraeverBooking: boolean;
  fallbackHint?: "naturstyrelsen" | null;
}): BookingVej {
  if (input.harShelterDkBooking) return "shelterdk";
  const url = (input.bookingUrl ?? "").trim();
  if (/^https?:\/\//i.test(url)) return "link";
  if (!input.kraeverBooking) return "foerst_til_moelle";
  return input.fallbackHint === "naturstyrelsen" ? "naturstyrelsen_soeg" : "kontakt";
}

// Bookingplatforme vi kan navngive ud fra linket. Maalt 22/12 2026:
// bookenshelter.dk er 143 af ~420 eksterne links.
const PLATFORME: [RegExp, string][] = [[/(^|\.)bookenshelter\.dk$/i, "bookenshelter.dk"]];

function udbyderNavn(bookingUrl: string | null | undefined, gemtUdbyder?: string | null): string {
  const url = (bookingUrl ?? "").trim();
  try {
    const vaert = new URL(url).hostname;
    for (const [moenster, navn] of PLATFORME) if (moenster.test(vaert)) return navn;
  } catch {
    // intet eller ugyldigt link: falder tilbage paa udbyderen
  }
  const udbyder = gemtUdbyder || inferProviderFromUrl(url || null);
  switch (udbyder) {
    case "naturstyrelsen":
      return "Naturstyrelsen";
    case "udinaturen":
      return "udinaturen.dk";
    case "kommune":
      return "kommunen";
    default:
      // "ejerens bookingside" passede ikke: de fleste er faelles platforme.
      return "et eksternt bookingsystem";
  }
}

/** Sidste led i "Kort fortalt"-saetningen. */
export function bookingSaetning(
  vej: BookingVej,
  bookingUrl?: string | null,
  gemtUdbyder?: string | null
): string {
  switch (vej) {
    case "shelterdk":
      return "som kan bookes via ShelterDK";
    case "link":
      return `som bookes via ${udbyderNavn(bookingUrl, gemtUdbyder)}`;
    case "naturstyrelsen_soeg":
      return "som bookes via Naturstyrelsen";
    case "kontakt":
      return "som skal bookes hos ejeren";
    case "foerst_til_moelle":
      return "som typisk fungerer efter først-til-mølle-princippet";
  }
}

/** Vaerdien ud for "Booking" i Fakta-boksen. */
export function bookingFakta(vej: BookingVej): string {
  switch (vej) {
    case "shelterdk":
      return "Bookbart via ShelterDK";
    case "link":
      return "Direkte link til booking (se nedenfor)";
    case "naturstyrelsen_soeg":
      return "Bookes på book.naturstyrelsen.dk";
    case "kontakt":
      return "Kræver booking (kontakt ejeren)";
    case "foerst_til_moelle":
      return "Første til mølle (ingen reservation)";
  }
}
