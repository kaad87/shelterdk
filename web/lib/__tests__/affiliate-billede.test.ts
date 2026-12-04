import { describe, it, expect } from "vitest";
import { brugbartBillede, butiksside, filnavnLighed, ogBillede } from "../affiliate-billede";

/**
 * URL'erne herunder er de faktiske vaerdier fra feedet den 14. november 2026.
 * De doede er verificeret med GET (ikke kun HEAD) og svarede alle 404; de
 * levende svarede alle 200. Se lib/affiliate-billede.ts for maalingen.
 */
const DOEDE = [
  "https://backpackerlife.dk/wp-content/uploads/2025/02/Dry-bag-med-kompression- - -Sea-to-Summit-Evac- - -8-liter-1-1.png",
  "https://backpackerlife.dk/wp-content/uploads/2023/03/Dunsovepose- - -Nordisk-Phantom-220- - -Left-Zip- - -XL.png",
  "https://backpackerlife.dk/wp-content/uploads/2025/10/Gaiters- - -Black-Diamond-Frontpoint-GTX-V2- - -Sort-6.png",
  "https://backpackerlife.dk/wp-content/uploads/2022/02/Spork- - -Light-My-Fire-Original-BIO-8.jpg",
  "https://backpackerlife.dk/wp-content/uploads/2025/06/Vandrestave- - -Highlander-Mull-4.jpg",
];

const LEVENDE = [
  "https://backpackerlife.dk/wp-content/uploads/2023/10/Stol-Treklife-High-back-UL-Chair-1.jpg",
  "https://backpackerlife.dk/wp-content/uploads/2022/01/Vandresokker-Highlander-Crusader-Groen-1.png",
];

describe("brugbartBillede", () => {
  it("kasserer hver eneste af de URL'er der faktisk var doede", () => {
    for (const u of DOEDE) expect(brugbartBillede(u)).toBeNull();
  });

  it("beholder de URL'er der faktisk virkede", () => {
    for (const u of LEVENDE) expect(brugbartBillede(u)).toBe(u);
  });

  it("kasserer tom, kun-mellemrum og manglende", () => {
    expect(brugbartBillede("")).toBeNull();
    expect(brugbartBillede("   ")).toBeNull();
    expect(brugbartBillede(null)).toBeNull();
    expect(brugbartBillede(undefined)).toBeNull();
  });

  it("trimmer uden at kassere", () => {
    expect(brugbartBillede("  https://x.dk/a.jpg  ")).toBe("https://x.dk/a.jpg");
  });

  it("roerer ikke et KODET mellemrum", () => {
    // %20 er en gyldig, fungerende URL. Kasserede vi den, ville vi smide
    // billeder vaek fra enhver butik der koder sine filnavne korrekt.
    const u = "https://x.dk/Dry%20bag.jpg";
    expect(brugbartBillede(u)).toBe(u);
  });

  it("fanger ogsaa tabulator og linjeskift", () => {
    // Et feed kan sende hvad som helst. Alle hvide tegn er lige ugyldige i
    // en URL, og et linjeskift midt i en sti er lige saa doedt som et
    // mellemrum — men ville slippe igennem en regel der kun saa efter " ".
    expect(brugbartBillede("https://x.dk/a\tb.jpg")).toBeNull();
    expect(brugbartBillede("https://x.dk/a\nb.jpg")).toBeNull();
  });

  it("gaelder alle forhandlere, ikke kun backpackerlife", () => {
    // Reglen er RFC 3986, ikke en kendsgerning om én butik. Naesten alle
    // doede URL'er er backpackerlifes i dag, men den naeste butik der
    // bygger filnavne ud af varetitler skal daekkes uden en kodeaendring.
    expect(brugbartBillede("https://outmore.dk/media/Telt - 2 personer.jpg")).toBeNull();
  });
});

describe("butiksside", () => {
  it("laeser butikkens side ud af partner-ads-linket uden at roere linket", () => {
    const link =
      "https://www.partner-ads.com/dk/klikbanner.php?partnerid=1&bannerid=2&htmlurl=https://backpackerlife.dk/produkt/stol-treklife-low-back-ul-chair/";
    expect(butiksside(link)).toBe("https://backpackerlife.dk/produkt/stol-treklife-low-back-ul-chair/");
  });

  it("afkoder en procentkodet htmlurl", () => {
    const link =
      "https://www.partner-ads.com/dk/klikbanner.php?bannerid=2&htmlurl=https%3A%2F%2Fwww.outmore.dk%2Fledlenser-p5%3Fa%3D1";
    expect(butiksside(link)).toBe("https://www.outmore.dk/ledlenser-p5?a=1");
  });

  it("giver null uden htmlurl, saa scriptet aldrig henter selve tracking-linket", () => {
    expect(butiksside("https://www.partner-ads.com/dk/klikbanner.php?bannerid=2")).toBeNull();
    expect(butiksside("https://example.com/produkt")).toBeNull();
    expect(butiksside(null)).toBeNull();
    expect(butiksside("ikke en url")).toBeNull();
  });

  it("afviser andet end http(s)", () => {
    expect(butiksside("https://x.dk/k.php?htmlurl=javascript:alert(1)")).toBeNull();
  });
});

