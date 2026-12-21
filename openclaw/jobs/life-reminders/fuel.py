#!/usr/bin/env python3
"""Victorian Fair Fuel / Servo Saver digest (disabled until Pat confirms).

Official API (free, but requires a Service Victoria Consumer ID — do not
sign up automatically):
  GET https://api.fuel.service.vic.gov.au/open-data/v1/fuel/prices
  GET https://api.fuel.service.vic.gov.au/open-data/v1/fuel/reference-data/brands
  headers: x-consumer-id, x-transactionid (new UUID each request)
  Official items nest station identity under fuelStation; suburb is parsed from address.

Prices are delayed about 24 hours. This job stays disabled and will not
call the API unless a Consumer ID file is present AND enabled: true.

Dry-run uses fixtures/fuel-sample.json and never posts to Slack.
"""
from __future__ import annotations

import argparse
import json
import re
import urllib.parse
import uuid
from datetime import date, datetime, timedelta
from pathlib import Path

import common as C
import png_chart

CONFIG_PATH = C.ROOT / "config" / "fuel.yaml"
HISTORY_PATH = C.ROOT / "data" / "fuel-history.json"
CHART_DIR = C.ROOT / "data" / "charts"
API_URL = "https://api.fuel.service.vic.gov.au/open-data/v1/fuel/prices"
BRANDS_URL = "https://api.fuel.service.vic.gov.au/open-data/v1/fuel/reference-data/brands"
DEFAULT_TYPE = "U91"
_POSTCODE = re.compile(r"^\d{4}$")

# Common official-looking codes and labels. Exact codes come from the
# API reference-data/types once a Consumer ID is available.
TYPE_ALIASES = {
    "U91": {"u91", "ul91", "unleaded", "unleaded 91", "unleaded91", "91"},
    "P95": {"p95", "e95", "premium 95", "premium95", "95"},
    "P98": {"p98", "premium 98", "premium98", "98"},
    "DSL": {"dsl", "diesel", "dies"},
    "PDSL": {"pdsl", "premium diesel", "ultimate diesel"},
    "E10": {"e10"},
    "LPG": {"lpg"},
}


def parse_args() -> argparse.Namespace:
    p = argparse.ArgumentParser()
    p.add_argument("--dry-run", action="store_true")
    p.add_argument("--date")
    p.add_argument("--fixture")
    p.add_argument("--log")
    p.add_argument("--force-enabled", action="store_true", help="Ignore enabled:false for local dry-run only.")
    return p.parse_args()


def normalise_type(raw: str) -> str:
    t = (raw or DEFAULT_TYPE).strip().upper()
    if t in TYPE_ALIASES:
        return t
    low = (raw or "").strip().lower()
    for code, aliases in TYPE_ALIASES.items():
        if low in aliases:
            return code
    return t


def suburb_set(cfg: dict) -> list[str]:
    return [s.strip() for s in (cfg.get("suburbs") or []) if str(s).strip()]


TYPE_LABELS = {"U91": "Unleaded 91", "DSL": "Diesel", "PDSL": "Premium Diesel", "P95": "Premium 95", "P98": "Premium 98", "E10": "E10", "LPG": "LPG"}


def configured_types(cfg: dict) -> list[str]:
    raw = cfg.get("fuel_types") if cfg.get("fuel_types") else cfg.get("fuel_type") or DEFAULT_TYPE
    if isinstance(raw, str):
        raw = [raw]
    out = []
    for item in raw:
        code = normalise_type(str(item))
        if code not in out:
            out.append(code)
    return out or [DEFAULT_TYPE]


def type_label(cfg: dict, code: str) -> str:
    labels = cfg.get("fuel_type_labels") or {}
    if isinstance(labels, dict) and labels.get(code):
        return str(labels[code])
    if cfg.get("fuel_type_label") and len(configured_types(cfg)) == 1:
        return str(cfg["fuel_type_label"])
    return TYPE_LABELS.get(code, code)


def suburb_from_address(address: str) -> str:
    """Pull the locality out of a VIC street address (no dedicated suburb field)."""
    if not address:
        return ""
    parts = [p.strip() for p in str(address).split(",") if p.strip()]
    if not parts:
        return ""
    last = parts[-1]
    if _POSTCODE.fullmatch(last) and len(parts) >= 2:
        return parts[-2]
    m = re.search(r"^(.*?)(?:\s+VIC)?\s+(\d{4})(?:\s+VIC)?$", last, re.I)
    if m:
        maybe = re.sub(r"\s+VIC$", "", m.group(1).strip(), flags=re.I).strip()
        if maybe:
            return maybe
        if len(parts) >= 2:
            return parts[-2]
    return parts[-2] if len(parts) >= 2 else ""


