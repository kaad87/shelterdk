// Hvilken dato shelter-siden viser i "Kort fortalt", og hvad den hedder.
// "Tjekket" og "verificeret" bruges kun naar nogen faktisk har tjekket noget;
// updated_at er bare sidste aendring af raekken og kaldes det, den er.

export interface DatoBadge {
  iso: string | null;
  label: string;
  title?: string;
}

export function vaelgDatoBadge(
  shelter: {
    availability_verified_at?: string | null;
    updated_at?: string | null;
    created_at?: string | null;
  },
  geofaCheckedAt: string | null
): DatoBadge {
  if (geofaCheckedAt) {
    return {
      iso: geofaCheckedAt,
      label: "Tjekket mod GeoFA",
      title:
        "Fundet uændret i GeoFA, kommunernes og Naturstyrelsens fælles register over friluftsfaciliteter",
    };
  }
  if (shelter.availability_verified_at) {
    return { iso: shelter.availability_verified_at, label: "Sidst verificeret" };
  }
  return { iso: shelter.updated_at ?? shelter.created_at ?? null, label: "Sidst opdateret" };
}