describe("ogBillede", () => {
  const side = "https://backpackerlife.dk/produkt/stol-treklife-low-back-ul-chair/";

  it("finder og:image og procentkoder ikke-ASCII i filnavnet", () => {
    // Faktisk tag fra backpackerlife den 4. december 2026.
    const html =
      '<meta property="og:image" content="https://backpackerlife.dk/wp-content/uploads/2023/10/Stol-–-Treklife-Low-back-UL-Chair-3-1.jpg" />';
    expect(ogBillede(html, side)).toBe(
      "https://backpackerlife.dk/wp-content/uploads/2023/10/Stol-%E2%80%93-Treklife-Low-back-UL-Chair-3-1.jpg"
    );
  });

  it("taaler at content staar foer property", () => {
    const html = "<meta content='https://cdn.x.dk/a.jpg' property='og:image'>";
    expect(ogBillede(html, side)).toBe("https://cdn.x.dk/a.jpg");
  });

  it("tager ikke og:image:width for billedet", () => {
    const html =
      '<meta property="og:image:width" content="1080" /><meta property="og:image" content="https://x.dk/b.png" />';
    expect(ogBillede(html, side)).toBe("https://x.dk/b.png");
  });

  it("loeser en relativ adresse mod siden og afkoder &amp;", () => {
    const html = '<meta property="og:image" content="/img/c.jpg?w=1&amp;h=2">';
    expect(ogBillede(html, side)).toBe("https://backpackerlife.dk/img/c.jpg?w=1&h=2");
  });

  it("giver null uden og:image", () => {
    expect(ogBillede("<html><head></head></html>", side)).toBeNull();
  });
});

describe("filnavnLighed", () => {
  // Faktiske par fra backpackerlife den 4. december 2026.
  const stanley = "Termokop - Stanley Everyday Camp Mug - 0,35L";

  it("afviser kruset sides og:image, der er en termoflaske", () => {
    const flaske =
      "https://backpackerlife.dk/wp-content/uploads/2024/01/Termoflaske-%E2%80%93-Stanley-Legendary-Classic-Bottle-%E2%80%93-0.94L-Blaa-4.jpg";
    expect(filnavnLighed(flaske, stanley)).toBeLessThan(0.5);
  });

  it("godtager galleriets billede af selve kruset", () => {
    const krus =
      "https://backpackerlife.dk/wp-content/uploads/2024/01/Termokop-%E2%80%93-Stanley-Legendary-Camp-Mug-%E2%80%93-035L-2.png";
    expect(filnavnLighed(krus, stanley)).toBeGreaterThanOrEqual(0.5);
  });

  it("omskriver aeoeaa som WordPress goer i filnavne", () => {
    const wiz =
      "https://backpackerlife.dk/wp-content/uploads/2025/03/Pandelampe-til-boern-%E2%80%93-Black-Diamond-Wiz-11.png";
    expect(filnavnLighed(wiz, "Pandelampe til børn  -  Black Diamond Wiz")).toBe(1);
  });

  it("ser bort fra mappenavne, stoerrelsessuffiks og filendelse", () => {
    const u = "https://x.dk/wp-content/uploads/2023/10/Stol-Treklife-Low-back-UL-Chair-3-1-1080x1080.jpg";
    expect(filnavnLighed(u, "Stol - Treklife Low-back UL Chair")).toBe(1);
  });

  it("giver 0 for et filnavn uden varens ord", () => {
    expect(filnavnLighed("https://x.dk/Original-65-1.jpg", "Vandrestave - Black Diamond Trail Vista FLZ")).toBe(0);
  });

  it("giver 0 for et navn uden brugbare ord og for en ugyldig URL", () => {
    expect(filnavnLighed("https://x.dk/a.jpg", "- 12 -")).toBe(0);
    expect(filnavnLighed("ikke en url", "Stanley Camp Mug")).toBe(0);
  });
});