def pretty_suburb(raw: str) -> str:
    s = " ".join((raw or "").split())
    if not s:
        return ""
    if s.isupper() or s.islower():
        return s.title()
    return s


def address_suburb(station: dict) -> str:
    for key in ("suburb", "locality", "town"):
        val = station.get(key)
        if val:
            return pretty_suburb(str(val).strip())
    return pretty_suburb(suburb_from_address(
        " ".join(
            str(station.get(k) or "")
            for k in ("address", "streetAddress", "fullAddress")
        )
        if not station.get("address")
        else str(station.get("address") or "")
    ))


def _norm_place(value: str) -> str:
    return " ".join((value or "").lower().split())


def _place_hit(value: str, suburbs: list[str]) -> bool:
    """Match a configured suburb against a locality or station name, not street names."""
    val = _norm_place(value)
    if not val:
        return False
    for s in suburbs:
        want = _norm_place(s)
        if not want:
            continue
        if val == want or val.startswith(want + " ") or val.endswith(" " + want) or f" {want} " in f" {val} ":
            return True
    return False


def _blob(station: dict) -> str:
    return " ".join(
        str(station.get(k) or "")
        for k in ("suburb", "locality", "town", "address", "streetAddress", "fullAddress", "name", "stationName", "brand")
    ).lower()


def _suburbs_hit(blob: str, suburbs: list[str]) -> bool:
    return any(s.lower() in blob for s in suburbs if s)


def station_matches(station: dict, suburbs: list[str], cfg: dict | None = None) -> bool:
    suburb = station.get("suburb") or address_suburb(station)
    name = str(station.get("name") or station.get("stationName") or "")
    if _place_hit(suburb, suburbs) or _place_hit(name, suburbs):
        return True
    for rule in (cfg or {}).get("always_include") or []:
        if not isinstance(rule, dict):
            continue
        brand = str(rule.get("brand") or "").strip().lower()
        blob = _blob(station)
        if brand and brand not in blob:
            continue
        extra = [s.strip() for s in (rule.get("suburbs") or []) if str(s).strip()]
        if extra and (_place_hit(suburb, extra) or _place_hit(name, extra) or _suburbs_hit(blob, extra)):
            return True
        if brand and not extra:
            return True
    return False


def _flatten_station(st: dict) -> dict:
    """Official payload nests identity under fuelStation; fixtures may already be flat."""
    nested = st.get("fuelStation") if isinstance(st.get("fuelStation"), dict) else {}
    merged = {**nested, **{k: v for k, v in st.items() if k != "fuelStation"}}
    return merged


def iter_prices(payload) -> list[dict]:
    """Flatten typical Fair Fuel shapes into station+price dicts."""
    if isinstance(payload, dict):
        details = (
            payload.get("fuelPriceDetails")
            or payload.get("data")
            or payload.get("stations")
            or payload.get("results")
            or []
        )
        if isinstance(details, dict):
            details = details.get("fuelPriceDetails") or details.get("stations") or [details]
    elif isinstance(payload, list):
        details = payload
    else:
        details = []
    rows = []
    for st in details:
        if not isinstance(st, dict):
            continue
        src = _flatten_station(st)
        address = src.get("address") or src.get("streetAddress") or src.get("fullAddress") or ""
        suburb = pretty_suburb(str(src.get("suburb") or src.get("locality") or suburb_from_address(str(address)) or "").strip())
        brand = src.get("brand") or src.get("brandName") or ""
        brand_id = src.get("brandId") or src.get("brand_id") or ""
        if not brand and brand_id:
            brand = brand_id
        base = {
            "station_id": str(src.get("stationId") or src.get("id") or src.get("station_id") or ""),
            "name": src.get("stationName") or src.get("name") or src.get("tradingName") or "Station",
            "brand": brand,
            "brand_id": brand_id,
            "suburb": suburb,
            "address": address,
            "lat": _coord(src, "latitude", "lat"),
            "lng": _coord(src, "longitude", "lng", "lon"),
        }
        prices = src.get("fuelPrices") or src.get("prices") or src.get("fuel_prices")
        if not prices:
            # already flat
            prices = [src]
        for p in prices:
            if not isinstance(p, dict):
                continue
            fuel = str(p.get("fuelType") or p.get("fuel_type") or p.get("type") or "")
            raw_price = p.get("price") if p.get("price") is not None else p.get("amount")
            try:
                price = float(raw_price)
            except (TypeError, ValueError):
                continue
            if not p.get("isAvailable", True):
                continue
            # API documents cents per litre. If a value looks like dollars, convert.
            cents = price * 100 if 0 < price < 10 else price
            rows.append({
                **base,
                "fuel_type": fuel,
                "cents": cents,
                "updated": p.get("updatedAt") or p.get("updated_at") or p.get("price_updated_at") or "",
            })
    return rows


