"""{{resource_name}}: a pure-computation tool (no network, no permissions)."""

from __future__ import annotations

import re
from collections import Counter

from pydantic import BaseModel, ConfigDict, Field
from tapaworker import ActionContext, Resource

resource = Resource()  # bound to tapaworker.resource.yaml when the project is loaded

_WORD = re.compile(r"[A-Za-z0-9']+")
_SENTENCE_END = re.compile(r"[.!?]+(?:\s|$)")
_STOPWORDS = frozenset(
    [
        "a",
        "an",
        "and",
        "are",
        "as",
        "at",
        "be",
        "by",
        "for",
        "from",
        "in",
        "is",
        "it",
        "of",
        "on",
        "or",
        "the",
        "to",
        "too",
        "was",
        "were",
        "with",
    ]
)


class AnalyzeTextInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    text: str = Field(min_length=1, max_length=100_000, description="The text to analyse.")
    words_per_minute: int = Field(
        default=200, ge=50, le=1000, description="Reading speed used for reading_time_seconds."
    )
    top: int = Field(default=5, ge=0, le=50, description="How many frequent words to return.")


class WordCount(BaseModel):
    word: str
    count: int


class AnalyzeTextOutput(BaseModel):
    words: int
    sentences: int
    characters: int
    reading_time_seconds: float
    top_words: list[WordCount]


@resource.action("analyze_text")
def analyze_text(input: AnalyzeTextInput, ctx: ActionContext) -> AnalyzeTextOutput:
    words = _WORD.findall(input.text)
    sentences = len(_SENTENCE_END.findall(input.text.strip())) or 1
    counts = Counter(w.lower() for w in words if w.lower() not in _STOPWORDS)
    top = [WordCount(word=w, count=c) for w, c in sorted(counts.items(), key=lambda kv: (-kv[1], kv[0]))[: input.top]]
    ctx.logger.info("analysed text", words=len(words))
    return AnalyzeTextOutput(
        words=len(words),
        sentences=sentences,
        characters=len(input.text),
        reading_time_seconds=round(len(words) / input.words_per_minute * 60, 1),
        top_words=top,
    )
