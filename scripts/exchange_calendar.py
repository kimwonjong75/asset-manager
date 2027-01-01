"""Refresh local-date market closures without depending on the browser or a brokerage account."""
import json
import os
import re
import time
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

import requests
from lxml import etree, html

KRX = "https://open.krx.co.kr"
FORM = "/contents/MKD/01/0110/01100305/MKD01100305.jsp"
NYSE = "https://www.nyse.com/trade/hours-calendars"
OUTPUT = Path(__file__).resolve().parents[1] / "constants" / "exchangeCalendar.json"
KST = timezone(timedelta(hours=9))


def checked(year, days, early=()):
    """Only complete, unique, non-overlapping local weekdays can enter a snapshot."""
    for value in [*days, *early]:
        day = date.fromisoformat(value)
        if day.year != year or day.weekday() >= 5 or day.isoformat() != value:
            raise ValueError(f"invalid trading date {value}")
    if len(set(days) | set(early)) != len(days) + len(early):
        raise ValueError(f"duplicate trading date in {year}")
    return {"closed": sorted(days), "early": sorted(early)}


def parse_krx(data, year):
    rows = data["block1"]
    if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
        raise ValueError("invalid KRX rows")
    days = [row["calnd_dd"] for row in rows]
    last = date(year, 12, 31)
    last -= timedelta(days=max(0, last.weekday() - 4))
    if not (10 <= len(days) <= 30 and last.isoformat() in days
            and any("설날" in row["holdy_nm"] for row in rows)
            and any("추석" in row["holdy_nm"] for row in rows)):
        raise ValueError(f"KRX {year} incomplete ({len(days)} days)")
    for md in ("01-01", "03-01", "05-01", "05-05", "06-06", "07-17", "08-15", "10-03", "10-09", "12-25"):
        value = f"{year}-{md}"
        if md == "07-17" and year < 2026:
            continue
        if date.fromisoformat(value).weekday() < 5 and value not in days:
            raise ValueError(f"KRX missing {value}")
    return checked(year, days)


def krx_year(session, year):
    # The public stock-market form issues a single-use query code per submission.
    code = session.post(KRX + "/contents/COM/GenerateOTP.jspx", timeout=12, data={
        "bld": "MKD/01/0110/01100305/mkd01100305_01", "name": "form"})
    code.raise_for_status()
    if not code.text.strip() or len(code.content) > 512:
        raise ValueError("KRX form unavailable")
    result = session.post(KRX + "/contents/OPN/99/OPN99000001.jspx", timeout=12, data={
        "search_bas_yy": year, "gridTp": "KRX", "pagePath": FORM, "code": code.text.strip()})
    result.raise_for_status()
    return parse_krx(result.json(), year)


def parse_nyse(source):
    doc = html.fromstring(source)
    for note in doc.xpath("//sup"):
        note.drop_tree()
    rows = doc.xpath("//table[.//th[contains(., 'Holiday')]]//tr")
    years = [int(cell.text_content().strip()) for cell in rows[0][1:]]
    if not years or years != list(range(years[0], years[0] + len(years))) or len(years) > 5:
        raise ValueError("NYSE year headings missing")
    closed = {year: [] for year in years}
    early = {year: [] for year in years}
    for row in rows[1:]:
        if len(row) != len(years) + 1:
            raise ValueError("NYSE missing holiday cells")
        for year, cell in zip(years, row[1:]):
            value = " ".join(cell.text_content().split())
            # NYSE does not observe a Saturday New Year's Day on the prior Friday.
            if value in ("—", "--", "-") and date(year, 1, 1).weekday() == 5 and "New Year" in row[0].text_content():
                continue
            match = re.match(r"([A-Za-z]+),\s*([A-Za-z]+ \d{1,2})\b", value)
            if not match:
                raise ValueError(f"NYSE invalid date for {year}")
            day = datetime.strptime(f"{match[2]} {year}", "%B %d %Y").date()
            if day.strftime("%A") != match[1]:
                raise ValueError(f"NYSE weekday mismatch for {year}")
            closed[year].append(day.isoformat())

    # Only regular-market 1 pm notices, never options, overnight or late sessions.
    for item in doc.xpath("//li|//p[not(ancestor::li)]"):
        text = " ".join(item.text_content().split())
        if "close early at 1:00 p.m." not in text:
            continue
        sentence = text.split("p.m.", 1)[1].split(" on ", 1)[-1].split(".", 1)[0]
        for value in re.findall(r"[A-Z][a-z]+ \d{1,2}, 20\d\d", sentence):
            day = datetime.strptime(value, "%B %d, %Y").date()
            if day.year in early:
                early[day.year].append(day.isoformat())

    result = {}
    for year, days in closed.items():
        # Every complete NYSE year includes Good Friday and the Friday after Thanksgiving (half day).
        minimum = 9 if date(year, 1, 1).weekday() == 5 else 10
        expected = {date(year, month, day).isoformat() for month, day in [(7, 3), (12, 24)]
                    if date(year, month, day).weekday() < 5} - set(days)
        expected.update((date.fromisoformat(d) + timedelta(days=1)).isoformat()
                        for d in days if d[5:7] == "11" and date.fromisoformat(d).weekday() == 3)
        if not (minimum <= len(days) <= 16 and 1 <= len(early[year]) <= 5
                and expected.issubset(early[year])
                and any(d[5:7] in ("03", "04") for d in days)
                and any(d[5:7] == "11" for d in early[year])):
            raise ValueError(f"NYSE {year} incomplete")
        result[str(year)] = checked(year, days, early[year])
    return result


