import { describe, it, expect } from "vitest";
import { guideHealth, type HealthInput } from "@/lib/guide-health";

const NOW = new Date("2026-09-21T12:00:00Z");
const base: HealthInput = {
  slug: "telt",
  lastReviewedAt: "2026-09-01",
  entries: [
    { inStock: true, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: "Vores valg", retailer: "backpackerlife" },
    { inStock: true, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: null, retailer: "backpackerlife" },
    { inStock: true, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: null, retailer: "outmore" },
    { inStock: true, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: null, retailer: "outdoortid" },
  ],
};

describe("guideHealth", () => {
  it("melder alt godt når produkterne er på lager og gennemgangen er frisk", () => {
    const h = guideHealth(base, NOW);
    expect(h.dead).toBe(0);
    expect(h.problems).toEqual([]);
  });

  it("tæller udsolgte og blokerede som døde", () => {
    const h = guideHealth({ ...base, entries: [
      { inStock: false, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: null, retailer: "outmore" },
      { inStock: true, isBlocked: true, lastSeenAt: "2026-09-21", awardLabel: null, retailer: "outmore" },
      ...base.entries.slice(2),
    ] }, NOW);
    expect(h.dead).toBe(2);
  });

  it("advarer når guiden har under fire produkter der kan købes", () => {
    const h = guideHealth({ ...base, entries: base.entries.map((e, i) => (i < 2 ? { ...e, inStock: false } : e)) }, NOW);
    expect(h.problems).toContain("kun 2 produkter kan købes");
  });

  it("advarer om produkter der har været ude af feedet længe", () => {
    const h = guideHealth({ ...base, entries: [{ ...base.entries[0], inStock: false, lastSeenAt: "2026-04-12" }, ...base.entries.slice(1)] }, NOW);
    expect(h.problems.some((p) => /afmeldt/.test(p))).toBe(true);
  });

  it("advarer når gennemgangen er over 120 dage gammel", () => {
    const h = guideHealth({ ...base, lastReviewedAt: "2026-04-01" }, NOW);
    expect(h.problems.some((p) => /gennemgået/.test(p))).toBe(true);
  });

  it("tier om prædikater på udsolgte varer — resolveAwards fjerner dem ved render", () => {
    // Blev tidligere meldt som et problem og udløste på 10 af 30 guider. Et
    // vagtjob der mailer hver dag om noget brugeren ikke kan se, bliver
    // ignoreret, og så fanger det heller ikke det der betyder noget.
    const h = guideHealth({ ...base, entries: [
      { ...base.entries[0], inStock: false },
      ...base.entries.slice(1),
    ] }, NOW);
    expect(h.problems.some((p) => /prædikat/.test(p))).toBe(false);
  });

  it("advarer når siden ikke kan vise et førstevalg", () => {
    // resolveAwards giver topprædikatet til den højest scorende vare på lager
    // UDEN prædikat. Har alle et, er der ingen arvtager, og siden står uden
    // "Vores valg". Det skete på tarp, telt og drikkedunk, da de afmeldte
    // varer med topprædikatet blev slettet.
    const h = guideHealth({ ...base, entries: [
      { ...base.entries[0], inStock: false, awardLabel: "Vores valg" },
      { ...base.entries[1], awardLabel: "Bedst til prisen" },
      { ...base.entries[2], awardLabel: "Bedste letvægt" },
      { ...base.entries[3], awardLabel: "Bedste premium" },
    ] }, NOW);
    expect(h.problems.some((p) => /f[øo]rstevalg/.test(p))).toBe(true);
    expect(h.canShowTopAward).toBe(false);
  });

  it("tier når en vare på lager kan arve førstevalget", () => {
    const h = guideHealth({ ...base, entries: [
      { ...base.entries[0], inStock: false, awardLabel: "Vores valg" },
      ...base.entries.slice(1),
    ] }, NOW);
    expect(h.canShowTopAward).toBe(true);
    expect(h.problems.some((p) => /f[øo]rstevalg/.test(p))).toBe(false);
  });

  it("tier når førstevalget allerede sidder på en vare der kan købes", () => {
    expect(guideHealth(base, NOW).canShowTopAward).toBe(true);
  });

  it("markerer koncentration som en risiko, men alarmerer ikke om den", () => {
    // 25 af 30 guider overskrider grænsen i dag. Stod den i problems, ville
    // vagtjobbet maile om dem alle hver morgen og blive slået fra.
    const h = guideHealth({ ...base, entries: base.entries.map((e) => ({ ...e, retailer: "outmore" })) }, NOW);
    expect(h.topRetailerShare).toBe(1);
    expect(h.concentrationRisk).toBe(true);
    expect(h.problems).toEqual([]);
  });

  it("markerer ikke risiko når forhandlerne er spredt", () => {
    const h = guideHealth(base, NOW);
    expect(h.topRetailerShare).toBeCloseTo(0.5);
    expect(h.concentrationRisk).toBe(false);
  });

  it("måler koncentrationen på det der kan købes, ikke på det der er dødt", () => {
    // Tre hos outmore er udsolgte; den eneste levende vare er hos backpackerlife,
    // så guiden hænger reelt på backpackerlife — ikke på outmore.
    const h = guideHealth({ ...base, entries: [
      { inStock: true, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: null, retailer: "backpackerlife" },
      { inStock: false, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: null, retailer: "outmore" },
      { inStock: false, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: null, retailer: "outmore" },
      { inStock: false, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: null, retailer: "outmore" },
    ] }, NOW);
    expect(h.topRetailer).toBe("backpackerlife");
    expect(h.topRetailerShare).toBe(1);
  });

  it("melder hvor meget der ville være tilbage hvis den største forhandler forsvandt", () => {
    // Det var sådan campingstol døde: alle fem hos outmore på én gang.
    const h = guideHealth({ ...base, entries: base.entries.map((e) => ({ ...e, retailer: "outmore" })) }, NOW);
    expect(h.survivesTopRetailerLoss).toBe(0);
    expect(guideHealth(base, NOW).survivesTopRetailerLoss).toBe(2);
  });

  it("tæller ikke en manglende forhandler som en koncentration", () => {
    const h = guideHealth({ ...base, entries: base.entries.map((e) => ({ ...e, retailer: null })) }, NOW);
    expect(h.topRetailer).toBeNull();
    expect(h.problems.some((p) => /forhandler/.test(p))).toBe(false);
  });

  it("markerer enkelt-forhandler-risiko når under to varer ville overleve", () => {
    // Det var campingstols tilstand: alle varer hos outmore, nul tilbage da
    // rækken forsvandt.
    const alle = guideHealth({ ...base, entries: base.entries.map((e) => ({ ...e, retailer: "outmore" })) }, NOW);
    expect(alle.survivesTopRetailerLoss).toBe(0);
    expect(alle.singleRetailerRisk).toBe(true);

    // Én overlevende er stadig for få — en enkelt vare er ikke en guide.
    const en = guideHealth({ ...base, entries: [
      { ...base.entries[0], retailer: "outmore" },
      { ...base.entries[1], retailer: "outmore" },
      { ...base.entries[2], retailer: "outmore" },
      { ...base.entries[3], retailer: "backpackerlife" },
    ] }, NOW);
    expect(en.singleRetailerRisk).toBe(true);
  });

  it("er tilfreds med to overlevende, også når andelen er høj", () => {
    // Pointen: andelen må gerne være skæv, så længe guiden ikke kan gå i nul.
    const h = guideHealth({ ...base, entries: [
      { ...base.entries[0], retailer: "backpackerlife" },
      { ...base.entries[1], retailer: "backpackerlife" },
      { ...base.entries[2], retailer: "outmore" },
      { ...base.entries[3], retailer: "outdoortid" },
    ] }, NOW);
    expect(h.survivesTopRetailerLoss).toBe(2);
    expect(h.singleRetailerRisk).toBe(false);
  });

  it("regner ikke varer uden forhandler som garanterede overlevere", () => {
    // survivesTopRetailerLoss var buyable minus den største forhandlers antal,
    // men buyable tæller også varer uden forhandler, som springes over i
    // optællingen. En guide hvor to af fem varer mangler forhandler blev
    // derfor meldt sikker, skønt de to kan ligge hos samme forhandler som
    // resten — altså præcis campingstols tilstand.
    const h = guideHealth({ ...base, entries: [
      { ...base.entries[0], awardLabel: null, retailer: "backpackerlife" },
      { ...base.entries[1], retailer: "backpackerlife" },
      { ...base.entries[2], retailer: "backpackerlife" },
      { ...base.entries[3], retailer: null },
      { inStock: true, isBlocked: false, lastSeenAt: "2026-09-21", awardLabel: null, retailer: null },
    ] }, NOW);
    expect(h.survivesTopRetailerLoss).toBe(0);
    expect(h.singleRetailerRisk).toBe(true);
  });

  it("melder en vare uden last_seen_at som afmeldt", () => {
    // (daysSince(...) ?? 0) gjorde en manglende dato til "set i dag", så en
    // vare der aldrig har været i et feed blev scoret som den friskeste.
    const h = guideHealth({ ...base, entries: [
      { ...base.entries[0], inStock: false, lastSeenAt: null },
      ...base.entries.slice(1),
    ] }, NOW);
    expect(h.delisted).toBe(1);
    expect(h.problems.some((p) => /afmeldt/.test(p))).toBe(true);
  });

  it("melder en beskrivelse der nævner favoritter uden et tal", () => {
    // friskBeskrivelse matcher kun på et ciffer foran "favoritter". Tre guider
    // stod med "Vi scorer favoritter — LifeStraw, Katadyn og kemisk rensning":
    // påstanden læser forkert OG er usynlig for friskhedsmodulet, så den kan
    // aldrig rettes. En tavs tilstand skal meldes.
    const h = guideHealth({ ...base,
      seoDescription: "Find det bedste vandfilter. Vi scorer favoritter — LifeStraw og Katadyn.",
    }, NOW);
    expect(h.problems.some((p) => /beskrivelsen nævner favoritter uden et tal/.test(p))).toBe(true);
  });

  it("melder også titlen, og peger på det rigtige felt", () => {
    const h = guideHealth({ ...base, seoTitle: "Bedste telt — favoritter testet" }, NOW);
    expect(h.problems.some((p) => /titlen nævner favoritter uden et tal/.test(p))).toBe(true);
    expect(h.problems.some((p) => /beskrivelsen nævner/.test(p))).toBe(false);
  });

  it("melder ikke en tekst hvor tallet står der", () => {
    const h = guideHealth({ ...base,
      seoTitle: "Bedste telt 2026 – 6 favoritter, fra 499 kr.",
      seoDescription: "Vi scorer 6 favoritter — fra 499 til 2.999 kr.",
    }, NOW);
    expect(h.problems.some((p) => /favoritter uden et tal/.test(p))).toBe(false);
  });

  it("melder ikke når felterne mangler", () => {
    // Begge er valgfrie; en kalder der ikke sender dem skal ikke udløse alarm.
    const h = guideHealth(base, NOW);
    expect(h.problems.some((p) => /favoritter uden et tal/.test(p))).toBe(false);
  });
});

