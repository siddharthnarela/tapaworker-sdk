"""pytest plugin (auto-registered through the pytest11 entry point).

Fixtures:
    tapaworker_project   Path of the project under test (nearest tapaworker.resource.yaml; --tapaworker-project)
    tapaworker_config    dict of default config for every invoke (override in conftest.py)
    tapaworker_secrets   dict of default secrets for every invoke (override in conftest.py)
    fake_http            FakeHTTP: canned responses for ctx.fetch
    fake_knowledge       FakeKnowledge: backs ctx.knowledge.search
    fake_resources       FakeResources: other resources (ctx.resources.invoke, workflow steps)
    fake_platform        FakePlatform behind ctx.crm / ctx.email / ctx.calendar (limits, safe mode, connections)
    fake_crm             FakeCRM view of fake_platform: add_contact, contacts, notes, calls
    fake_email           FakeEmail view: sent, captured, outbox
    fake_calendar        FakeCalendar view: add_slots, bookings
    harness              ResourceHarness for the project (real network blocked unless the test is live)
    invoke               harness.invoke(action, input, *, config, secrets, permissions, context) -> InvokeResult
    mock_context         harness.context(action, ...) -> ActionContext for unit tests of helpers
    tapaworker_conformance  runs the generic conformance suite; .assert_passes()

Markers:
    @pytest.mark.tapaworker_live   real HTTP to network.allow hosts; skipped unless TAPAWORKER_LIVE=1
Options:
    --tapaworker-report=PATH       write the standard test report (JSON) after the session and print the summary
"""

from __future__ import annotations

import json
import os
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from tapaworker.fake_platform import FakePlatform
from tapaworker.manifest import find_manifest

from .conformance import FixtureResult, bundled_generic_fixtures, run_suite
from .fakes import FakeCalendar, FakeCRM, FakeEmail, FakeHTTP, FakeKnowledge, FakeResources, network_guard
from .harness import ResourceHarness


def pytest_addoption(parser: pytest.Parser) -> None:
    group = parser.getgroup("tapaworker")
    group.addoption(
        "--tapaworker-project",
        default=None,
        help="resource project directory (default: nearest tapaworker.resource.yaml)",
    )
    group.addoption("--tapaworker-report", default=None, help="write the TapAworker test report (JSON) to this path")


_COUNTS: dict[str, int] = {"passed": 0, "failed": 0, "skipped": 0}


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line("markers", "tapaworker_live: test uses the real network (set TAPAWORKER_LIVE=1 to run)")
    _COUNTS.update(passed=0, failed=0, skipped=0)


def pytest_collection_modifyitems(config: pytest.Config, items: list[pytest.Item]) -> None:
    if os.environ.get("TAPAWORKER_LIVE") == "1":
        return
    skip = pytest.mark.skip(reason="live test: set TAPAWORKER_LIVE=1 to run")
    for item in items:
        if "tapaworker_live" in item.keywords:
            item.add_marker(skip)


def pytest_runtest_logreport(report: pytest.TestReport) -> None:
    if report.when == "call":
        _COUNTS["passed" if report.passed else "failed" if report.failed else "skipped"] += 1
    elif report.failed:
        _COUNTS["failed"] += 1
    elif report.skipped and report.when == "setup":
        _COUNTS["skipped"] += 1


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:
    path = session.config.getoption("--tapaworker-report")
    if not path:
        return
    from .report import build_report, format_report

    project = _project_dir(session.config, Path(str(session.config.rootpath)))
    report = build_report(project, pytest_counts=dict(_COUNTS))
    Path(path).write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    tr = session.config.pluginmanager.get_plugin("terminalreporter")
    if tr is not None:
        tr.write_line("")
        for line in format_report(report).splitlines():
            tr.write_line(line)


def _project_dir(config: pytest.Config, start: Path) -> Path:
    opt = config.getoption("--tapaworker-project")
    if opt:
        return Path(opt).resolve()
    return find_manifest(start).parent


@pytest.fixture
def tapaworker_project(request: pytest.FixtureRequest) -> Path:
    return _project_dir(request.config, Path(str(request.path)).parent)


@pytest.fixture
def tapaworker_config() -> dict[str, Any]:
    return {}


@pytest.fixture
def tapaworker_secrets() -> dict[str, str]:
    return {}


@pytest.fixture
def fake_http() -> FakeHTTP:
    return FakeHTTP()


@pytest.fixture
def fake_knowledge() -> FakeKnowledge:
    return FakeKnowledge()


@pytest.fixture
def fake_resources() -> FakeResources:
    return FakeResources()


@pytest.fixture
def fake_platform() -> FakePlatform:
    return FakePlatform()


@pytest.fixture
def fake_crm(fake_platform: FakePlatform) -> FakeCRM:
    return FakeCRM(fake_platform)


@pytest.fixture
def fake_email(fake_platform: FakePlatform) -> FakeEmail:
    return FakeEmail(fake_platform)


@pytest.fixture
def fake_calendar(fake_platform: FakePlatform) -> FakeCalendar:
    return FakeCalendar(fake_platform)


@pytest.fixture
def harness(
    request: pytest.FixtureRequest,
    tapaworker_project: Path,
    tapaworker_config: dict[str, Any],
    tapaworker_secrets: dict[str, str],
    fake_http: FakeHTTP,
    fake_knowledge: FakeKnowledge,
    fake_resources: FakeResources,
    fake_platform: FakePlatform,
) -> Iterator[ResourceHarness]:
    live = request.node.get_closest_marker("tapaworker_live") is not None
    h = ResourceHarness(
        tapaworker_project,
        fake_http=fake_http,
        knowledge=fake_knowledge,
        resources=fake_resources,
        platform=fake_platform,
        live_http=live,
        config=tapaworker_config,
        secrets=tapaworker_secrets,
    )
    with network_guard(list(h.manifest["network"]["allow"]), live=live):
        yield h


@pytest.fixture
def invoke(harness: ResourceHarness) -> Any:
    return harness.invoke


@pytest.fixture
def mock_context(harness: ResourceHarness) -> Any:
    return harness.context


class ConformanceRunner:
    def __init__(self, project: Path) -> None:
        self.project = project

    def run(self) -> list[FixtureResult]:
        return run_suite(self.project, bundled_generic_fixtures())

    def assert_passes(self) -> list[FixtureResult]:
        results = self.run()
        failed = [r for r in results if not r.passed]
        if failed:
            lines = [f"{r.name}: {'; '.join(r.failures)}" for r in failed]
            raise AssertionError("conformance fixtures failed:\n  " + "\n  ".join(lines))
        return results


@pytest.fixture
def tapaworker_conformance(tapaworker_project: Path) -> ConformanceRunner:
    return ConformanceRunner(tapaworker_project)
