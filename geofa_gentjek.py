"""
geofa_gentjek.py
================
Gentjekker alle shelters mod GeoFA (fkg.t_5800_fac_pkt) og gemmer resultatet
i tabellen shelter_geofa_checks (migration 070). Shelter-siden viser
"Tjekket mod GeoFA <dato>" for dem med status 'ok'.

ROERER ALDRIG TABELLEN shelters. Beskrivelser, titler, faciliteter og
updated_at forbliver som de er. Afvigelser mellem vores data og GeoFA skrives
kun i rapporten, til manuel beslutning. Med --apply tages et md5-fingeraftryk
af hele shelters-tabellen foer og efter, og scriptet fejler hoejlydt hvis det
har flyttet sig.

Een GET mod GeoFA pr. koersel, ingen fallback til test-serveren eller en
lokal fil: et gentjek mod gamle data ville vaere en falsk dato.

Brug (fra repo-roden):
  python3 geofa_gentjek.py            # toerkoersel: rapport, ingen skrivning
  python3 geofa_gentjek.py --apply    # skriv shelter_geofa_checks

Rapport: docs/shelter-datatjek-<dato>.md
"""

import hashlib
import json
import math
import os
import sys
from collections import Counter
from datetime import datetime, timezone

import requests

ROOT = os.path.dirname(os.path.abspath(__file__))

GEOFA_URL = (
    "https://geofa.geodanmark.dk/ows/fkg/fkg?service=WFS&version=2.0.0"
    "&request=GetFeature&typeNames=fkg:fkg.t_5800_fac_pkt"
    "&outputFormat=application/json&srsName=EPSG:4326"
)
GAELDENDE = "Gældende / Vedtaget"
NAER_M = 150  # samme graense som datatjekket 19/11 2026
FLYTTET_M = 100  # placering aendret mere end dette = afvigelse

# Felter vi viser paa siden (vand, baal, pladser, saeson, doegnaabent, pris,
# booking, handicap). Aendres et af dem i GeoFA, er vores side ikke laengere
# tjekket, og shelteren faar status 'afvigelse' i stedet for 'ok'.
FAKTAFELTER = ["vandhane", "baalplads", "antal_pl", "saeson", "doegnaab", "betaling", "book", "handicap"]
# Kun til rapporten: tekst og adresse kan vaere skrevet om af os (fx Hedeskoven).
INFOFELTER = ["navn", "beskrivels", "lang_beskr", "vejnavn", "husnr", "postnr"]


def laes_env():
    env = {}
    for sti in (os.path.join(ROOT, "web", ".env.local"), os.path.join(ROOT, ".env.local"), os.path.join(ROOT, ".env")):
        if not os.path.isfile(sti):
            continue
        with open(sti, encoding="utf-8") as f:
            for linje in f:
                linje = linje.strip()
                if linje and not linje.startswith("#") and "=" in linje:
                    k, _, v = linje.partition("=")
                    env.setdefault(k.strip(), v.strip().strip('"').strip("'"))
    url = os.environ.get("NEXT_PUBLIC_SUPABASE_URL") or env.get("NEXT_PUBLIC_SUPABASE_URL")
    key = os.environ.get("SUPABASE_SERVICE_ROLE_KEY") or env.get("SUPABASE_SERVICE_ROLE_KEY")
    if not url or not key:
        sys.exit("FEJL: mangler NEXT_PUBLIC_SUPABASE_URL eller SUPABASE_SERVICE_ROLE_KEY (anon-noeglen kan ikke skrive).")
    return url.rstrip("/"), key


def hent_alle(url, key, tabel, select, order="id"):
    rows, fra = [], 0
    while True:
        r = requests.get(
            f"{url}/rest/v1/{tabel}",
            params={"select": select, "order": order},
            headers={"apikey": key, "Authorization": f"Bearer {key}", "Range": f"{fra}-{fra + 999}"},
            timeout=60,
        )
        r.raise_for_status()
        batch = r.json()
        rows += batch
        if len(batch) < 1000:
            return rows
        fra += 1000


