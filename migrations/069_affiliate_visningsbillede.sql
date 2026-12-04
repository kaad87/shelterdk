-- Eget produktbillede pr. vare, som synken ikke kan overskrive.
--
-- Maalt 4. december 2026: guide-monitoren meldte 11 varer med et billede der
-- ikke svarer, alle fra backpackerlife. Feedet bygger billed-URL'en ud af
-- varens titel ("Telt  -  High Peak Nevada 2.1  -  2 personer" bliver til en
-- fil med mellemrum i navnet), og den fil har aldrig eksisteret. Se
-- web/lib/affiliate-billede.ts. Rettes image_url i haanden, skriver
-- web/scripts/sync-affiliate-products.ts den igen kl. 03.
--
-- Butikkens egen produktside har det rigtige billede i og:image. Det er det
-- samme produkt og det samme foto, bare den fil feedet burde have peget paa.
-- Det gemmes her, uden for synkens upsert-payload, ligesom display_name
-- (migration 066): `on conflict do update set` saetter kun de kolonner der
-- naevnes, saa kolonnen overlever natten.
--
-- visningsbillede er det billede siden skal vise: det manuelle hvis det er
-- sat, ellers feedets. Den er genereret i databasen, saa al laesekode kan
-- bede om `image_url:visningsbillede` og faa det rigtige under det gamle
-- navn, uden at hver enkelt kalder skal huske reglen. Null i
-- display_image_url betyder "brug feedets", ikke "intet billede".

alter table public.affiliate_products
  add column if not exists display_image_url text;

alter table public.affiliate_products
  add column if not exists visningsbillede text
  generated always as (coalesce(nullif(btrim(display_image_url), ''), image_url)) stored;

comment on column public.affiliate_products.display_image_url is
  'Manuelt produktbillede, typisk butikkens og:image. Null = brug image_url fra feedet. Synken rører den ikke. Saettes med web/scripts/saet-produktbillede.ts.';
comment on column public.affiliate_products.visningsbillede is
  'Genereret: display_image_url hvis sat, ellers image_url. Det er den kolonne siderne laeser.';
