-- Resultatet af sidste gentjek af hvert shelter mod GeoFA.
--
-- Shelter-siden viser "Tjekket mod GeoFA <dato>" naar status er 'ok'. Det er
-- en aegte dato: vi har slaaet shelteret op i registret den dag og fundet det
-- gaeldende, som shelter, samme sted og med de samme faciliteter.
--
-- Egen tabel og IKKE en kolonne paa shelters, med vilje: et tjek maa aldrig
-- skrive i shelters. Saa kan det hverken overskrive beskrivelse, titel eller
-- faciliteter, og det kan ikke flytte updated_at, som er sidens dateModified
-- og sitemappets lastmod. En dato der rykker uden at indholdet er aendret, er
-- netop den kosmetiske friskhed Google ser igennem.
--
-- Skrives af geofa_gentjek.py med service_role (gaar uden om RLS). Ingen
-- write-policy: en always-true write-policy ville lade anonyme skrive.

create table if not exists public.shelter_geofa_checks (
  shelter_id uuid primary key references public.shelters (id) on delete cascade,
  checked_at timestamptz not null,
  -- ok           gaeldende shelter i GeoFA, samme sted, samme faciliteter
  -- afvigelse    findes, men en facilitet eller placeringen er aendret i GeoFA
  -- aflyst       "Ikke gaeldende / Aflyst" i GeoFA
  -- kladde       kladde, forslag eller ukendt status i GeoFA
  -- type_aendret findes, men er ikke laengere registreret som shelter
  -- nyt_id       vores id er vaek, men et gaeldende shelter ligger under 150 m
  -- vaek         vores id er vaek og intet gaeldende shelter under 150 m
  status text not null check (
    status in ('ok', 'afvigelse', 'aflyst', 'kladde', 'type_aendret', 'nyt_id', 'vaek')
  ),
  -- Ved 'afvigelse': {felt: {"vores": ..., "geofa": ...}}. Kun til rapporten.
  afvigelser jsonb
);

create index if not exists idx_shelter_geofa_checks_checked_at
  on public.shelter_geofa_checks (checked_at desc);

alter table public.shelter_geofa_checks enable row level security;

-- Laeses af shelter-siden og fakta-siden.
drop policy if exists "geofa-tjek er offentlig laesning" on public.shelter_geofa_checks;
create policy "geofa-tjek er offentlig laesning"
  on public.shelter_geofa_checks for select
  using (true);

comment on table public.shelter_geofa_checks is
  'Sidste GeoFA-gentjek pr. shelter. Skrives af geofa_gentjek.py. Roerer aldrig shelters.';
