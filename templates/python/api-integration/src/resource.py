"""{{resource_name}}: a GitHub REST integration authenticated with an API key (personal access token)."""

from __future__ import annotations

from typing import Any, Literal

import httpx
from pydantic import BaseModel, ConfigDict, Field
from tapaworker import ActionContext, InvalidInputError, RateLimitedError, Resource, raise_for_status

resource = Resource()

API = "https://api.github.com"
REPO_PATTERN = r"^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$"


class ListIssuesInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    repository: str | None = Field(
        default=None, pattern=REPO_PATTERN, description="owner/name; default: configuration."
    )
    state: Literal["open", "closed", "all"] = "open"
    limit: int = Field(default=10, ge=1, le=100)


class Issue(BaseModel):
    number: int
    title: str
    state: str
    url: str
    author: str | None
    labels: list[str]
    created_at: str


class ListIssuesOutput(BaseModel):
    repository: str
    issues: list[Issue]


class CreateIssueInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    repository: str | None = Field(default=None, pattern=REPO_PATTERN)
    title: str = Field(min_length=1, max_length=256)
    body: str = Field(default="", max_length=20_000)
    labels: list[str] = Field(default_factory=list, max_length=10)


class CreateIssueOutput(BaseModel):
    number: int
    url: str


def _repository(ctx: ActionContext, given: str | None) -> str:
    repo = given or ctx.config.get("default_repository")
    if not repo:
        raise InvalidInputError("no repository given and no default_repository configured")
    return str(repo)


def _headers(ctx: ActionContext) -> dict[str, str]:
    return {
        "authorization": f"Bearer {ctx.secrets.require('github_token')}",
        "accept": "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
    }


def _check(resp: httpx.Response) -> None:
    # GitHub signals rate limiting with 403/429 and x-ratelimit-remaining: 0.
    if resp.status_code in (403, 429) and resp.headers.get("x-ratelimit-remaining") == "0":
        raise RateLimitedError("GitHub rate limit reached", details={"reset": resp.headers.get("x-ratelimit-reset")})
    raise_for_status(resp)


def _issue(raw: dict[str, Any]) -> Issue:
    return Issue(
        number=raw["number"],
        title=raw["title"],
        state=raw["state"],
        url=raw["html_url"],
        author=(raw.get("user") or {}).get("login"),
        labels=[label["name"] for label in raw.get("labels") or [] if isinstance(label, dict)],
        created_at=raw["created_at"],
    )


@resource.action("list_issues")
async def list_issues(input: ListIssuesInput, ctx: ActionContext) -> ListIssuesOutput:
    repo = _repository(ctx, input.repository)
    resp = await ctx.fetch(
        f"{API}/repos/{repo}/issues",
        params={"state": input.state, "per_page": input.limit, "sort": "created", "direction": "desc"},
        headers=_headers(ctx),
        raise_for_status=False,
    )
    _check(resp)
    issues = [_issue(i) for i in resp.json() if "pull_request" not in i]
    return ListIssuesOutput(repository=repo, issues=issues[: input.limit])


@resource.action("create_issue")
async def create_issue(input: CreateIssueInput, ctx: ActionContext) -> CreateIssueOutput:
    repo = _repository(ctx, input.repository)
    resp = await ctx.fetch(
        f"{API}/repos/{repo}/issues",
        method="POST",
        json={"title": input.title, "body": input.body, "labels": input.labels},
        headers=_headers(ctx),
        raise_for_status=False,
    )
    _check(resp)
    data = resp.json()
    ctx.logger.info("issue created", repository=repo, number=data["number"])
    return CreateIssueOutput(number=data["number"], url=data["html_url"])
