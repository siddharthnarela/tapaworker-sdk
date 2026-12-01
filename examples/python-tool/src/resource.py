"""Web page summary: fetch an allowed page through ctx.fetch and summarise it without any third-party parser."""

from __future__ import annotations

import re
from html.parser import HTMLParser

from pydantic import BaseModel, ConfigDict, Field
from tapaworker import ActionContext, InvalidInputError, Resource, UpstreamError

resource = Resource()  # bound to tapaworker.resource.yaml when the project is loaded

MAX_BYTES = 2_000_000
_SENTENCE = re.compile(r"(?<=[.!?])\s+(?=[A-Z0-9\"'(])")
_SKIP_TAGS = {"script", "style", "noscript", "nav", "header", "footer", "aside", "form", "svg", "sup", "table"}


class SummarizeInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    url: str = Field(pattern=r"^https://", max_length=2000)
    max_sentences: int | None = Field(default=None, ge=1, le=10)


class SummarizeOutput(BaseModel):
    url: str
    title: str
    description: str | None
    summary: str
    word_count: int


class _PageParser(HTMLParser):
    """Collects <title>, <meta name=description> and the text of <p> elements outside page chrome."""

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.title = ""
        self.description: str | None = None
        self.paragraphs: list[str] = []
        self._in_title = False
        self._skip_depth = 0
        self._para: list[str] | None = None

    def handle_starttag(self, tag: str, attrs: list[tuple[str, str | None]]) -> None:
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag in _SKIP_TAGS:
            self._skip_depth += 1
        elif tag == "title":
            self._in_title = True
        elif tag == "meta" and (
            a.get("name", "").lower() == "description" or a.get("property", "").lower() == "og:description"
        ):
            self.description = self.description or a.get("content", "").strip() or None
        elif tag == "p" and self._skip_depth == 0:
            self._para = []

    def handle_endtag(self, tag: str) -> None:
        if tag in _SKIP_TAGS and self._skip_depth:
            self._skip_depth -= 1
        elif tag == "title":
            self._in_title = False
        elif tag == "p" and self._para is not None:
            text = " ".join("".join(self._para).split())
            if len(text) > 40:  # skip captions, bylines and empty paragraphs
                self.paragraphs.append(text)
            self._para = None

    def handle_data(self, data: str) -> None:
        if self._in_title:
            self.title += data
        elif self._para is not None and self._skip_depth == 0:
            self._para.append(data)


def summarize_html(html: str, max_sentences: int) -> tuple[str, str | None, str, int]:
    """Return (title, description, summary, word_count) for an HTML document."""
    parser = _PageParser()
    parser.feed(html)
    parser.close()
    text = " ".join(parser.paragraphs)
    sentences = [s.strip() for s in _SENTENCE.split(text) if s.strip()]
    summary = " ".join(sentences[:max_sentences]) or (parser.description or "")
    return " ".join(parser.title.split()), parser.description, summary, len(text.split())


@resource.action("summarize_page")
async def summarize_page(input: SummarizeInput, ctx: ActionContext) -> SummarizeOutput:
    max_sentences = input.max_sentences or int(ctx.config.get("max_sentences", 3))
    # ctx.fetch refuses hosts outside network.allow (PERMISSION_DENIED) and maps HTTP errors to standard codes.
    resp = await ctx.fetch(input.url, headers={"accept": "text/html"})
    content_type = resp.headers.get("content-type", "")
    if "html" not in content_type:
        raise InvalidInputError(f"{input.url} is not an HTML page ({content_type or 'no content type'})")
    if len(resp.content) > MAX_BYTES:
        raise UpstreamError("page is larger than 2 MB", retryable=False)
    title, description, summary, words = summarize_html(resp.text, max_sentences)
    ctx.logger.info("summarised page", host=resp.url.host, words=words)
    return SummarizeOutput(url=str(resp.url), title=title, description=description, summary=summary, word_count=words)