def filter_rows(rows: list[dict], fuel_type: str, suburbs: list[str], cfg: dict | None = None) -> list[dict]:
    want = normalise_type(fuel_type)
    aliases = TYPE_ALIASES.get(want, set()) | {want.lower()}
    out = []
    for row in rows:
        code = normalise_type(row.get("fuel_type") or "")
        if code != want and (row.get("fuel_type") or "").strip().lower() not in aliases:
            continue
        # Rebuild a station-like dict for suburb match.
        if not station_matches(row, suburbs, cfg):
            continue
        out.append(row)
    # unique station, cheapest price wins
    best: dict[str, dict] = {}
    for row in out:
        key = row.get("station_id") or f"{row.get('name')}|{row.get('address')}"
        if key not in best or row["cents"] < best[key]["cents"]:
            best[key] = row
    return sorted(best.values(), key=lambda r: (r["cents"], r.get("suburb") or "", r.get("name") or ""))


def load_consumer_id(cfg: dict) -> str:
    path = Path(cfg.get("consumer_id_file") or (C.SECRETS_DIR / "servo-saver-consumer-id"))
    if not path.exists():
        return ""
    return path.read_text(encoding="utf-8").strip().splitlines()[0].strip() if path.read_text(encoding="utf-8").strip() else ""


def _api_headers(cfg: dict) -> dict[str, str]:
    consumer = load_consumer_id(cfg)
    if not consumer:
        raise RuntimeError("Servo Saver Consumer ID file is missing; job stays idle until Pat supplies it.")
    return {
        "User-Agent": C.USER_AGENT,
        "Accept": "application/json",
        "x-consumer-id": consumer,
        "x-transactionid": str(uuid.uuid4()),
    }


def fetch_live(cfg: dict) -> dict:
    raw = C.http_get_retry(API_URL, headers=_api_headers(cfg), timeout=45, retries=1)
    return json.loads(raw.decode("utf-8"))


def fetch_brand_map(cfg: dict) -> dict[str, str]:
    """Map brandId -> display name. Official prices payload only has brandId."""
    raw = C.http_get_retry(BRANDS_URL, headers=_api_headers(cfg), timeout=45, retries=1)
    data = json.loads(raw.decode("utf-8"))
    brands = data.get("brands") or data.get("data") or []
    out: dict[str, str] = {}
    for b in brands:
        if isinstance(b, dict) and b.get("id") and b.get("name"):
            out[str(b["id"])] = str(b["name"])
    return out


def apply_brand_map(rows: list[dict], mapping: dict[str, str]) -> None:
    for row in rows:
        bid = str(row.get("brand_id") or "")
        if bid and mapping.get(bid):
            row["brand"] = mapping[bid]
        elif bid and row.get("brand") == bid:
            row["brand"] = ""


def update_history(day: date, fuel_type: str, cheapest: list[dict], rows: list[dict]) -> list[dict]:
    hist = C.load_json(HISTORY_PATH, default={"series": []}) or {"series": []}
    avg = None
    if rows:
        avg = round(sum(r["cents"] for r in rows) / len(rows), 1)
    low = cheapest[0]["cents"] if cheapest else None
    entry = {"date": day.isoformat(), "fuel_type": fuel_type, "avg_cents": avg, "min_cents": low, "n": len(rows)}
    series = [s for s in hist.get("series") or [] if not (s.get("date") == entry["date"] and s.get("fuel_type") == fuel_type)]
    series.append(entry)
    series.sort(key=lambda s: s.get("date") or "")
    hist["series"] = series[-60:]
    hist["updated_at"] = C.melbourne_now().isoformat(timespec="seconds")
    C.save_json(HISTORY_PATH, hist)
    return [s for s in hist["series"] if s.get("fuel_type") == fuel_type]