def fingeraftryk(url, key):
    rows = hent_alle(url, key, "shelters", "*")
    data = json.dumps(rows, sort_keys=True, ensure_ascii=False, default=str)
    return len(rows), hashlib.md5(data.encode("utf-8")).hexdigest()


def hent_geofa():
    r = requests.get(GEOFA_URL, headers={"User-Agent": "ShelterDK-gentjek/1.0", "Accept": "application/json"}, timeout=180)
    if r.status_code != 200:
        sys.exit(f"FEJL: GeoFA svarede HTTP {r.status_code}. Proev igen senere; ingen fallback.")
    features = r.json().get("features") or []
    if len(features) < 1000:
        sys.exit(f"FEJL: GeoFA returnerede kun {len(features)} features; det ligner et afkortet svar.")
    return features


def lonlat_fra_geofa(feature):
    geom = feature.get("geometry") or {}
    c = geom.get("coordinates")
    # MultiPoint: [[x, y]]
    while isinstance(c, list) and c and isinstance(c[0], list):
        c = c[0]
    if not c or len(c) < 2:
        return None
    a, b = float(c[0]), float(c[1])
    # Danmark: lat 54-58, lon 8-16. WFS 2.0 kan levere lat,lon.
    return (b, a) if a > 50 else (a, b)


def lonlat_fra_location(loc):
    if not loc or not str(loc).upper().startswith("POINT("):
        return None
    try:
        lon, lat = str(loc)[6:-1].split()
        return float(lon), float(lat)
    except ValueError:
        return None


def afstand_m(p, q):
    lon1, lat1 = map(math.radians, p)
    lon2, lat2 = map(math.radians, q)
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin((lon2 - lon1) / 2) ** 2
    return 2 * 6371000 * math.asin(math.sqrt(h))


def norm(v):
    if v is None:
        return ""
    if isinstance(v, float) and v.is_integer():
        v = int(v)
    s = str(v).strip()
    return "" if s.lower() in ("nan", "none") else s


def klassificer(shelter, geofa_by_id, gaeldende_shelters):
    """Returnerer (status, afvigelser, info). Ren funktion, ingen I/O."""
    raw = shelter.get("geofa_raw") or {}
    vores_pos = lonlat_fra_location(shelter.get("location"))
    f = geofa_by_id.get(str(shelter.get("source_id") or ""))
    if f is None:
        if vores_pos:
            for pos in gaeldende_shelters:
                if afstand_m(vores_pos, pos) <= NAER_M:
                    return "nyt_id", None, None
        return "vaek", None, None

    p = f.get("properties") or {}
    status = str(p.get("status") or "")
    if status != GAELDENDE:
        return ("aflyst" if "aflyst" in status.lower() or "ikke gæld" in status.lower() else "kladde"), None, None
    if str(p.get("facil_ty") or "") != "Shelter":
        return "type_aendret", None, None

    afvigelser = {}
    nyt = {}
    for felt in FAKTAFELTER:
        # GeoFA har fjernet felter foer (baalplads forsvandt i 2026). Et felt
        # registret ikke har, kan ikke modsige os.
        if felt not in p:
            continue
        vores, deres = norm(raw.get(felt)), norm(p.get(felt))
        if vores == deres:
            continue
        if vores and deres:
            # Reel modsigelse: siden siger noget andet end registret.
            afvigelser[felt] = {"vores": vores, "geofa": deres}
        elif deres:
            # GeoFA har faaet en oplysning vi ikke har. Siden siger intet
            # forkert, den mangler bare noget. Kun til rapporten.
            nyt[felt] = deres
    geofa_pos = lonlat_fra_geofa(f)
    if vores_pos and geofa_pos:
        d = afstand_m(vores_pos, geofa_pos)
        if d > FLYTTET_M:
            afvigelser["placering"] = {"vores": "", "geofa": f"flyttet {round(d)} m"}
    info = {
        "tekst": [felt for felt in INFOFELTER if felt in p and norm(raw.get(felt)) != norm(p.get(felt))],
        "nyt": nyt,
    }
    return ("afvigelse" if afvigelser else "ok"), (afvigelser or None), info


