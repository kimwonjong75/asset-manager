from __future__ import annotations

import csv
import hashlib
import json
import math
import sys
from collections import Counter
from pathlib import Path
from statistics import median

folder = Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent
manifest = json.loads((folder / "manifest.json").read_text(encoding="utf-8"))
date_min, date_max = manifest["daily_inclusive_window"]

def load(name):
    with (folder / name).open(encoding="utf-8-sig", newline="") as file:
        return list(csv.DictReader(file))

def sha(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()

def assert_distinct(rows, fields):
    keys = {tuple(row[key] for key in fields) for row in rows}
    assert len(keys) == len(rows), fields

for artifact in manifest["normalized_artifacts"]:
    path = folder / artifact["path"]
    assert path.is_file() and sha(path) == artifact["sha256"], path.name
raw_verified = 0
if (folder / "raw").is_dir():
    for artifact in manifest["raw_artifacts"]:
        path = folder / artifact["path"]
        assert path.is_file() and sha(path) == artifact["sha256"], path.name
        raw_verified += 1

daily = load("daily_prices.csv")
cover = load("coverage.csv")
running = Counter()
volume_rows = Counter()
assert_distinct(daily, ("symbol", "session_date"))
for r in daily:
    assert date_min <= r["session_date"] <= date_max
    o, h, l, c = [float(r[key]) for key in ("open", "high", "low", "close")]
    assert all(math.isfinite(x) and x > 0 for x in (o,h,l,c))
    assert l <= min(o,c) <= max(o,c) <= h
    if r["volume"]:
        volume = float(r["volume"])
        assert math.isfinite(volume) and volume >= 0
        if volume > 0:
            volume_rows[r["symbol"]] += 1
    running[r["symbol"]] += 1
assert len(daily) == manifest["counts"]["daily_bars"]
assert len(running) == manifest["symbols_valid_in_daily_panel"]
assert all(running[r["symbol"]] == int(r["observations"]) for r in cover)
assert all(volume_rows[r["symbol"]] == int(r["positive_volume_rows"]) for r in cover)

candidate = [r for r in cover if r["principal_ge_10m_candidate"] == "1"]
archive = [r for r in cover if r["archived_portfolio"] == "1"]
assert len(candidate) == 15 and len(archive) == 83
assert all(running[r["symbol"]] > 0 for r in archive)

spy = [r for r in daily if r["symbol"] == "SPY"]
market = load("market_daily.csv")
assert [r["us_session_date"] for r in market] == [r["session_date"] for r in spy]
for before, bar, context in zip(spy, spy[1:], market[1:]):
    want = 100 * (float(bar["open"]) / float(before["close"]) - 1)
    assert math.isclose(want, float(context["spy_overnight_gap_pct"]), abs_tol=1e-8)

intraday = load("intraday_5m.csv")
assert_distinct(intraday, ("symbol", "bar_start_utc"))
assert len(intraday) == manifest["counts"]["five_minute_bars"]
intraday_days = {s: len({r["ny_calendar_date"] for r in intraday if r["symbol"] == s})
                 for s in {r["symbol"] for r in intraday}}

adjusted = load("daily_yahoo_reference.csv")
assert_distinct(adjusted, ("symbol", "session_date"))
assert len(adjusted) == manifest["counts"]["adjusted_bars"]
actions = load("corporate_actions.csv")
assert_distinct(actions, ("symbol", "ex_date", "type"))
assert len(actions) == manifest["counts"]["corporate_actions"]

fomc = load("fomc_dates.csv")
assert_distinct(fomc, ("event_date_us", "event_type", "meeting_end_date"))
assert len(fomc) == manifest["counts"]["fomc_events"]
assert all(r["event_date_us"] >= r["meeting_end_date"] for r in fomc)

files = load("sec_filing_events.csv")
assert_distinct(files, ("cik", "accession"))
facts = load("sec_fundamentals.csv")
assert_distinct(facts, ("cik", "accession", "us_gaap_tag", "unit", "period_start", "period_end"))
assert len(facts) == manifest["counts"]["sec_fundamentals"] and len(files) == manifest["counts"]["sec_events"]
for r in files + facts:
    avail = r["conservative_first_us_session"]
    assert not avail or avail > r["filing_date"]
assert all(r["period_end"] <= r["filing_date"] for r in facts)

fx = load("fx_fed_reference.csv")
assert_distinct(fx, ("series", "observation_date"))
app_fx = {(r["symbol"], r["session_date"]): float(r["close"]) for r in daily if r["symbol"] in ("JPY=X", "KRW=X")}
fx_error = {}
for series, symbol in [("USDKRW", "KRW=X"), ("USDJPY", "JPY=X")]:
    paired_dates = [r for r in fx if r["series"] == series and (symbol, r["observation_date"]) in app_fx]
    gaps = [100 * abs(app_fx[(symbol, r["observation_date"])] / float(r["local_currency_per_usd"]) - 1) for r in paired_dates]
    if gaps:
        fx_error[series] = {"paired_days": len(gaps), "median_absolute_rate_difference_pct": round(median(gaps), 4),
                            "over_0_5_pct_days": sum(g > .5 for g in gaps)}

ai = load("ai_context_events.csv")
assert all(r["source_url"].startswith("https://") for r in ai)

report = {
    "status": "passed",
    "raw_files_hash_verified": raw_verified,
    "normalized_files_hash_verified": len(manifest["normalized_artifacts"]),
    "duplicate_daily_bars": 0,
    "invalid_ohlc_in_daily_output": 0,
    "portfolio_symbols_with_252_bars": sum(running[r["symbol"]] >= 252 for r in archive),
    "portfolio_symbols_with_252_positive_volume_bars": sum(volume_rows[r["symbol"]] >= 252 for r in archive),
    "current_candidates_with_252_positive_volume_bars": sum(volume_rows[r["symbol"]] >= 252 for r in candidate),
    "current_candidates_without_252_positive_volume_bars": [r["symbol"] for r in candidate if volume_rows[r["symbol"]] < 252],
    "5m_distinct_ny_calendar_dates": dict(sorted(intraday_days.items())),
    "sec_8k_results_filings": sum(r["event_type"].startswith("8K") for r in files),
    "sec_fact_rows_with_date_only": sum(r["availability_basis"] == "SEC_filing_date" for r in facts),
    "sec_price_symbols": len({r["price_symbol"] for r in facts}),
    "corporate_action_types": dict(Counter(r["type"] for r in actions)),
    "official_fx_reference_difference": fx_error,
    "ai_release_and_survey_markers": len(ai),
}
(folder / "qa_report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
print(json.dumps(report, ensure_ascii=False, indent=2))

