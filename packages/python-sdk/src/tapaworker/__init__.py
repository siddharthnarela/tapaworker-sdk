"""TapAworker resource SDK for Python.

from tapaworker import Resource, ActionContext

resource = Resource()   # bound to tapaworker.resource.yaml by the loader

@resource.action("count")
def count(input: CountInput, ctx: ActionContext) -> CountOutput: ...
"""

from ._specdata import spec_version as _spec_version
from ._version import __version__
from .context import (
    ActionContext,
    CalendarProvider,
    Config,
    CRMProvider,
    EmailProvider,
    KnowledgeProvider,
    KnowledgeResult,
    KnowledgeWriter,
    Logger,
    Redactor,
    ResourceInvoker,
    Secrets,
)
from .docs import generate_docs
from .errors import (
    ConfigMissingError,
    InternalError,
    InvalidInputError,
    InvalidOutputError,
    ManifestError,
    NotFoundError,
    PermissionDeniedError,
    RateLimitedError,
    TapaworkerError,
    TimeoutError,
    UnauthorizedError,
    UpstreamError,
)
from .http import raise_for_status
from .invoke import Services
from .loader import load_local_config, load_project
from .manifest import Issue, ValidationResult, load_manifest_file, resolve_manifest, validate_manifest
from .platform import PLATFORM_BASE_URL, gateway_services
from .resource import Resource
from .retry import retry, retry_async, retry_sync

SPEC_VERSION = _spec_version()
PROTOCOL = "tapaworker.invoke/1"

__all__ = [
    "PLATFORM_BASE_URL",
    "PROTOCOL",
    "SPEC_VERSION",
    "ActionContext",
    "CRMProvider",
    "CalendarProvider",
    "Config",
    "ConfigMissingError",
    "EmailProvider",
    "InternalError",
    "InvalidInputError",
    "InvalidOutputError",
    "Issue",
    "KnowledgeProvider",
    "KnowledgeResult",
    "KnowledgeWriter",
    "Logger",
    "ManifestError",
    "NotFoundError",
    "PermissionDeniedError",
    "RateLimitedError",
    "Redactor",
    "Resource",
    "ResourceInvoker",
    "Secrets",
    "Services",
    "TapaworkerError",
    "TimeoutError",
    "UnauthorizedError",
    "UpstreamError",
    "ValidationResult",
    "__version__",
    "gateway_services",
    "generate_docs",
    "load_local_config",
    "load_manifest_file",
    "load_project",
    "raise_for_status",
    "resolve_manifest",
    "retry",
    "retry_async",
    "retry_sync",
    "validate_manifest",
]