NAV_BUTTONS_PATH = C.ROOT / "data" / "fuel-nav-buttons.json"
BRAND_SHORT = {
    "metro petroleum": "Metro",
    "reddy express": "Reddy",
    "shell reddy express": "Reddy",
    "coles express": "Coles",
    "united petroleum": "United",
}


def _coord(src: dict, *keys: str):
    loc = src.get("location") if isinstance(src.get("location"), dict) else {}
    for k in keys:
        for holder in (loc, src):
            val = holder.get(k)
            try:
                if val is not None and str(val).strip() != "":
                    return float(val)
            except (TypeError, ValueError):
                continue
    return None


def _nav_brand(st: dict) -> str:
    brand = (st.get("brand") or "").strip() or _short_name(st)
    return BRAND_SHORT.get(brand.lower(), brand)


def _nav_suburb(st: dict) -> str:
    # Same suburb text as the message line in format_tidy.
    return pretty_suburb(st.get("suburb") or address_suburb(st) or "")


def nav_button(st: dict) -> dict | None:
    label = " ".join(p for p in ("🧭", _nav_brand(st), _nav_suburb(st)) if p)
    lat, lng = st.get("lat"), st.get("lng")
    if isinstance(lat, float) and isinstance(lng, float):
        dest = f"{lat:.6f},{lng:.6f}"
    else:
        name = _short_name(st)
        addr = " ".join(str(st.get("address") or "").split())
        dest = ", ".join(p for p in (name, addr) if p)
    if not dest:
        return None
    url = "https://www.google.com/maps/dir/?api=1&destination=" + urllib.parse.quote(dest, safe=",") + "&travelmode=driving"
    return {"text": label, "url": url}


def nav_buttons(cfg: dict, sections: list[dict]) -> list[dict]:
    """One Google Maps nav button per unique station listed in the tidy message."""
    n = int(cfg.get("tidy_count") or 3)
    seen: set[str] = set()
    out: list[dict] = []
    for sec in sections:
        for st in (sec.get("cheapest") or [])[:n]:
            key = st.get("station_id") or f"{st.get('name')}|{st.get('address')}"
            if key in seen:
                continue
            seen.add(key)
            btn = nav_button(st)
            if btn:
                out.append(btn)
    return out


def write_nav_buttons(buttons: list[dict], *, dry_run: bool) -> None:
    path = NAV_BUTTONS_PATH.with_name("fuel-nav-buttons-dryrun.json") if dry_run else NAV_BUTTONS_PATH
    try:
        C.ensure_dir(path.parent)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps(buttons, ensure_ascii=False), encoding="utf-8")
        tmp.replace(path)
    except Exception as e:
        C.job_log("fuel", f"nav buttons not written: {type(e).__name__}")


def _station_line(i: int, st: dict) -> str:
    dollars = st["cents"] / 100.0
    suburb = st.get("suburb") or address_suburb(st) or "（郊区未标注）"
    brand = (st.get("brand") or "").strip()
    name = st.get("name") or "Station"
    who = f"{brand} {name}".strip() if brand and brand.lower() not in name.lower() else name
    return f"{i}. {dollars:.3f} 澳元/升  {who}，{suburb}"


def format_sections(cfg: dict, day: date, sections: list[dict]) -> str:
    labels = "、".join(s["label"] for s in sections) or "油价"
    region = cfg.get("region_label") or "东部和东南墨尔本"
    lines = [f"油价提醒（{labels}，{region}，{C.format_day(day)}）"]
    for sec in sections:
        lines.append("")
        lines.append(f"*{sec['label']}*")
        cheapest = sec["cheapest"]
        if not cheapest:
            lines.append("所选郊区今天没有匹配到可用价格。")
        else:
            n = min(len(cheapest), int(cfg.get("cheapest") or 5))
            lines.append(f"最便宜的 {n} 个加油站：")
            lines.extend(_station_line(i, st) for i, st in enumerate(cheapest[:n], 1))
        if sec.get("spark"):
            lines.append(f"近{len(sec['series'])}日最低价趋势：{sec['spark']}")
        if sec.get("chart_path"):
            lines.append(f"趋势图已保存：{sec['chart_path']}")
    return "\n".join(lines)


def _short_name(st: dict) -> str:
    import re as _re
    name = (st.get("name") or "Station").strip()
    name = _re.sub(r"\s*\(.*?\)", "", name).replace(",", "").strip()
    return " ".join(w.capitalize() if w.isupper() and len(w) > 3 else w for w in name.split())