describe("teksten anbefaler noget, der er taget af siden", () => {
  const MAERKER = ["Outwell", "Easy Camp", "Sea to Summit", "Treklife", "Robens", "Light My Fire"];

  it("fanger den rigtige sag fra /bedste/campingstol", () => {
    // Siden havde et afsnit "Vores anbefaling", der udpegede tre stole, hvoraf
    // ingen var paa siden: to entries var fjernet og én erstattet, uden at
    // prosaen fulgte med. Den havde flest visninger af alle guider.
    const h = guideHealth({
      ...base,
      bodyMd: "## Vores anbefaling\n\nTil bilcamping: **Outwell Catamarca**. Skal stolen baeres, er **Sea to Summit Air Chair** pengene vaerd.",
      entryNames: ["Stol - Treklife Low-back UL Chair Treklife", "Festivalstol - 2 kopholdere"],
      knownBrands: MAERKER,
    }, NOW);
    expect(h.staleBrands).toEqual(["Outwell", "Sea to Summit"]);
    expect(h.problems.some((p) => p.includes("Outwell"))).toBe(true);
  });

  it("flager ikke et maerke, der FAKTISK er paa siden", () => {
    const h = guideHealth({
      ...base,
      bodyMd: "Til de fleste: **Treklife Low-back UL** til 449 kr.",
      entryNames: ["Stol - Treklife Low-back UL Chair Treklife"],
      knownBrands: MAERKER,
    }, NOW);
    expect(h.staleBrands).toEqual([]);
  });

  it("flager ikke et maerke i parentes, som er markedskontekst", () => {
    // "standard-tarps i polyester (Robens, Easy Camp, Tatonka) vejer 700 gram"
    // lover ikke at siden saelger en Robens.
    const h = guideHealth({
      ...base,
      bodyMd: "Standard-tarps i polyester med PU-belaegning (Robens, Easy Camp) vejer 700-1.200 gram.",
      entryNames: ["Tarp - High Peak Tarp 2"],
      knownBrands: MAERKER,
    }, NOW);
    expect(h.staleBrands).toEqual([]);
  });

  it("flager ikke et begreb i fed skrift", () => {
    // Husets stil bruger fed baade til produktnavne og til begreber, og det
    // var derfor baade tegnsaetning og linjeplacering fejlede som skelnen.
    const h = guideHealth({
      ...base,
      bodyMd: "**Vaegt og pakmaal.** Det afgoerende er **UPF-tallet** og **Blackout-stof**.",
      entryNames: ["Tarp - High Peak Tarp 2"],
      knownBrands: MAERKER,
    }, NOW);
    expect(h.staleBrands).toEqual([]);
  });

  it("rammer kun hele ord", () => {
    const h = guideHealth({
      ...base,
      bodyMd: "Den er **lysegroen og easy camping** at have med.",
      entryNames: ["Tarp - High Peak Tarp 2"],
      knownBrands: ["Easy Camp"],
    }, NOW);
    expect(h.staleBrands).toEqual([]);
  });

  it("springer tjekket over, naar kalderen ikke sender det der skal til", () => {
    expect(guideHealth({ ...base, bodyMd: "**Outwell Tidal** er god." }, NOW).staleBrands).toEqual([]);
  });
});