def seoul_year(year):
    # Read the same service URL as the web app. No user holdings or credentials are sent.
    config = (OUTPUT.parent / "api.ts").read_text(encoding="utf-8")
    url = re.search(r"CLOUD_RUN_BASE_URL\s*=.*?['\"](https://[a-z0-9.-]+\.run\.app)['\"]", config, re.S)
    if not url:
        raise ValueError("missing calendar service")
    response = requests.get(url[1] + "/krx-calendar", params={"year": year}, timeout=25)
    response.raise_for_status()
    return parse_krx(response.json(), year)


def nyse_years():
    headers = {"Accept": "text/html", "Accept-Language": "en-US",
               "User-Agent": "AssetManagerCalendar/1.0 (+https://github.com/kimwonjong75/asset-manager)"}
    for attempt in range(3):
        try:
            response = requests.get(NYSE, headers=headers, timeout=15)
            response.raise_for_status()
            return parse_nyse(response.content.decode("utf-8"))
        except (requests.Timeout, requests.ConnectionError, requests.HTTPError) as exc:
            if attempt == 2 or (exc.response is not None and exc.response.status_code not in (500, 502, 503, 504)):
                raise
            time.sleep(2 ** (attempt + 1))


def refresh(calendar, today, use_seoul=False):
    year = today.year
    month = today.isoformat()[:7]
    confirmed = calendar.setdefault("verifiedMonth", {})
    fetched = {"kr": [], "us": []}
    pending = list(range(year, year + 3))
    if use_seoul:
        for target in pending.copy():
            try:
                calendar["KR"][str(target)] = seoul_year(target)
                fetched["kr"].append(str(target))
                pending.remove(target)
            except (requests.RequestException, ValueError, KeyError, TypeError) as exc:
                print(f"::warning::KRX {target} Seoul service unavailable ({type(exc).__name__})")
    try:
        with requests.Session() as session:
            session.headers.update({"User-Agent": "Mozilla/5.0", "Referer": KRX + FORM})
            if pending:
                session.get(KRX + FORM, timeout=12).raise_for_status()
            session.headers.update({"X-Requested-With": "XMLHttpRequest", "Origin": KRX})
            for target in pending:
                try:
                    calendar["KR"][str(target)] = krx_year(session, target)
                    fetched["kr"].append(str(target))
                    print(f"KRX {target}: {len(calendar['KR'][str(target)]['closed'])} holidays")
                except (requests.RequestException, ValueError, KeyError, TypeError) as exc:
                    print(f"::warning::KRX {target} retained ({type(exc).__name__})")
    except requests.RequestException as exc:
        print(f"::warning::KRX unavailable ({type(exc).__name__})")
    if str(year) in fetched["kr"]:
        confirmed["KR"] = month

    try:
        years = nyse_years()
        # The exchange can roll to next year's table in December.
        if str(year) not in years and not (today.month == 12 and str(year + 1) in years):
            raise ValueError("NYSE stale table")
        calendar["US"].update(years)
        fetched["us"].extend(years)
        confirmed["US"] = month
        print(f"NYSE verified {', '.join(years)}")
    except (requests.RequestException, ValueError, IndexError, KeyError, TypeError, etree.ParserError) as exc:
        reason = exc.response.status_code if isinstance(exc, requests.HTTPError) and exc.response is not None else type(exc).__name__
        print(f"::warning::NYSE retained ({reason})")

    if os.getenv("GITHUB_OUTPUT"):
        with open(os.environ["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
            for key, years in fetched.items():
                print(f"{key}={','.join(years) or 'cached'}", file=output)
    for market in ("KR", "US"):
        if str(year) not in calendar[market]:
            raise ValueError(f"{market} {year} has no verified calendar")
        if confirmed.get(market, "") < month:
            print(f"::warning::{market} using last confirmed schedule")
    return calendar


if __name__ == "__main__":
    snapshot = refresh(json.loads(OUTPUT.read_text(encoding="utf-8")), datetime.now(KST).date(),
                       use_seoul=os.getenv("GITHUB_ACTIONS") == "true")
    OUTPUT.write_text(json.dumps(snapshot, indent=2, sort_keys=True) + "\n", encoding="utf-8", newline="\n")
