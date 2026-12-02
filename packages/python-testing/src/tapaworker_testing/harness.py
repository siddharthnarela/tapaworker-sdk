"""ResourceHarness: invoke a project's actions in-process, through the same engine the runner uses."""

from __future__ import annotations

import asyncio
import time
import uuid
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from tapaworker import Resource, Services, load_project
from tapaworker import permissions as perms
from tapaworker.context import ActionContext, Config, Logger, Redactor, Secrets, Usage
from tapaworker.fake_platform import FakePlatform

from .fakes import FakeHTTP, FakeKnowledge, FakeResources


@dataclass
class InvokeResult:
    """A tapaworker.invoke/1 response with assertion helpers."""

    raw: dict[str, Any]
    request: dict[str, Any]

    @property
    def ok(self) -> bool:
        return bool(self.raw["status"] == "ok")

    @property
    def output(self) -> Any:
        return self.raw.get("output")

    @property
    def error(self) -> dict[str, Any] | None:
        return self.raw.get("error")

    @property
    def error_code(self) -> str | None:
        return (self.raw.get("error") or {}).get("code")

    @property
    def logs(self) -> list[dict[str, Any]]:
        return list(self.raw.get("logs") or [])

    @property
    def usage(self) -> dict[str, Any]:
        return dict(self.raw.get("usage") or {})

    def log_messages(self, level: str | None = None) -> list[str]:
        return [e["message"] for e in self.logs if level is None or e["level"] == level]

    def assert_ok(self) -> Any:
        """Assert status ok and return the output."""
        if not self.ok:
            raise AssertionError(f"expected ok, got {self.error}")
        return self.output

    def assert_error(self, code: str) -> dict[str, Any]:
        """Assert status error with `code` and return the error object."""
        if self.ok:
            raise AssertionError(f"expected error {code}, got ok with output {self.output!r}")
        if self.error_code != code:
            raise AssertionError(f"expected error {code}, got {self.error}")
        return self.error  # type: ignore[return-value]


class ResourceHarness:
    """Loads a project once and invokes its actions with fakes wired in."""

    def __init__(
        self,
        project_dir: str | Path,
        *,
        fake_http: FakeHTTP | None = None,
        knowledge: FakeKnowledge | None = None,
        resources: FakeResources | None = None,
        platform: FakePlatform | None = None,
        live_http: bool = False,
        config: dict[str, Any] | None = None,
        secrets: dict[str, str] | None = None,
    ) -> None:
        self.project_dir = Path(project_dir).resolve()
        self.resource: Resource = load_project(self.project_dir)
        self.manifest: dict[str, Any] = self.resource.manifest()
        #: The project's imported entry module (src/resource.py), for unit tests of its helpers.
        self.module = self.resource.entry_module
        self.fake_http = fake_http if fake_http is not None else FakeHTTP()
        self.knowledge = knowledge if knowledge is not None else FakeKnowledge()
        self.resources = resources if resources is not None else FakeResources()
        #: Behind ctx.crm, ctx.email and ctx.calendar (see FakeCRM / FakeEmail / FakeCalendar).
        self.platform = platform if platform is not None else FakePlatform()
        self.live_http = live_http
        self.default_config = dict(config or {})
        self.default_secrets = dict(secrets or {})

    def action(self, action_id: str) -> dict[str, Any]:
        for a in self.manifest["actions"]:
            if a["id"] == action_id:
                return dict(a)
        raise KeyError(f"no action {action_id!r} in {self.manifest['id']}")

    def build_request(
        self,
        action: str,
        input: Any = None,
        *,
        config: dict[str, Any] | None = None,
        secrets: dict[str, str] | None = None,
        permissions: list[str] | None = None,
        context: dict[str, Any] | None = None,
        timeout_ms: int = 30_000,
    ) -> dict[str, Any]:
        if permissions is None:
            declared: list[str] = next(
                (list(a["permissions"]) for a in self.manifest["actions"] if a["id"] == action), []
            )
            permissions = declared
        ctx: dict[str, Any] = {
            "workspace_id": "ws_test",
            "department_id": None,
            "worker_id": "wkr_test",
            "unit_id": None,
            "task_id": None,
            "call_id": None,
            "objective_id": None,
            "permissions": permissions,
            "locale": "en-IN",
            "timezone": "Asia/Kolkata",
            "deadline_ms": int(time.time() * 1000) + timeout_ms,
            "trace_id": f"tr_{uuid.uuid4().hex[:12]}",
            "env": "local",
        }
        ctx.update(context or {})
        return {
            "protocol": "tapaworker.invoke/1",
            "invocation_id": f"inv_{uuid.uuid4().hex[:12]}",
            "resource": {"id": self.manifest["id"], "version": self.manifest["version"]},
            "action": action,
            "input": {} if input is None else input,
            "context": ctx,
            "config": {**self.default_config, **(config or {})},
            "secrets": {**self.default_secrets, **(secrets or {})},
        }

    def _platform_services(self) -> dict[str, Any]:
        s = self.platform.services()
        return {"crm": s["crm"], "email": s["email"], "calendar": s["calendar"]}

    def services(self) -> Services:
        return Services(
            http_transport=None if self.live_http else self.fake_http.transport,
            knowledge=self.knowledge,
            resources=self.resources,
            **self._platform_services(),
        )

    async def ainvoke(self, action: str, input: Any = None, **kwargs: Any) -> InvokeResult:
        """Async variant of invoke, for async tests."""
        request = self.build_request(action, input, **kwargs)
        before = len(self.fake_http.unmatched)
        raw = await self.resource.handle(request, services=self.services())
        if len(self.fake_http.unmatched) > before:
            req = self.fake_http.unmatched[-1]
            raise AssertionError(f"the action made a request no fake_http route matches: {req.method} {req.url}")
        return InvokeResult(raw, request)

    def invoke(self, action: str, input: Any = None, **kwargs: Any) -> InvokeResult:
        """Invoke `action` with `input`. Keyword args: config, secrets, permissions (default: the action's), context."""
        try:
            asyncio.get_running_loop()
        except RuntimeError:
            return asyncio.run(self.ainvoke(action, input, **kwargs))
        raise RuntimeError("invoke() was called inside a running event loop; use `await harness.ainvoke(...)`")

    def context(
        self,
        action: str,
        *,
        config: dict[str, Any] | None = None,
        secrets: dict[str, str] | None = None,
        permissions: list[str] | None = None,
        env: str = "local",
        timeout_s: float = 30.0,
    ) -> ActionContext:
        """A real ActionContext for unit-testing helpers outside an invocation (mock context)."""
        request = self.build_request(
            action, {}, config=config, secrets=secrets, permissions=permissions, context={"env": env}
        )
        redactor = Redactor()
        act = self.action(action)
        return ActionContext(
            request=request,
            action=act,
            manifest=self.manifest,
            granted=perms.expand(request["context"]["permissions"]),
            config=Config(request["config"]),
            secrets=Secrets(request["secrets"], redactor),
            logger=Logger(redactor),
            redactor=redactor,
            deadline_monotonic=time.monotonic() + timeout_s,
            usage=Usage(),
            metrics={},
            transport=None if self.live_http else self.fake_http.transport,
            knowledge=self.knowledge,
            resources=self.resources,
            **self._platform_services(),
        )
