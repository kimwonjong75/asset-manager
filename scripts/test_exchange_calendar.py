import json
import os
import unittest
from datetime import date
from unittest.mock import patch

import requests

import exchange_calendar as ec


def sample_nyse():
    dates = ["—", "Monday, January 17", "Monday, February 21", "Friday, April 14",
             "Monday, May 29", "Monday, June 19", "Tuesday, July 4", "Monday, September 4",
             "Thursday, November 23", "Monday, December 25"]
    rows = "".join(f"<tr><th>{'New Year' if i == 0 else 'Holiday'}</th>"
                   f"<td>{d}<sup>5</sup></td></tr>" for i, d in enumerate(dates))
    return ("<table><tr><th>Holiday</th><th>2028</th></tr>" + rows + "</table>"
            "<li>Each market will close early at 1:00 p.m. (1:15 p.m. for eligible options) "
            "on Monday, July 3, 2028, and Tuesday, July 3, 2029.</li>"
            "<p>Each market will close early at 1:00 p.m. on November 24, 2028.</p>")


@patch.dict(os.environ, {"GITHUB_OUTPUT": ""})
@patch.object(ec.time, "sleep", new=lambda seconds: None)
@patch("exchange_calendar.print", create=True, new=lambda *a, **k: None)
class CalendarTest(unittest.TestCase):
    def setUp(self):
        self.data = json.loads(ec.OUTPUT.read_text(encoding="utf-8"))

    def test_krx_full_year_and_truncation(self):
        year = self.data["KR"]["2027"]
        rows = [{"calnd_dd": d, "holdy_nm": "설날" if "-02-" in d else "추석" if "-09-" in d else ""}
                for d in year["closed"]]
        self.assertEqual(ec.parse_krx({"block1": rows}, 2027), year)
        for bad in ([], rows[:-1], rows + rows[:1], rows[1:]):
            with self.assertRaises(ValueError):
                ec.parse_krx({"block1": bad}, 2027)

    def test_nyse_footnotes_and_saturday_new_year(self):
        parsed = ec.parse_nyse(sample_nyse())["2028"]
        self.assertEqual(len(parsed["closed"]), 9)
        self.assertIn("2028-04-14", parsed["closed"])
        self.assertEqual(parsed["early"], ["2028-07-03", "2028-11-24"])

    @patch.object(ec.requests, "get")
    def test_transient_nyse_outage(self, get):
        response = requests.Response()
        response.status_code = 200
        response._content = sample_nyse().encode()
        get.side_effect = [requests.Timeout(), response]
        self.assertIn("2028", ec.nyse_years())
        self.assertEqual(get.call_count, 2)

    def test_invalid_dates_and_missing_notice(self):
        for bad in ("2029-01-01", "2028-01-01", "2028-02-30"):
            with self.assertRaises(ValueError):
                ec.checked(2028, [bad])
        for bad in (sample_nyse().replace("July 3, 2028", "July 3, 2029"),
                    sample_nyse().replace("Friday, April 14", "Friday, April 15")):
            with self.assertRaises(ValueError):
                ec.parse_nyse(bad)

    @patch.object(ec.requests, "get", side_effect=requests.Timeout)
    @patch.object(ec.requests, "Session")
    @patch.object(ec, "krx_year")
    def test_rollover_partial_failure_and_removal(self, krx, session, nyse):
        # A withdrawn closure must disappear; a failed market or year stays untouched.
        prior_us = self.data["US"].copy()
        prior_kr = self.data["KR"]["2029"]
        new = self.data["KR"]["2028"]
        self.data["KR"]["2028"] = {"closed": new["closed"] + ["2028-01-04"], "early": []}
        krx.side_effect = [new, ValueError(), requests.Timeout()]
        got = ec.refresh(self.data, date(2028, 1, 1))
        self.assertEqual([c.args[1] for c in krx.call_args_list], [2028, 2029, 2030])
        self.assertEqual(got["KR"]["2028"], new)
        self.assertEqual(got["KR"]["2029"], prior_kr)
        self.assertEqual(got["US"], prior_us)

    @patch.object(ec.requests, "Session", side_effect=requests.Timeout)
    @patch.object(ec.requests, "get")
    def test_us_updates_during_krx_outage(self, nyse, session):
        nyse.return_value.content = sample_nyse().encode()
        prior_kr = self.data["KR"].copy()
        self.data["US"].pop("2028")
        got = ec.refresh(self.data, date(2028, 1, 1))
        self.assertEqual(got["KR"], prior_kr)
        self.assertEqual(got["US"]["2028"]["early"], ["2028-07-03", "2028-11-24"])

    @patch.object(ec.requests, "get", side_effect=requests.Timeout)
    @patch.object(ec.requests, "Session")
    @patch.object(ec, "krx_year")
    @patch.object(ec, "seoul_year")
    def test_only_failed_year_retried(self, seoul, direct, session, nyse):
        old = self.data["KR"].copy()
        seoul.side_effect = [old["2027"], ValueError(), old["2029"]]
        direct.return_value = old["2028"]
        self.data["KR"] = {}
        got = ec.refresh(self.data, date(2027, 1, 1), use_seoul=True)
        self.assertEqual(got["KR"], {k: old[k] for k in ("2027", "2028", "2029")})
        self.assertEqual([c.args[1] for c in direct.call_args_list], [2028])
