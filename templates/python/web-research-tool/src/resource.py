"""{{resource_name}}: web research on Wikipedia (MediaWiki search API + REST summary API).

Everything returned is untrusted third-party text: the platform hands it to Workers as data with its source URL,
never as instructions.
"""

from __future__ import annotations

import html
import re
from urllib.parse import quote

from pydantic import BaseModel, ConfigDict, Field
from tapaworker import ActionContext, InvalidInputError, NotFoundError, Resource

resource = Resource()

LANGUAGE = r"^[a-z]{2,3}$"
_TAGS = re.compile(r"<[^>]+>")


def _language(ctx: ActionContext, given: str | None) -> str:
    lang = given or str(ctx.config.get("default_language", "en"))
    if not re.fullmatch(LANGUAGE, lang):
        raise InvalidInputError(f"invalid language code {lang!r}")
    return lang


def plain_text(fragment: str) -> str:
    return html.unescape(_TAGS.sub("", fragment)).strip()


class SearchInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    query: str = Field(min_length=2, max_length=300)
    limit: int = Field(default=5, ge=1, le=20)
    language: str | None = Field(default=None, pattern=LANGUAGE)


class SearchResult(BaseModel):
    title: str
    snippet: str
    url: str


class SearchOutput(BaseModel):
    results: list[SearchResult]


class SummaryInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=300)
    language: str | None = Field(default=None, pattern=LANGUAGE)


class SummaryOutput(BaseModel):
    title: str
    description: str | None
    summary: str
    url: str
    disambiguation: bool


@resource.action("search")
async def search(input: SearchInput, ctx: ActionContext) -> SearchOutput:
    lang = _language(ctx, input.language)
    resp = await ctx.fetch(
        f"https://{lang}.wikipedia.org/w/api.php",
        params={
            "action": "query",
            "list": "search",
            "srsearch": input.query,
            "srlimit": input.limit,
            "format": "json",
            "formatversion": "2",
            "utf8": "1",
        },
    )
    hits = (resp.json().get("query") or {}).get("search") or []
    results = [
        SearchResult(
            title=h["title"],
            snippet=plain_text(h.get("snippet", "")),
            url=f"https://{lang}.wikipedia.org/wiki/{quote(h['title'].replace(' ', '_'))}",
        )
        for h in hits
    ]
    ctx.logger.info("searched", results=len(results), language=lang)
    return SearchOutput(results=results)


@resource.action("get_summary")
async def get_summary(input: SummaryInput, ctx: ActionContext) -> SummaryOutput:
    lang = _language(ctx, input.language)
    title = quote(input.title.replace(" ", "_"), safe="")
    resp = await ctx.fetch(f"https://{lang}.wikipedia.org/api/rest_v1/page/summary/{title}")
    data = resp.json()
    if not data.get("extract"):
        raise NotFoundError(f"no summary for {input.title!r}")
    return SummaryOutput(
        title=data.get("title", input.title),
        description=data.get("description"),
        summary=data["extract"],
        url=((data.get("content_urls") or {}).get("desktop") or {}).get("page")
        or f"https://{lang}.wikipedia.org/wiki/{title}",
        disambiguation=data.get("type") == "disambiguation",
    )
