"""python -m tapaworker_testing report [--project DIR] [--run-tests] [--json FILE] [--verbose]
python -m tapaworker_testing conformance [--project DIR]
python -m tapaworker_testing platform-conformance [--fixtures DIR] [--json]
python -m tapaworker_testing templates [--file FILE] [--json]

`report` exits 0 when the result is READY FOR REVIEW, 1 otherwise.
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

from .conformance import run_suite
from .platform_conformance import run_platform_suite, run_template_suite
from .report import build_report, format_report


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="python -m tapaworker_testing")
    sub = parser.add_subparsers(dest="cmd", required=True)
    rp = sub.add_parser("report", help="run every check and print the review report")
    rp.add_argument("--project", default=".")
    rp.add_argument("--run-tests", action="store_true", help="also run the project's pytest suite")
    rp.add_argument("--json", dest="json_out", help="write the JSON report to this file")
    rp.add_argument("--verbose", action="store_true", help="list passed checks too")
    cp = sub.add_parser("conformance", help="run the generic conformance fixtures through the runner")
    cp.add_argument("--project", default=".")
    pp = sub.add_parser("platform-conformance", help="run the platform gateway fixtures against the Python client")
    pp.add_argument("--fixtures", help="fixture directory (default: the copies bundled with this package)")
    pp.add_argument("--json", action="store_true", help="print [{name, status, message}] as JSON")
    tp = sub.add_parser("templates", help="run the workflow template cases against the Python renderer")
    tp.add_argument("--file", help="templates.json (default: the copy bundled with this package)")
    tp.add_argument("--json", action="store_true", help="print [{name, status, message}] as JSON")
    args = parser.parse_args(argv)
    if args.cmd in ("platform-conformance", "templates"):
        rows = (
            run_platform_suite(args.fixtures) if args.cmd == "platform-conformance" else run_template_suite(args.file)
        )
        if args.json:
            print(json.dumps(rows))
        else:
            for row in rows:
                print(f"{'pass' if row['status'] == 'passed' else 'FAIL'}  {row['name']}  {row['message']}".rstrip())
        return 0 if all(row["status"] == "passed" for row in rows) else 1
    if args.cmd == "report":
        report = build_report(args.project, run_tests=args.run_tests)
        if args.json_out:
            Path(args.json_out).parent.mkdir(parents=True, exist_ok=True)
            Path(args.json_out).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
        print(format_report(report, verbose=args.verbose))
        return 0 if report["result"] == "READY_FOR_REVIEW" else 1
    results = run_suite(args.project)
    for r in results:
        state = "skip" if r.skipped else "pass" if r.passed else "FAIL"
        print(f"{state}  {r.name}" + (f"  ({'; '.join(r.failures)})" if r.failures and not r.passed else ""))
    return 0 if all(r.passed for r in results) else 1


if __name__ == "__main__":
    sys.exit(main())