describe("boerneprodukter i voksenguider", () => {
  const basis = {
    slug: "drikkedunk",
    lastReviewedAt: new Date().toISOString(),
    entries: [
      { inStock: true, isBlocked: false, lastSeenAt: new Date().toISOString(), awardLabel: "Vores valg", retailer: "backpackerlife" },
      { inStock: true, isBlocked: false, lastSeenAt: new Date().toISOString(), awardLabel: null, retailer: "outmore" },
      { inStock: true, isBlocked: false, lastSeenAt: new Date().toISOString(), awardLabel: null, retailer: "outmore" },
      { inStock: true, isBlocked: false, lastSeenAt: new Date().toISOString(), awardLabel: null, retailer: "outmore" },
      { inStock: true, isBlocked: false, lastSeenAt: new Date().toISOString(), awardLabel: null, retailer: "outmore" },
    ],
    seoTitle: "Bedste drikkedunk 2026 – 5 favoritter",
    seoDescription: "Vi har scoret 5 favoritter.",
  };

  it("melder IKKE en boernevare der baerer et boerne-praedikat", () => {
    // Alle seks maalte tilfaelde var saadan: "Bedste til boern" med en note
    // der forklarer valget. En familie-vinkel er ikke en fejl.
    const entries = basis.entries.map((e, i) =>
      i === 1 ? { ...e, awardLabel: "Bedste til børn" } : e
    );
    const h = guideHealth(
      {
        ...basis,
        entries,
        entryNames: [
          "Drikkedunk - Nalgene Wide Mouth 1L",
          "Drikkedunk til børn - Nalgene Kids OTF - 350 ml",
          "Drikkedunk - Treklife 750 ml",
          "Drikkedunk - Sigg Traveller",
          "Drikkedunk - Camelbak Chute",
        ],
      },
      new Date()
    );
    expect(h.childItems).toEqual([]);
  });

  it("melder en boernevare uden praedikat i en voksenguide", () => {
    const h = guideHealth(
      {
        ...basis,
        entryNames: [
          "Drikkedunk - Nalgene Wide Mouth 1L",
          "Drikkedunk til børn - Nalgene Kids OTF - 350 ml",
          "Drikkedunk - Treklife 750 ml",
          "Drikkedunk - Sigg Traveller",
          "Drikkedunk - Camelbak Chute",
        ],
      },
      new Date()
    );
    expect(h.childItems).toHaveLength(1);
    expect(h.problems.join(" ")).toContain("voksenguide");
  });

  it("melder intet paa en guide der selv handler om boern", () => {
    const h = guideHealth(
      {
        ...basis,
        slug: "sovepose-til-boern",
        entryNames: [
          "Børnesovepose - Treklife Trip 3 Junior",
          "Sovepose til børn - Snugpak Sleeper Kids",
          "Børnesovepose - Vango Nitestar",
          "Sovepose til børn - Treklife Mini",
          "Børnesovepose - Easy Camp Cosmos",
        ],
      },
      new Date()
    );
    expect(h.childItems).toEqual([]);
  });

  it("melder intet naar entry-navnene ikke er oplyst", () => {
    const h = guideHealth(basis, new Date());
    expect(h.childItems).toEqual([]);
  });
});