def skriv_rapport(dato, resultater, nye_i_geofa, antal_geofa):
    navne = {
        "ok": "I orden",
        "afvigelse": "Faciliteter eller placering aendret i GeoFA",
        "aflyst": "Aflyst i GeoFA",
        "kladde": "Kladde, forslag eller ukendt status",
        "type_aendret": "Ikke laengere registreret som shelter",
        "nyt_id": "Nyt id i GeoFA, samme sted",
        "vaek": "Helt vaek fra GeoFA",
    }
    taelling = Counter(r["status"] for r in resultater)
    linjer = [
        f"# GeoFA-gentjek {dato}",
        "",
        f"Alle {len(resultater)} shelters (uden dubletter) er slaaet op i GeoFA's facilitetsregister "
        f"(`fkg.t_5800_fac_pkt`, {antal_geofa} punkter, hentet samme dag i een forespoergsel) paa `source_id` = `objekt_id`.",
        "",
        "**Tabellen shelters er ikke aendret.** Kun `shelter_geofa_checks` skrives (med --apply). "
        "Shelter-siden viser \"Tjekket mod GeoFA\" for status `ok`.",
        "",
        "| Gruppe | Antal |",
        "|---|---|",
    ]
    for s in ["ok", "afvigelse", "aflyst", "vaek", "type_aendret", "kladde", "nyt_id"]:
        linjer.append(f"| {navne[s]} | {taelling.get(s, 0)} |")
    linjer += ["", f"Gaeldende shelters i GeoFA som ikke er hos os (og intet af vores under {NAER_M} m): **{nye_i_geofa}**. "
               "Dem henter `import_new_shelters_only.py`.", ""]

    for s in ["aflyst", "vaek", "type_aendret", "afvigelse", "kladde"]:
        gruppe = [r for r in resultater if r["status"] == s]
        if not gruppe:
            continue
        linjer += [f"## {navne[s]} ({len(gruppe)})", ""]
        if s == "afvigelse":
            linjer += ["| Shelter | Kommune | Felt: vores / GeoFA |", "|---|---|---|"]
            for r in sorted(gruppe, key=lambda r: r["title"] or ""):
                felter = "; ".join(f"{k}: {v['vores'] or '(tom)'} / {v['geofa'] or '(tom)'}" for k, v in r["afvigelser"].items())
                linjer.append(f"| [{r['title']}](https://shelterdk.dk/shelter/{r['slug']}) | {r['kommune'] or '-'} | {felter} |")
        else:
            linjer += ["| Shelter | Kommune |", "|---|---|"]
            for r in sorted(gruppe, key=lambda r: r["title"] or ""):
                linjer.append(f"| [{r['title']}](https://shelterdk.dk/shelter/{r['slug']}) | {r['kommune'] or '-'} |")
        linjer.append("")

    med_nyt = [r for r in resultater if r.get("info") and r["info"]["nyt"]]
    if med_nyt:
        linjer += [f"## Nye oplysninger i GeoFA ({len(med_nyt)})", "",
                   "Felter der er tomme hos os, men udfyldt i GeoFA. Siden siger intet forkert, "
                   "saa de taeller ikke som afvigelse. Kan fyldes paa, hvis du vil.", "",
                   "| Shelter | Kommune | Nyt i GeoFA |", "|---|---|---|"]
        for r in sorted(med_nyt, key=lambda r: r["title"] or ""):
            felter = "; ".join(f"{k}: {v}" for k, v in r["info"]["nyt"].items())
            linjer.append(f"| [{r['title']}](https://shelterdk.dk/shelter/{r['slug']}) | {r['kommune'] or '-'} | {felter} |")
        linjer.append("")

    info = Counter(felt for r in resultater for felt in ((r.get("info") or {}).get("tekst") or []))
    if info:
        linjer += ["## Tekst og adresse der afviger (kun til orientering)", "",
                   "Taeller ikke som afvigelse: vi kan selv have skrevet teksten om eller tilfoejet adressen.", ""]
        linjer += [f"- {felt}: {antal}" for felt, antal in info.most_common()]
        linjer.append("")

    sti = os.path.join(ROOT, "docs", f"shelter-datatjek-{dato}.md")
    with open(sti, "w", encoding="utf-8") as f:
        f.write("\n".join(linjer))
    return sti


