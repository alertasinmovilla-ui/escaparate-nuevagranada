#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Construye la web de la TV para GitHub Pages.

  python3 build_site.py --expire-config          # si el destacado caducó, enabled=false en data/config.json
  python3 build_site.py --state estado --out _site

Solo se publica el reproductor y los datos de la TV. Nunca el panel, contraseñas,
estado interno ni el nombre de la agencia anunciante.
"""
import argparse, json, os, shutil, sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CONFIG = ROOT / "data" / "config.json"
FORBIDDEN_NAMES = ("admin", "password", "state.json", "status.json", "secret", "token", "supabase", ".env")


def special_expired(sp, now=None):
    ends = (sp or {}).get("endsAt")
    if not ends:
        return False
    now = now or datetime.now(timezone.utc)
    return now >= datetime.fromisoformat(ends.replace("Z", "+00:00"))


def expire_config():
    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    sp = cfg.get("special") or {}
    if sp.get("enabled", True) and special_expired(sp):
        sp["enabled"] = False
        cfg["special"] = sp
        CONFIG.write_text(json.dumps(cfg, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
        print("Destacado %s caducado (%s): enabled=false" % (sp.get("ref"), sp.get("endsAt")))
        return True
    print("Destacado sin cambios (enabled=%s)" % sp.get("enabled"))
    return False


def build(state_dir, out):
    out = Path(out)
    if out.exists():
        shutil.rmtree(out)
    shutil.copytree(ROOT / "site", out)
    (out / "data").mkdir()
    listings = Path(state_dir) / "listings.json"
    if not listings.exists():
        sys.exit("No hay listings.json válido en %s" % state_dir)
    raw = listings.read_text(encoding="utf-8")
    data = json.loads(raw)
    # Defensa extra: la TV nunca recibe la agencia aunque viniera en los datos.
    for it in data.get("listings", []):
        it.pop("agency", None)
        it.pop("agencyNumber", None)
    (out / "data" / "listings.json").write_text(json.dumps(data, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")

    cfg = json.loads(CONFIG.read_text(encoding="utf-8"))
    sp = cfg.get("special") or {}
    if sp and special_expired(sp):
        sp["enabled"] = False
    if not sp or sp.get("enabled") is False:
        # Destacado inactivo: su vídeo y foto dejan de formar parte de la web publicada.
        for k in ("videoUrl", "photoUrl"):
            f = sp.get(k)
            if f and (out / f).is_file():
                (out / f).unlink()
                print("Quitado de la web (destacado inactivo): %s" % f)
    cfg["special"] = sp
    (out / "data" / "config.json").write_text(json.dumps(cfg, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
    (out / ".nojekyll").write_text("")

    # Auditoría de privacidad
    for p in out.rglob("*"):
        n = p.name.lower()
        if any(x in n for x in FORBIDDEN_NAMES):
            sys.exit("Archivo no permitido en la publicación: %s" % p)
        if p.is_file() and p.suffix in (".json", ".js", ".html", ".css"):
            t = p.read_text(encoding="utf-8", errors="replace")
            for bad in ('"agency"', '"agencyNumber"', "SUPABASE", "supabase", "ghp_", "nfp_"):
                if bad in t:
                    sys.exit("Contenido no permitido (%s) en %s" % (bad, p))
    print("Web lista en %s: %s viviendas, destacado %s" % (out, data.get("count"), "activo" if sp.get("enabled") else "inactivo"))


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--expire-config", action="store_true")
    ap.add_argument("--state", default="estado")
    ap.add_argument("--out", default="_site")
    a = ap.parse_args()
    if a.expire_config:
        expire_config()
    else:
        build(a.state, a.out)
