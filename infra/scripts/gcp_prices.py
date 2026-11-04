#!/usr/bin/env python3
"""Print real Google Cloud list prices for the services ExtraSchool uses.

    python infra/scripts/gcp_prices.py
    python infra/scripts/gcp_prices.py --service "Cloud SQL" --all
    python infra/scripts/gcp_prices.py --region us-central1

Prices come from the Cloud Billing Catalog API, which is what Google actually
bills against. The pricing pages on cloud.google.com render their tables in
JavaScript and third-party "GCP pricing" blogs are routinely a year stale, so
neither is a safe source for a sizing decision.

Spell Bee runs once a year. The whole architecture is shaped around not paying
by the hour for the other eleven months, so every instance-size decision needs
a number in front of it. Re-run this before changing one.

Authentication uses your gcloud login; the catalog is public pricing data, not
anything about this project's spend.

Two numbers the catalog will not tell you:

  * **Free tiers.** Cloud Run, Cloud Tasks and Cloud Logging each have one that
    comfortably covers an annual event. They are noted in FREE_TIER below and
    maintained by hand.
  * **Committed use discounts.** Irrelevant here — they need steady usage.
"""

from __future__ import annotations

import argparse
import json
import re
import shutil
import subprocess
import sys
import urllib.error
import urllib.request
from typing import Any, NamedTuple

CATALOG = "https://cloudbilling.googleapis.com/v1"
HOURS_PER_MONTH = 730


class Service(NamedTuple):
    service_id: str
    name: str
    pattern: str  # which SKUs of this service are worth showing


# Only the services ExtraSchool actually uses. Cloud SQL alone has ~1,500 SKUs,
# so each entry carries a filter; --all overrides it.
SERVICES: tuple[Service, ...] = (
    Service(
        "9662-B51E-5089",
        "Cloud SQL",
        r"PostgreSQL: (Zonal|Regional) - (Micro|Small) instance"
        r"|Cloud SQL: Backups"
        r"|PostgreSQL: Zonal - (Standard|Low cost) storage",
    ),
    Service(
        "152E-C115-5142",
        "Cloud Run",
        r"^Services (CPU|Memory) \(Request-based|^Requests$|^Jobs CPU|^Delayed Jobs Memory",
    ),
    Service("A2B5-E0F1-B0F3", "Memorystore (NOT USED)", r"(Pico|Nano|Standard Small) Node Mumbai"),
    Service(
        "95FF-2EF5-5EA1",
        "Cloud Storage",
        r"^(Standard|Nearline|Coldline|Archive) Storage Mumbai$"
        r"|^Regional Standard Class [AB] Operations$",
    ),
    Service("149C-F9EC-3994", "Artifact Registry", r"^Artifact Registry Storage$"),
    Service("EE82-7A5E-871C", "Secret Manager", r"^Secret (version replica storage|access|rotate)"),
    Service("F3A6-D7B7-9BDA", "Cloud Tasks", r"^Operations$"),
    Service("1F14-4801-0E16", "Cloud Scheduler", r"^Jobs$"),
    Service(
        "02DA-B362-D983",
        "Cloud Text-to-Speech",
        r"^Count of characters for (using )?(standard|wavenet|Chirp3-HD) voices",
    ),
    Service("5490-F7B7-8DF6", "Cloud Logging", r"^Log (Ingestion|Storage|Retention)"),
    Service("E505-1604-58F8", "Load balancing (NOT USED)", r"^Cloud Load Balancer Forwarding Rule"),
    Service("FA26-5236-B8B5", "Cloud DNS", r"^(Managed )?Zone|Queries"),
)

# Maintained by hand — the catalog API does not express free tiers.
FREE_TIER: dict[str, str] = {
    "Cloud Run": "2M requests, 360k GiB-s, 180k vCPU-s per month",
    "Cloud Tasks": "1M operations per month",
    "Cloud Scheduler": "3 jobs per month",
    "Cloud Logging": "50 GiB ingestion per project per month",
    "Cloud Storage": "5 GiB-months regional (US only — not asia-south1)",
    "Secret Manager": "6 active secret versions, 10k access operations",
}