def main():
    apply = "--apply" in sys.argv
    url, key = laes_env()
    nu = datetime.now(timezone.utc)
    dato = nu.strftime("%Y-%m-%d")

    if apply:
        foer = fingeraftryk(url, key)
        print(f"Fingeraftryk foer: {foer[0]} raekker, {foer[1]}")

    alle_raekker = hent_alle(url, key, "shelters", "id,slug,title,kommune,source_id,location,geofa_raw,duplicate_of_shelter_id")
    shelters = [s for s in alle_raekker if not s.get("duplicate_of_shelter_id")]
    features = hent_geofa()
    print(f"{len(shelters)} shelters, {len(features)} GeoFA-punkter")

    geofa_by_id = {}
    gaeldende_shelters = []
    gaeldende_ids = []
    for f in features:
        p = f.get("properties") or {}
        oid = str(p.get("objekt_id") or "")
        if oid:
            geofa_by_id[oid] = f
        if p.get("facil_ty") == "Shelter" and p.get("status") == GAELDENDE:
            pos = lonlat_fra_geofa(f)
            if pos:
                gaeldende_shelters.append(pos)
                gaeldende_ids.append((oid, pos))

    resultater = []
    for s in shelters:
        status, afv, info = klassificer(s, geofa_by_id, gaeldende_shelters)
        resultater.append({**s, "status": status, "afvigelser": afv, "info": info})

    # Id'er fra ALLE raekker, ogsaa dem markeret som dublet: de er ikke nye.
    # (Uden dem meldte koerslen 20/12 2026 26 nye, hvor kun 10 var det.)
    vores_ids = {str(s.get("source_id") or "") for s in alle_raekker}
    vores_pos = [p for p in (lonlat_fra_location(s.get("location")) for s in shelters) if p]
    nye_i_geofa = sum(
        1 for oid, pos in gaeldende_ids
        if oid not in vores_ids and not any(afstand_m(pos, q) <= NAER_M for q in vores_pos)
    )

    taelling = Counter(r["status"] for r in resultater)
    print("Status:", dict(taelling.most_common()))
    print("Afvigende felter:", dict(Counter(k for r in resultater for k in (r["afvigelser"] or {})).most_common()))
    sti = skriv_rapport(dato, resultater, nye_i_geofa, len(features))
    print(f"Rapport: {sti}")

    if not apply:
        print("Toerkoersel: intet skrevet. Koer med --apply for at gemme tjekket.")
        return

    payload = [
        {"shelter_id": r["id"], "checked_at": nu.isoformat(), "status": r["status"], "afvigelser": r["afvigelser"]}
        for r in resultater
    ]
    for i in range(0, len(payload), 500):
        r = requests.post(
            f"{url}/rest/v1/shelter_geofa_checks",
            params={"on_conflict": "shelter_id"},
            headers={
                "apikey": key,
                "Authorization": f"Bearer {key}",
                "Content-Type": "application/json",
                "Prefer": "resolution=merge-duplicates,return=minimal",
            },
            data=json.dumps(payload[i : i + 500]),
            timeout=60,
        )
        if r.status_code >= 300:
            sys.exit(f"FEJL ved skrivning ({r.status_code}): {r.text[:300]}. Er migration 070 koert?")
    print(f"Skrevet {len(payload)} raekker i shelter_geofa_checks.")

    efter = fingeraftryk(url, key)
    print(f"Fingeraftryk efter: {efter[0]} raekker, {efter[1]}")
    if efter != foer:
        sys.exit("ADVARSEL: shelters-tabellen har aendret sig under koerslen. Undersoeg det foer naeste koersel.")
    print("shelters-tabellen er uaendret.")


if __name__ == "__main__":
    main()
