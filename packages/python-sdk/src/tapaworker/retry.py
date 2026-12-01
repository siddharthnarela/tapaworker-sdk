"""Retry helpers for calls inside an action (e.g. a flaky upstream API).

Only retryable TapaworkerErrors (RATE_LIMITED, UPSTREAM_ERROR, TIMEOUT by default) are retried, and never past the
invocation deadline when a context is given.
"""

from __future__ import annotations

import asyncio
import functools
import inspect
import random
import time
from collections.abc import Awaitable, Callable, Iterator
from typing import TYPE_CHECKING, Any, ParamSpec, TypeVar

from . import errors as E

if TYPE_CHECKING:
    from .context import ActionContext

P = ParamSpec("P")
T = TypeVar("T")


def backoff_delays(
    attempts: int, *, backoff: str = "exponential", base: float = 0.5, cap: float = 8.0
) -> Iterator[float]:
    """Delays (seconds) between `attempts` tries. exponential uses full jitter."""
    for i in range(max(0, attempts - 1)):
        if backoff == "none":
            yield 0.0
        elif backoff == "fixed":
            yield base
        else:
            yield random.uniform(0, min(cap, base * (2**i)))  # noqa: S311 - jitter, not cryptography


def _should_retry(exc: BaseException, retry_on: tuple[type[BaseException], ...] | None) -> bool:
    if retry_on is not None:
        return isinstance(exc, retry_on)
    return isinstance(exc, E.TapaworkerError) and exc.retryable


def _delay_fits(delay: float, ctx: ActionContext | None) -> bool:
    return ctx is None or ctx.remaining_seconds() > delay + 0.05


async def retry_async(
    fn: Callable[[], Awaitable[T]],
    *,
    attempts: int = 3,
    backoff: str = "exponential",
    base_delay: float = 0.5,
    max_delay: float = 8.0,
    retry_on: tuple[type[BaseException], ...] | None = None,
    ctx: ActionContext | None = None,
) -> T:
    """Call `fn` up to `attempts` times."""
    delays = list(backoff_delays(attempts, backoff=backoff, base=base_delay, cap=max_delay))
    for i in range(attempts):
        try:
            return await fn()
        except Exception as exc:
            if i == attempts - 1 or not _should_retry(exc, retry_on) or not _delay_fits(delays[i], ctx):
                raise
            if ctx is not None:
                ctx.logger.debug("retrying", attempt=i + 2, error=type(exc).__name__)
            await asyncio.sleep(delays[i])
    raise AssertionError("unreachable")


def retry_sync(
    fn: Callable[[], T],
    *,
    attempts: int = 3,
    backoff: str = "exponential",
    base_delay: float = 0.5,
    max_delay: float = 8.0,
    retry_on: tuple[type[BaseException], ...] | None = None,
    ctx: ActionContext | None = None,
) -> T:
    delays = list(backoff_delays(attempts, backoff=backoff, base=base_delay, cap=max_delay))
    for i in range(attempts):
        try:
            return fn()
        except Exception as exc:
            if i == attempts - 1 or not _should_retry(exc, retry_on) or not _delay_fits(delays[i], ctx):
                raise
            time.sleep(delays[i])
    raise AssertionError("unreachable")


def retry(
    attempts: int = 3,
    *,
    backoff: str = "exponential",
    base_delay: float = 0.5,
    max_delay: float = 8.0,
    retry_on: tuple[type[BaseException], ...] | None = None,
) -> Callable[[Callable[P, Any]], Callable[P, Any]]:
    """Decorator form, for sync or async functions."""

    def deco(fn: Callable[P, Any]) -> Callable[P, Any]:
        opts: dict[str, Any] = {
            "attempts": attempts,
            "backoff": backoff,
            "base_delay": base_delay,
            "max_delay": max_delay,
            "retry_on": retry_on,
        }
        if inspect.iscoroutinefunction(fn):

            @functools.wraps(fn)
            async def awrapper(*args: P.args, **kwargs: P.kwargs) -> Any:
                return await retry_async(lambda: fn(*args, **kwargs), **opts)

            return awrapper

        @functools.wraps(fn)
        def wrapper(*args: P.args, **kwargs: P.kwargs) -> Any:
            return retry_sync(lambda: fn(*args, **kwargs), **opts)

        return wrapper

    return deco