def gcloud_path() -> str:
    """Locate gcloud.

    On Windows the thing on PATH that a shell runs is `gcloud.cmd`; the
    extensionless `gcloud` beside it is a bash script that subprocess cannot
    execute. shutil.which finds the bash one first under Git Bash, so try the
    .cmd explicitly before falling back.
    """
    for candidate in ("gcloud.cmd", "gcloud"):
        if found := shutil.which(candidate):
            return found
    sys.exit("gcloud is not on PATH. Install the Google Cloud CLI first.")


def access_token() -> str:
    try:
        out = subprocess.run(  # noqa: S603
            [gcloud_path(), "auth", "print-access-token"],
            capture_output=True,
            text=True,
            check=True,
            timeout=120,
        )
    except subprocess.CalledProcessError:
        sys.exit("Not logged in. Run: gcloud auth login")
    return out.stdout.strip()


def fetch_skus(service_id: str, token: str) -> list[dict[str, Any]]:
    skus: list[dict[str, Any]] = []
    page = ""
    while True:
        url = f"{CATALOG}/services/{service_id}/skus?currencyCode=USD&pageSize=5000"
        if page:
            url += f"&pageToken={page}"
        req = urllib.request.Request(url, headers={"Authorization": f"Bearer {token}"})  # noqa: S310
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:  # noqa: S310
                body = json.load(resp)
        except urllib.error.HTTPError as exc:
            return [{"__error__": f"HTTP {exc.code}"}]
        skus.extend(body.get("skus", []))
        page = body.get("nextPageToken", "")
        if not page:
            return skus


def unit_price(sku: dict[str, Any]) -> tuple[float, str]:
    expr = sku["pricingInfo"][0]["pricingExpression"]
    rates = expr["tieredRates"]
    # Tier 0 is often a zero-priced free allowance; the real rate is the first
    # non-zero tier. Showing 0.00 for everything would be worse than useless.
    for tier in rates:
        price = int(tier["unitPrice"].get("units", 0)) + tier["unitPrice"].get("nanos", 0) / 1e9
        if price:
            return price, expr["usageUnitDescription"]
    return 0.0, expr["usageUnitDescription"]


def monthly(price: float, unit: str) -> str:
    """Only hourly units convert cleanly to a monthly figure."""
    if "hour" in unit.lower() and "gibibyte hour" not in unit.lower():
        return f"{price * HOURS_PER_MONTH:>10.2f}"
    if "month" in unit.lower():
        return f"{price:>10.4f}"
    return " " * 10


def report(service: Service, token: str, region: str, show_all: bool) -> None:
    skus = fetch_skus(service.service_id, token)
    if skus and "__error__" in skus[0]:
        print(f"\n## {service.name}\n  could not read catalog: {skus[0]['__error__']}")
        return

    pattern = re.compile(r".") if show_all else re.compile(service.pattern, re.I)
    rows: dict[str, tuple[float, str]] = {}
    for sku in skus:
        regions = sku.get("serviceRegions", [])
        if region not in regions and "global" not in regions:
            continue
        desc = sku["description"]
        # "FDC Trial in ..." duplicates every Cloud SQL SKU at the same price.
        if desc.startswith("FDC Trial") or not pattern.search(desc):
            continue
        price, unit = unit_price(sku)
        if price:
            rows[desc] = (price, unit)

    print(f"\n## {service.name}")
    if free := FREE_TIER.get(service.name):
        print(f"   free tier: {free}")
    if not rows:
        print(f"   no matching SKUs in {region}")
        return
    for desc, (price, unit) in sorted(rows.items(), key=lambda kv: kv[1][0]):
        print(f"  {price:>12.6f} /{unit:<18} {monthly(price, unit)}  {desc}")


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--region", default="asia-south1")
    parser.add_argument("--service", help="only this service, by display name")
    parser.add_argument("--all", action="store_true", help="every SKU, not just the relevant ones")
    args = parser.parse_args()

    token = access_token()
    chosen = SERVICES
    if args.service:
        chosen = tuple(s for s in SERVICES if args.service.lower() in s.name.lower())
        if not chosen:
            sys.exit(f"Unknown service. Known: {', '.join(s.name for s in SERVICES)}")

    print(f"Google Cloud list prices - {args.region} — USD")
    print(f"{'unit price':>14}  {'unit':<19}{'$/month':>10}  description")
    for service in chosen:
        report(service, token, args.region, args.all)
    print("\nMonthly figures assume 730 hours. Per-request and per-GiB rates")
    print("have no monthly equivalent and are left blank.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
