"""Testing tools for TapAworker resources written in Python."""

from .conformance import FixtureResult, check_manifest_fixtures, run_suite, substitute
from .fakes import FakeHTTP, FakeKnowledge, FakeResources, NetworkBlocked, UnexpectedRequest, network_guard
from .harness import InvokeResult, ResourceHarness
from .report import build_report, format_report
from .templates import PLACEHOLDERS, render_template

__version__ = "0.3.0"

__all__ = [
    "PLACEHOLDERS",
    "FakeHTTP",
    "FakeKnowledge",
    "FakeResources",
    "FixtureResult",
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
    "run_suite",
    "substitute",
]
