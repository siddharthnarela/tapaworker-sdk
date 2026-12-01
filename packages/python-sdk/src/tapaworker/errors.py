"""Normalised errors. Raise these from actions; the SDK maps them to tapaworker.invoke/1 error codes."""

from __future__ import annotations

from typing import Any, ClassVar

ERROR_CODES = (
    "INVALID_INPUT",
    "INVALID_OUTPUT",
    "PERMISSION_DENIED",
    "CONFIG_MISSING",
    "UNAUTHORIZED",
    "NOT_FOUND",
    "RATE_LIMITED",
    "UPSTREAM_ERROR",
    "TIMEOUT",
    "INTERNAL",
)

DEFAULT_RETRYABLE: dict[str, bool] = {
    "INVALID_INPUT": False,
    "INVALID_OUTPUT": False,
    "PERMISSION_DENIED": False,
    "CONFIG_MISSING": False,
    "UNAUTHORIZED": False,
    "NOT_FOUND": False,
    "RATE_LIMITED": True,
    "UPSTREAM_ERROR": True,
    "TIMEOUT": True,
    "INTERNAL": False,
}


class TapaworkerError(Exception):
    """Base class. `code` is one of ERROR_CODES; `retryable` defaults per code (error-codes.yaml)."""

    code: ClassVar[str] = "INTERNAL"

    def __init__(self, message: str, *, retryable: bool | None = None, details: dict[str, Any] | None = None) -> None:
        super().__init__(message)
        self.message = message
        self.retryable = DEFAULT_RETRYABLE[self.code] if retryable is None else retryable
        self.details = details or {}

    def to_dict(self) -> dict[str, Any]:
        out: dict[str, Any] = {"code": self.code, "message": self.message, "retryable": self.retryable}
        if self.details:
            out["details"] = self.details
        return out


class InvalidInputError(TapaworkerError):
    code = "INVALID_INPUT"


class InvalidOutputError(TapaworkerError):
    code = "INVALID_OUTPUT"


class PermissionDeniedError(TapaworkerError):
    code = "PERMISSION_DENIED"


class ConfigMissingError(TapaworkerError):
    code = "CONFIG_MISSING"


class UnauthorizedError(TapaworkerError):
    code = "UNAUTHORIZED"


class NotFoundError(TapaworkerError):
    code = "NOT_FOUND"


class RateLimitedError(TapaworkerError):
    code = "RATE_LIMITED"


class UpstreamError(TapaworkerError):
    code = "UPSTREAM_ERROR"


class TimeoutError(TapaworkerError):
    code = "TIMEOUT"


class InternalError(TapaworkerError):
    code = "INTERNAL"


_BY_CODE: dict[str, type[TapaworkerError]] = {
    cls.code: cls
    for cls in (
        InvalidInputError,
        InvalidOutputError,
        PermissionDeniedError,
        ConfigMissingError,
        UnauthorizedError,
        NotFoundError,
        RateLimitedError,
        UpstreamError,
        TimeoutError,
        InternalError,
    )
}


def error_for_code(code: str) -> type[TapaworkerError]:
    """The TapaworkerError subclass for an error code."""
    try:
        return _BY_CODE[code]
    except KeyError:
        raise ValueError(f"unknown error code {code!r}") from None


class ManifestError(Exception):
    """The manifest is invalid, or the code does not match it. `issues` lists every problem."""

    def __init__(self, message: str, issues: list[Any] | None = None) -> None:
        self.issues = list(issues or [])
        lines = [message] + [f"  - {i}" for i in self.issues]
        super().__init__("\n".join(lines))
