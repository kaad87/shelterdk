import { describe, expect, it } from "vitest";
import { vaelgDatoBadge } from "@/lib/dato-badge";

const shelter = {
  availability_verified_at: null,
  updated_at: "2026-05-01T10:00:00Z",
  created_at: "2026-02-01T10:00:00Z",
};

describe("vaelgDatoBadge", () => {
  it("GeoFA-tjekket dato vinder og hedder 'Tjekket mod GeoFA'", () => {
    const b = vaelgDatoBadge(
      { ...shelter, availability_verified_at: "2026-11-01T00:00:00Z" },
      "2026-12-20T09:00:00Z"
    );
    expect(b.iso).toBe("2026-12-20T09:00:00Z");
    expect(b.label).toBe("Tjekket mod GeoFA");
    expect(b.title).toMatch(/GeoFA/);
  });

  it("tilgaengelighedstjek hedder stadig 'Sidst verificeret'", () => {
    const b = vaelgDatoBadge({ ...shelter, availability_verified_at: "2026-11-01T00:00:00Z" }, null);
    expect(b).toEqual({ iso: "2026-11-01T00:00:00Z", label: "Sidst verificeret" });
  });

  it("updated_at kaldes aldrig verificeret", () => {
    expect(vaelgDatoBadge(shelter, null)).toEqual({ iso: "2026-05-01T10:00:00Z", label: "Sidst opdateret" });
    expect(vaelgDatoBadge({ ...shelter, updated_at: null }, null).iso).toBe("2026-02-01T10:00:00Z");
  });
});
