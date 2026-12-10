import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { kraevKandidater, erIngenRaekke } from "../route-404";

const WEB_ROOT = path.resolve(__dirname, "..", "..");

describe("kraevKandidater", () => {
  it("giver listen tilbage naar den har indhold", () => {
    expect(kraevKandidater(["Jylland"], "regioner")).toEqual(["Jylland"]);
  });

  it("kaster naar listen er tom, saa ISR beholder den gamle side", () => {
    // En tom kandidatliste betyder at opslaget fejlede: der findes altid
    // regioner, kommuner og byer. Et 404 her ville blive gemt i et doegn.
    expect(() => kraevKandidater([], "regioner")).toThrow(/regioner/);
  });
});

describe("erIngenRaekke", () => {
  it("genkender PostgRESTs 'ingen raekke' fra .single()", () => {
    expect(erIngenRaekke({ code: "PGRST116" })).toBe(true);
  });

  it("er false for rigtige fejl og for ingen fejl", () => {
    expect(erIngenRaekke({ code: "57014" })).toBe(false);
    expect(erIngenRaekke(null)).toBe(false);
  });
});

// dynamicParams = false gjorde siderne til 404 efter revalidatePath, indtil
// naeste deploy (Next 14.2: NoFallbackError uden cache-entry). Med true skal
// 404 afgoeres i generateMetadata, ellers svarer en ukendt slug 200 med en
// tom skal (notFound() fra render-traeet kommer efter at streamen er begyndt).
const RUTER = [
  "danmark/[region]/[municipality]/[shelter_slug]",
  "danmark/[region]/[municipality]",
  "danmark/[region]",
  "by/[by_slug]",
  "omraade/[slug]",
  "ruteplanner/[slug]",
  "ruteplanner/region/[region]",
  "handicapvenlige-shelters/[region]",
  "shelter-booking/[region]",
  "shelter-med-vand/[region]",
  "shelter-med-baalplads/[region]",
  "shelter-med-bruser/[region]",
  "shelter-med-strand/[region]",
  "shelter-med-toilet/[region]",
  "shelter-med-hund/[region]",
];

describe.each(RUTER)("%s", (rute) => {
  const kode = readFileSync(path.join(WEB_ROOT, "app/(site)", rute, "page.tsx"), "utf8")
    .replace(/\/\/[^\n]*/g, "")
    .replace(/\/\*[\s\S]*?\*\//g, "");

  it("har dynamicParams = true", () => {
    expect(kode).toMatch(/export const dynamicParams = true/);
    expect(kode).not.toMatch(/export const dynamicParams = false/);
  });

  it("kalder notFound() i generateMetadata og i siden", () => {
    const start = kode.indexOf("export async function generateMetadata");
    const meta = kode.slice(start, kode.indexOf("export default", start));
    expect(meta).toMatch(/notFound\(\)/);
    expect(kode.slice(kode.indexOf("export default"))).toMatch(/notFound\(\)/);
  });
});