describe("guideHealth: dublerede rangnumre", () => {
  const medRang = (ranks: (number | undefined)[]): HealthInput => ({
    ...base,
    entries: ranks.map((r, i) => ({ ...base.entries[i % base.entries.length], rank: r })),
  });

  it("melder intet paa en taet serie", () => {
    const h = guideHealth(medRang([0, 1, 2, 3]), NOW);
    expect(h.duplicateRanks).toEqual([]);
    expect(h.problems).toEqual([]);
  });

  it("melder intet paa en serie med huller", () => {
    // Et hul sorterer korrekt, og siden nummererer efter position frem for
    // efter rangtallet. Fem guider stod saadan, og et varsel ville vaere stoej.
    const h = guideHealth(medRang([0, 1, 2, 4]), NOW);
    expect(h.duplicateRanks).toEqual([]);
    expect(h.problems).toEqual([]);
  });

  it("melder en rang der bruges to gange", () => {
    // Tilstanden admin-fladen kunne skabe: `rank: entries.length` ramte en
    // rang, der allerede fandtes, saa snart serien havde et hul.
    const h = guideHealth(medRang([0, 1, 3, 3]), NOW);
    expect(h.duplicateRanks).toEqual([3]);
    expect(h.problems.join(" ")).toContain("rang 3 bruges af mere end én vare");
  });

  it("melder flere dubletter sorteret", () => {
    const h = guideHealth(medRang([2, 2, 0, 0]), NOW);
    expect(h.duplicateRanks).toEqual([0, 2]);
  });

  it("melder en rang der bruges tre gange som én dublet", () => {
    const h = guideHealth(medRang([1, 1, 1, 0]), NOW);
    expect(h.duplicateRanks).toEqual([1]);
  });

  it("springer tjekket over naar kalderen ikke sender rank", () => {
    // base baerer ingen rang: aeldre kaldere maa ikke begynde at melde fejl.
    expect(guideHealth(base, NOW).duplicateRanks).toEqual([]);
  });

  it("taeller kun de entries der har en rang", () => {
    const h = guideHealth(medRang([0, undefined, undefined, 1]), NOW);
    expect(h.duplicateRanks).toEqual([]);
  });
});

