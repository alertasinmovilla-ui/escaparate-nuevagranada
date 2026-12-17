#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Escaparate Digital Nueva Granada - sincronizador de anuncios.

Fuente: listado público https://inmobiliariasdegranada.com/buscador?page=N
(Next.js; cada página incluye en su payload RSC los objetos "property"
con precio, tipo, m2, dormitorios, baños, referencia, agencia y fotos).

Solo librería estándar de Python 3 (sin dependencias).

Uso:  python3 sync.py            -> sincroniza y escribe data/listings.json
      python3 sync.py --max-pages 3   (pruebas)
"""
import json, os, re, sys, time, hashlib, datetime, urllib.request, urllib.error, argparse, tempfile

BASE = "https://inmobiliariasdegranada.com"
UA = "EscaparateNG-Sync/1.0 (escaparate interno Inmobiliaria Nueva Granada; sincronizacion horaria)"
HERE = os.path.dirname(os.path.abspath(__file__))
# En GitHub Actions el estado vive en la rama "estado" (carpeta indicada por SYNC_STATE_DIR);
# la configuración (excluidos, destacados, promo...) vive en la rama principal.
DATA = os.environ.get("SYNC_STATE_DIR") or os.path.join(HERE, "data")
STATE_F = os.path.join(DATA, "state.json")        # estado mínimo (sin nombre de agencia)
PUBLIC_F = os.path.join(DATA, "listings.json")    # lo que lee la TV (última versión válida)
CONFIG_F = os.environ.get("SYNC_CONFIG") or os.path.join(HERE, "data", "config.json")
STATUS_F = os.path.join(DATA, "status.json")
# Campos que NO se guardan en el estado (el repositorio es público): nombre de la agencia
# y datos que no hacen falta para detectar cambios y bajas.
PRIVATE_STATE_FIELDS = ("agency", "title", "id", "sourceSyncedAt", "isExclusive", "photoCount")


def strip_state(state):
    for r in state.get("listings", {}).values():
        for f in PRIVATE_STATE_FIELDS:
            r.pop(f, None)
    return state
DELAY = 2.0          # segundos entre peticiones (respetuoso)
TIMEOUT = 30
MISS_LIMIT = 2       # nº de syncs completos consecutivos sin aparecer antes de verificar baja

# --- Clasificación de tipos (valores reales de offerType en la web) ---
RESIDENTIAL = {
    "Piso", "Apartamento", "Estudio", "Loft", "Ático", "Ático Dúplex", "Semiatico",
    "Dúplex", "Tríplex", "Planta baja", "Casa", "Casa con terreno", "Casa Tipo Dúplex",
    "Casa Cueva", "Casa de campo", "Adosado", "Pareado", "Chalet", "Villa", "Villa de Lujo",
}
NON_RESIDENTIAL = {
    "Almacén", "Despacho", "Edificio", "Entreplanta", "Finca con Huerto", "Finca rústica",
    "Garaje", "Hotel", "Local comercial", "Nave industrial", "Negocio", "Oficina", "Parcela",
    "Parking", "Solar", "Terreno industrial", "Terreno rural", "Terreno Rústico",
    "Terreno urbanizable", "Terreno urbano", "Trastero",
}
# Dudosos: NO se publican hasta revisión manual (el panel puede aprobarlos uno a uno).
DOUBTFUL = {"Cortijo", "Hacienda", "Casa Solar", "Inmueble singular"}

FIELDS_HASH = ("salePrice", "rentPrice", "builtArea", "rooms", "bathrooms", "offerType",
               "city", "zone", "photos", "ref", "title", "action")


def now_iso():
    return datetime.datetime.now(datetime.timezone.utc).replace(microsecond=0).isoformat()


def load_json(path, default):
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except (IOError, ValueError):
        return default


def save_json(path, obj):
    d = os.path.dirname(path)
    fd, tmp = tempfile.mkstemp(dir=d, prefix=".tmp-")
    with os.fdopen(fd, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    os.chmod(tmp, 0o644)
    os.replace(tmp, path)   # escritura atómica: la TV nunca lee un JSON a medias


def http_get(url, retries=3):
    last = None
    for i in range(retries):
        try:
            req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": "text/html"})
            with urllib.request.urlopen(req, timeout=TIMEOUT) as r:
                return r.status, r.read().decode("utf-8", "replace")
        except urllib.error.HTTPError as e:
            if e.code in (404, 410):
                return e.code, ""
            last = e
        except Exception as e:  # red, timeout, bucle de redirecciones...
            last = e
        time.sleep(DELAY * (i + 2))
    raise last


_PUSH = re.compile(r'self\.__next_f\.push\(\[1,"(.*?)"\]\)</script>', re.S)


def rsc_payload(html):
    return "".join(json.loads('"' + c + '"') for c in _PUSH.findall(html))


def parse_page(html):
    s = rsc_payload(html)
    dec = json.JSONDecoder()
    props = []
    for m in re.finditer(r'\{"property":\{', s):
        try:
            o, _ = dec.raw_decode(s, m.start())
            props.append(o["property"])
        except ValueError:
            continue
    total = None
    m = re.search(r'"children":"(\d+)"\}\]," ","inmuebles"', s)
    if m:
        total = int(m.group(1))
    pages = [int(x) for x in re.findall(r'href="/buscador\?page=(\d+)"', html)]
    return props, total, (max(pages) if pages else None)


def classify(t):
    if t in RESIDENTIAL:
        return "residential"
    if t in NON_RESIDENTIAL:
        return "excluded"
    return "doubtful"   # dudoso o tipo nuevo desconocido -> no se publica


def norm(p):
    """Solo campos presentes en la fuente; si faltan -> None (nunca se inventan)."""
    def num(v):
        return v if isinstance(v, (int, float)) and v > 0 else None
    agency_no = p.get("agencyNumber")
    ext = p.get("externalId")
    photos = [u for u in (p.get("photos") or []) if isinstance(u, str) and u.startswith("http")]
    if not photos and p.get("coverPhotoUrl"):
        photos = [p["coverPhotoUrl"]]
    return {
        "id": p.get("id"),
        "key": "%s/%s" % (agency_no, ext),
        "ref": p.get("ref") or None,
        "externalId": ext,
        "title": (p.get("title") or "").strip() or None,
        "action": p.get("action") or None,
        "offerType": p.get("offerType") or None,
        "agency": p.get("agency") or None,
        "agencyNumber": agency_no,
        "province": p.get("province") or None,
        "city": p.get("city") or None,
        "zone": p.get("zone") or None,
        "salePrice": num(p.get("salePrice")),
        "rentPrice": num(p.get("rentPrice")),
        "builtArea": num(p.get("builtArea")),
        "rooms": num(p.get("rooms")),
        "bathrooms": num(p.get("bathrooms")),
        "photos": photos,
        "photoCount": p.get("photoCount"),
        "isExclusive": bool(p.get("isExclusive")),
        "url": "%s/buscador/propiedades/%s/%s" % (BASE, agency_no, ext),
        "sourceSyncedAt": p.get("syncedAt"),
    }


def fhash(r):
    return hashlib.sha1(json.dumps([r.get(k) for k in FIELDS_HASH], ensure_ascii=False,
                                   sort_keys=True).encode()).hexdigest()[:16]


def crawl(max_pages=None, log=print):
    found, total, last_page, page = {}, None, None, 1
    while True:
        st, html = http_get("%s/buscador?page=%d" % (BASE, page))
        if st != 200:
            raise RuntimeError("HTTP %s en página %d" % (st, page))
        props, t, lp = parse_page(html)
        if t is not None:
            total = t
        if lp:
            last_page = max(last_page or 0, lp)
        for p in props:
            r = norm(p)
            if r["agencyNumber"] and r["externalId"]:
                found[r["key"]] = r            # dedup por agencia/idExterno
        log("  página %d: %d anuncios (acumulado %d)" % (page, len(props), len(found)))
        if not props or (last_page and page >= last_page) or (max_pages and page >= max_pages):
            break
        page += 1
        time.sleep(DELAY)
    complete = (max_pages is None) and bool(total) and len(found) >= total * 0.97
    return found, total, page, complete


def build_public(state, config):
    excluded = set(config.get("excluded") or [])
    featured = set(config.get("featured") or [])
    approved = set(config.get("approvedDoubtful") or [])
    items = []
    for k, r in state["listings"].items():
        if r["status"] != "active" or k in excluded:
            continue
        if r["category"] == "residential" or (r["category"] == "doubtful" and k in approved):
            if not r["photos"]:
                continue
            price = r["salePrice"] or r["rentPrice"]
            if not price:
                continue  # sin precio publicado no se muestra (no inventamos)
            pub = {x: r[x] for x in ("key", "ref", "offerType", "city", "zone",
                                    "province", "salePrice", "rentPrice", "builtArea", "rooms",
                                    "bathrooms", "url", "action")}
            pub["photos"] = r["photos"][:6]
            pub["featured"] = k in featured
            pub["firstSeen"] = r["firstSeen"]
            items.append(pub)
    items.sort(key=lambda x: (not x["featured"], x["firstSeen"]), reverse=False)
    items.sort(key=lambda x: (0 if x["featured"] else 1, x["firstSeen"]), reverse=False)
    # más recientes primero dentro de no destacados
    feat = [i for i in items if i["featured"]]
    rest = sorted([i for i in items if not i["featured"]], key=lambda x: x["firstSeen"], reverse=True)
    return {"generatedAt": now_iso(), "lastSyncOk": state.get("lastSyncOk"),
            "count": len(feat) + len(rest), "listings": feat + rest}


def run(max_pages=None, verify_retired=True):
    os.makedirs(DATA, exist_ok=True)
    logs = []
    def log(msg):
        line = "%s %s" % (datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S"), msg)
        print(line, flush=True); logs.append(line)
    state = load_json(STATE_F, {"listings": {}, "events": []})
    config = load_json(CONFIG_F, {})
    status = load_json(STATUS_F, {"errors": []})
    started = now_iso()
    status.update({"running": True, "lastSyncStart": started})
    save_json(STATUS_F, status)
    try:
        log("Sync iniciado")
        found, total, pages, complete = crawl(max_pages, log)
        ts = now_iso()
        events = []
        L = state["listings"]
        for k, r in found.items():
            r["category"] = classify(r["offerType"])
            h = fhash(r)
            old = L.get(k)
            if not old:
                r.update(firstSeen=ts, lastSeen=ts, status="active", missCount=0, hash=h,
                         priceHistory=[[ts, r["salePrice"] or r["rentPrice"]]])
                L[k] = r
                events.append({"t": ts, "type": "new", "key": k, "cat": r["category"]})
            else:
                changed = old.get("hash") != h
                if changed and (old.get("salePrice"), old.get("rentPrice")) != (r["salePrice"], r["rentPrice"]):
                    old.setdefault("priceHistory", []).append([ts, r["salePrice"] or r["rentPrice"]])
                    events.append({"t": ts, "type": "price", "key": k,
                                   "from": old.get("salePrice") or old.get("rentPrice"),
                                   "to": r["salePrice"] or r["rentPrice"]})
                elif changed:
                    events.append({"t": ts, "type": "update", "key": k})
                if old.get("status") == "retired":
                    events.append({"t": ts, "type": "reappeared", "key": k})
                keep = {x: old[x] for x in ("firstSeen", "priceHistory") if x in old}
                old.clear(); old.update(r); old.update(keep)
                old.update(lastSeen=ts, status="active", missCount=0, hash=h)
        retired_now = 0
        if complete:
            # Solo un sync COMPLETO puede contar ausencias (si falla la red no se toca nada)
            for k, r in L.items():
                if k in found or r["status"] == "retired":
                    continue
                r["missCount"] = r.get("missCount", 0) + 1
                if r["missCount"] >= MISS_LIMIT:
                    gone = True
                    if verify_retired:
                        try:
                            st, _ = http_get(r["url"], retries=1); time.sleep(DELAY)
                            gone = st != 200
                        except Exception:
                            gone = True  # la web devuelve bucle 308 para fichas inexistentes
                    if gone:
                        r["status"] = "retired"; r["retiredAt"] = ts; retired_now += 1
                        events.append({"t": ts, "type": "retired", "key": k})
                else:
                    r["status"] = "missing"   # se oculta por prudencia pero no se da de baja aún
        else:
            log("AVISO: sync incompleto (%d de %s); no se evalúan bajas" % (len(found), total))
        state["events"] = (events + state.get("events", []))[:500]
        state["lastSyncOk"] = ts
        state["sourceTotal"] = total
        save_json(STATE_F, strip_state(state))
        pub = build_public(state, config)
        save_json(PUBLIC_F, pub)
        cats = {}
        for r in L.values():
            if r["status"] == "active":
                cats[r["category"]] = cats.get(r["category"], 0) + 1
        summary = {"found": len(found), "sourceTotal": total, "pages": pages, "complete": complete,
                   "activeByCategory": cats, "published": pub["count"],
                   "new": sum(1 for e in events if e["type"] == "new"),
                   "priceChanges": sum(1 for e in events if e["type"] == "price"),
                   "retired": retired_now}
        log("Sync OK: %s" % json.dumps(summary, ensure_ascii=False))
        status.update({"running": False, "lastSyncOk": ts, "lastSyncEnd": now_iso(),
                       "lastResult": "ok", "summary": summary, "lastLog": logs[-60:]})
    except Exception as e:
        # Se conserva la última información válida (listings.json no se toca)
        log("ERROR en sync: %r" % (e,))
        status.update({"running": False, "lastSyncEnd": now_iso(), "lastResult": "error",
                       "lastLog": logs[-60:]})
        status.setdefault("errors", []).insert(0, {"t": now_iso(), "error": repr(e)})
        status["errors"] = status["errors"][:100]
        save_json(STATUS_F, status)
        return 1
    save_json(STATUS_F, status)
    return 0


def republish():
    """Regenera listings.json desde el estado (tras cambiar config en el panel)."""
    state = load_json(STATE_F, None)
    if state:
        save_json(PUBLIC_F, build_public(state, load_json(CONFIG_F, {})))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--max-pages", type=int)
    ap.add_argument("--republish", action="store_true")
    a = ap.parse_args()
    if a.republish:
        republish(); sys.exit(0)
    sys.exit(run(a.max_pages))
