"""{{resource_name}}: a knowledge processor. It implements the standard `process` contract (SPEC.md §2.7):
document in; chunks and metadata out. The platform stores the chunks in the workspace knowledge base.
"""

from __future__ import annotations

import base64
import binascii
import hashlib
import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field
from tapaworker import ActionContext, InvalidInputError, Resource

resource = Resource()

_BLOCK = re.compile(r"\S.*?(?=\n[ \t]*\n|\Z)", re.S)
_HEADING = re.compile(r"^(#{1,6})[ \t]+(.+?)[ \t#]*$")


class Document(BaseModel):
    content: str = Field(max_length=5_000_000)
    encoding: Literal["utf-8", "base64"] = "utf-8"
    mime_type: str = Field(pattern=r"^[a-z]+/[a-z0-9.+-]+$")
    source_uri: str | None = None
    title: str | None = None
    metadata: dict[str, Any] = Field(default_factory=dict)


class Options(BaseModel):
    model_config = ConfigDict(extra="forbid")

    max_chars: int = Field(default=1200, ge=200, le=8000, description="Maximum characters per chunk.")
    overlap: int = Field(
        default=100, ge=0, le=500, description="Characters repeated between pieces of an oversized block."
    )


class ProcessInput(BaseModel):
    document: Document
    options: Options = Field(default_factory=Options)


class Chunk(BaseModel):
    id: str
    text: str
    index: int
    start: int
    end: int
    metadata: dict[str, Any]


class DocumentMetadata(BaseModel):
    title: str | None
    mime_type: str
    characters: int
    word_count: int
    headings: list[str]


class ProcessOutput(BaseModel):
    chunks: list[Chunk]
    metadata: DocumentMetadata


def _accepted(mime_type: str, accepts: list[str]) -> bool:
    major = mime_type.split("/", 1)[0]
    return any(a == mime_type or a == f"{major}/*" for a in accepts)


def _decode(doc: Document) -> str:
    if doc.encoding == "utf-8":
        return doc.content
    try:
        return base64.b64decode(doc.content, validate=True).decode("utf-8")
    except (binascii.Error, UnicodeDecodeError) as exc:
        raise InvalidInputError(f"document content is not valid base64 UTF-8 text: {type(exc).__name__}") from None


def _windows(start: int, end: int, size: int, overlap: int, text: str) -> list[tuple[int, int]]:
    """Split [start, end) into windows of at most `size`, cutting at whitespace when possible."""
    out = []
    pos = start
    while pos < end:
        stop = min(pos + size, end)
        if stop < end:
            cut = text.rfind(" ", pos + size // 2, stop)
            stop = cut if cut > pos else stop
        out.append((pos, stop))
        if stop >= end:
            break
        pos = max(stop - overlap, pos + 1)
    return out


def chunk(
    text: str, *, markdown: bool, max_chars: int, overlap: int
) -> tuple[list[tuple[int, int, list[str]]], list[str]]:
    """Return (start, end, heading_path) spans and the headings found."""
    spans: list[tuple[int, int, list[str]]] = []
    headings: list[str] = []
    path: list[tuple[int, str]] = []
    cur: tuple[int, int] | None = None

    def flush() -> None:
        nonlocal cur
        if cur is not None:
            spans.append((cur[0], cur[1], [h for _, h in path]))
            cur = None

    for m in _BLOCK.finditer(text):
        start, end = m.start(), m.end()
        heading = _HEADING.match(m.group(0)) if markdown else None
        if heading:
            flush()
            level, title = len(heading.group(1)), heading.group(2).strip()
            path[:] = [(lvl, h) for lvl, h in path if lvl < level] + [(level, title)]
            headings.append(title)
            cur = (start, end)
            continue
        if end - start > max_chars:
            flush()
            spans.extend((a, b, [h for _, h in path]) for a, b in _windows(start, end, max_chars, overlap, text))
            continue
        if cur is not None and end - cur[0] <= max_chars:
            cur = (cur[0], end)
        else:
            flush()
            cur = (start, end)
    flush()
    return spans, headings


@resource.action("process")
def process(input: ProcessInput, ctx: ActionContext) -> ProcessOutput:
    doc = input.document
    if not _accepted(doc.mime_type, ctx.manifest["accepts"]):
        raise InvalidInputError(
            f"mime type {doc.mime_type!r} is not accepted", details={"accepts": ctx.manifest["accepts"]}
        )
    text = _decode(doc)
    markdown = doc.mime_type == "text/markdown"
    spans, headings = chunk(text, markdown=markdown, max_chars=input.options.max_chars, overlap=input.options.overlap)
    digest = hashlib.sha256(text.encode()).hexdigest()[:12]
    chunks = [
        Chunk(
            id=f"{digest}-{i}", text=text[a:b], index=i, start=a, end=b, metadata={**doc.metadata, "heading_path": path}
        )
        for i, (a, b, path) in enumerate(spans)
    ]
    title = doc.title or (headings[0] if markdown and headings else None)
    ctx.logger.info("document processed", chunks=len(chunks), characters=len(text))
    return ProcessOutput(
        chunks=chunks,
        metadata=DocumentMetadata(
            title=title, mime_type=doc.mime_type, characters=len(text), word_count=len(text.split()), headings=headings
        ),
    )