describe("guideHealth – varer uden produktside", () => {
  it("melder navnesammenfald som et problem med varens navn", () => {
    const h = guideHealth({ ...base, entries: [
      { ...base.entries[0], navn: "Treklife Rain Packaway", udenProduktside: true },
      ...base.entries.slice(1),
    ] }, NOW);
    const p = h.problems.find((x) => x.includes("navnesammenfald"));
    expect(p).toBeDefined();
    expect(p).toContain("Treklife Rain Packaway");
    expect(p).toContain("display_name");
  });

  it("taeller flere varer i det samme problem", () => {
    const h = guideHealth({ ...base, entries: base.entries.map((e, i) => ({
      ...e, navn: `Vare ${i}`, udenProduktside: i < 2,
    })) }, NOW);
    expect(h.problems.find((x) => x.includes("navnesammenfald"))).toContain("2 vare(r)");
  });

  it("melder intet naar kalderen ikke har maalt det", () => {
    // Admin-endpointet saetter ikke feltet. Et udeladt felt maa ikke blive
    // til "alle varer mangler en side".
    expect(guideHealth(base, NOW).problems).toEqual([]);
  });
});

describe("guideHealth – doede produktbilleder", () => {
  it("melder et billede der ikke svarer, med varens navn", () => {
    const h = guideHealth({ ...base, entries: [
      { ...base.entries[0], navn: "Highlander Mull", billedeDoedt: true },
      ...base.entries.slice(1),
    ] }, NOW);
    const p = h.problems.find((x) => x.includes("billede der ikke svarer"));
    expect(p).toBeDefined();
    expect(p).toContain("Highlander Mull");
    // Rettelsen er butikkens eget billede i display_image_url (synken
    // skriver image_url igen hver nat), og meldingen skal pege paa vaerktoejet.
    expect(p).toContain("saet-produktbillede");
  });

  it("taeller flere varer i det samme problem", () => {
    const h = guideHealth({ ...base, entries: base.entries.map((e, i) => ({
      ...e, navn: `Vare ${i}`, billedeDoedt: i < 3,
    })) }, NOW);
    expect(h.problems.find((x) => x.includes("billede der ikke svarer"))).toContain("3 vare(r)");
  });

  it("melder ingenting naar alle billeder svarer", () => {
    expect(guideHealth(base, NOW).problems.find((x) => x.includes("billede"))).toBeUndefined();
  });
});