def format_tidy(cfg: dict, day: date, sections: list[dict]) -> str:
    n = int(cfg.get("tidy_count") or 3)
    names = {"Unleaded 91": "91 汽油", "Diesel": "柴油", "Premium Diesel": "高级柴油"}
    lines = [f"⛽ *今日油价* · {C.format_day(day)}"]
    for sec in sections:
        lines.append("")
        lines.append(f"*{names.get(sec['label'], sec['label'])}*")
        cheapest = sec["cheapest"][:n]
        if not cheapest:
            lines.append("今天无数据")
            continue
        for st in cheapest:
            brand = (st.get("brand") or "").strip() or _short_name(st)
            suburb = pretty_suburb(st.get("suburb") or address_suburb(st) or "")
            lines.append(f"{st['cents'] / 100.0:.3f}  {brand} {suburb}".rstrip())
    return "\n".join(lines)


def main() -> int:
    args = parse_args()
    today = date.fromisoformat(args.date) if args.date else C.melbourne_now().date()
    cfg = C.load_yaml(CONFIG_PATH)
    log = Path(args.log) if args.log else (C.ROOT / "dryrun" / f"fuel-{today.isoformat()}.txt" if args.dry_run else None)
    enabled = bool(cfg.get("enabled")) or (args.force_enabled and args.dry_run)
    if not enabled:
        # Disabled by design until Pat confirms settings / Consumer ID.
        C.job_log("fuel", "disabled; leaving idle")
        return C.emit(None, dry_run=args.dry_run, log_path=log)
    types = configured_types(cfg)
    suburbs = suburb_set(cfg)
    try:
        if args.fixture:
            payload = json.loads(Path(args.fixture).read_text(encoding="utf-8"))
        elif args.dry_run and not load_consumer_id(cfg):
            payload = json.loads((C.ROOT / "fixtures" / "fuel-sample.json").read_text(encoding="utf-8"))
        else:
            payload = fetch_live(cfg)
        all_rows = iter_prices(payload)
        if not args.fixture:
            try:
                apply_brand_map(all_rows, fetch_brand_map(cfg) if load_consumer_id(cfg) else {})
            except Exception as e:
                C.job_log("fuel", f"brand map skipped: {e}")
        keep = int(cfg.get("trend_days") or 14)
        cutoff = (today - timedelta(days=keep - 1)).isoformat()
        sections = []
        for fuel_type in types:
            rows = filter_rows(all_rows, fuel_type, suburbs, cfg)
            cheapest = rows[: int(cfg.get("cheapest") or 5)]
            if args.dry_run:
                hist = payload.get("_history") if isinstance(payload, dict) else None
                series = [s for s in (hist or []) if s.get("fuel_type") == fuel_type]
                if rows:
                    series = [s for s in series if s.get("date") != today.isoformat()]
                    series.append({
                        "date": today.isoformat(),
                        "fuel_type": fuel_type,
                        "avg_cents": round(sum(r["cents"] for r in rows) / len(rows), 1),
                        "min_cents": cheapest[0]["cents"] if cheapest else None,
                        "n": len(rows),
                    })
            else:
                series = update_history(today, fuel_type, cheapest, rows)
            series = [s for s in series if (s.get("date") or "") >= cutoff]
            points = [(s["date"], float(s["min_cents"])) for s in series if s.get("min_cents") is not None]
            label = type_label(cfg, fuel_type)
            suffix = "dryrun" if args.dry_run else today.isoformat()
            chart_path = CHART_DIR / f"fuel-{fuel_type.lower()}-{suffix}.png"
            if points:
                png_chart.price_chart(
                    chart_path,
                    points,
                    title=f"{label}  {points[0][0]} - {points[-1][0]}  c/L",
                )
            else:
                chart_path = None
            sections.append({
                "code": fuel_type,
                "label": label,
                "cheapest": cheapest,
                "series": series,
                "spark": png_chart.sparkline([s.get("min_cents") for s in series]),
                "chart_path": chart_path,
            })
        msg = format_tidy(cfg, today, sections) if cfg.get("tidy") else format_sections(cfg, today, sections)
        write_nav_buttons(nav_buttons(cfg, sections), dry_run=args.dry_run)
        return C.emit(msg, dry_run=args.dry_run, log_path=log)
    except Exception as e:
        C.job_log("fuel", str(e))
        write_nav_buttons([], dry_run=args.dry_run)
        if args.dry_run:
            return C.emit(f"（dry-run 失败：{e}）", dry_run=True, log_path=log)
        return C.emit(None, dry_run=False, log_path=log)


if __name__ == "__main__":
    raise SystemExit(main())
