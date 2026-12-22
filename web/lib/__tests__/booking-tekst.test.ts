import { describe, expect, it } from "vitest";
import { bookingFakta, bookingSaetning, bookingVej } from "@/lib/booking-tekst";

const vej = (o: Partial<Parameters<typeof bookingVej>[0]>) =>
  bookingVej({ harShelterDkBooking: false, bookingUrl: null, kraeverBooking: false, ...o });

describe("bookingVej", () => {
  it("ShelterDK-enheder vinder over alt andet", () => {
    expect(vej({ harShelterDkBooking: true, bookingUrl: "https://x.dk", kraeverBooking: true })).toBe("shelterdk");
  });
  it("et eksternt link", () => {
    expect(vej({ bookingUrl: "https://book.naturstyrelsen.dk/sted/x", kraeverBooking: true })).toBe("link");
  });
  it("kraever booking uden link er IKKE foerst-til-moelle", () => {
    expect(vej({ kraeverBooking: true })).toBe("kontakt");
    expect(vej({ kraeverBooking: true, fallbackHint: "naturstyrelsen" })).toBe("naturstyrelsen_soeg");
  });
  it("ellers foerst-til-moelle", () => {
    expect(vej({})).toBe("foerst_til_moelle");
    expect(vej({ bookingUrl: "www.uden-protokol.dk" })).toBe("foerst_til_moelle");
  });
});

describe("bookingSaetning", () => {
  it("naevner kun ShelterDK naar shelteren kan bookes hos os", () => {
    expect(bookingSaetning("shelterdk")).toBe("som kan bookes via ShelterDK");
    for (const v of ["link", "naturstyrelsen_soeg", "kontakt", "foerst_til_moelle"] as const) {
      expect(bookingSaetning(v, "https://friluftsdata.dk/x")).not.toMatch(/ShelterDK/);
    }
  });
  it("navngiver udbyderen ud fra linket eller den gemte udbyder", () => {
    expect(bookingSaetning("link", "https://book.naturstyrelsen.dk/sted/x")).toBe("som bookes via Naturstyrelsen");
    expect(bookingSaetning("link", "https://udinaturen.dk/facilitet/?id=1")).toBe("som bookes via udinaturen.dk");
    expect(bookingSaetning("link", "https://friluftsdata.dk/x", "kommune")).toBe("som bookes via kommunen");
    expect(bookingSaetning("link", "https://friluftsdata.dk/x")).toBe("som bookes via et eksternt bookingsystem");
    expect(bookingSaetning("link", "https://www.bookenshelter.dk/a/b", "private")).toBe("som bookes via bookenshelter.dk");
  });
  it("kontakt-tilfaeldet", () => {
    expect(bookingSaetning("kontakt")).toBe("som skal bookes hos ejeren");
  });
});

describe("bookingFakta", () => {
  it("kraever booking uden link siges i Fakta-boksen", () => {
    expect(bookingFakta("kontakt")).toBe("Kræver booking (kontakt ejeren)");
    expect(bookingFakta("foerst_til_moelle")).toBe("Første til mølle (ingen reservation)");
  });
});
