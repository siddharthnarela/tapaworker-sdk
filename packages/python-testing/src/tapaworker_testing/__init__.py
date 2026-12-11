"""Testing tools for TapAworker resources written in Python."""

from tapaworker.fake_platform import FakePlatform

from .conformance import FixtureResult, check_manifest_fixtures, run_suite, substitute
from .fakes import (
    FakeCalendar,
    FakeCRM,
    FakeEmail,
    FakeGateway,
    FakeHTTP,
    FakeKnowledge,
    FakeResources,
    GatewayRequest,
    NetworkBlocked,
    UnexpectedRequest,
    network_guard,
)
from .harness import InvokeResult, ResourceHarness
from .platform_conformance import run_platform_suite, run_template_suite
from .report import build_report, format_report
from .templates import PLACEHOLDERS, render_template

__version__ = "0.4.0"

__all__ = [
    "PLACEHOLDERS",
    "FakeCRM",
    "FakeCalendar",
    "FakeEmail",
    "FakeGateway",
    "FakeHTTP",
    "FakeKnowledge",
    "FakePlatform",
    "FakeResources",
    "FixtureResult",
    "GatewayRequest",
    "InvokeResult",
    "NetworkBlocked",
    "ResourceHarness",
    "UnexpectedRequest",
    "__version__",
    "build_report",
    "check_manifest_fixtures",
    "format_report",
    "network_guard",
    "render_template",
    "run_platform_suite",
    "run_suite",
    "run_template_suite",
    "substitute",
]
