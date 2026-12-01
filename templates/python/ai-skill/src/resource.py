"""{{resource_name}}: a skill = instructions (SKILL.md) + deterministic actions the Worker calls while following them."""

from __future__ import annotations

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field
from tapaworker import ActionContext, Resource

resource = Resource()

QUESTIONS = {
    "budget": "Have you set aside a budget for solving this?",
    "authority": "Who else will be involved in deciding on this?",
    "need": "What happens if this problem is not solved this quarter?",
    "timeline": "By when would you like to have this in place?",
}


class ScoreLeadInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    budget_confirmed: bool | None = None
    authority: Literal["decision_maker", "influencer", "unknown"] = "unknown"
    need: Literal["strong", "some", "none"] | None = None
    timeline_days: int | None = Field(default=None, ge=0, le=3650)


class ScoreLeadOutput(BaseModel):
    score: int = Field(ge=0, le=100)
    grade: Literal["A", "B", "C", "D"]
    missing: list[Literal["budget", "authority", "need", "timeline"]]
    next_question: str | None


def score(lead: ScoreLeadInput) -> ScoreLeadOutput:
    points = 0
    missing: list[Literal["budget", "authority", "need", "timeline"]] = []
    if lead.budget_confirmed is None:
        missing.append("budget")
    elif lead.budget_confirmed:
        points += 25
    if lead.authority == "unknown":
        missing.append("authority")
    else:
        points += 25 if lead.authority == "decision_maker" else 10
    if lead.need is None:
        missing.append("need")
    else:
        points += {"strong": 25, "some": 20, "none": 0}[lead.need]
    if lead.timeline_days is None:
        missing.append("timeline")
    else:
        points += 25 if lead.timeline_days <= 30 else 15 if lead.timeline_days <= 90 else 5
    grade: Literal["A", "B", "C", "D"] = "A" if points >= 80 else "B" if points >= 60 else "C" if points >= 35 else "D"
    return ScoreLeadOutput(
        score=points, grade=grade, missing=missing, next_question=QUESTIONS[missing[0]] if missing else None
    )


@resource.action("score_lead")
def score_lead(input: ScoreLeadInput) -> ScoreLeadOutput:
    return score(input)


class FindAnswerInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question: str = Field(min_length=3, max_length=500)
    limit: int = Field(default=3, ge=1, le=10)


class Answer(BaseModel):
    text: str
    source: str | None
    score: float


class FindAnswerOutput(BaseModel):
    answers: list[Answer]
    found: bool


@resource.action("find_answer")
async def find_answer(input: FindAnswerInput, ctx: ActionContext) -> FindAnswerOutput:
    results = await ctx.knowledge.search(input.question, limit=input.limit)
    answers = [Answer(text=r.text, source=r.source, score=r.score) for r in results]
    ctx.logger.info("knowledge searched", matches=len(answers))
    return FindAnswerOutput(answers=answers, found=bool(answers))
