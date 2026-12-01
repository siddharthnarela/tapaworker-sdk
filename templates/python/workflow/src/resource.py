"""{{resource_name}}: a workflow. The `run` action has no handler: the SDK executes `steps` from the manifest.

Local steps (`action:...`) call the handlers below; other resources (`crm-lookup@^1.0.0#find_contact`) are invoked by
the platform. In tests, `fake_resources` stands in for them.
"""

from __future__ import annotations

import re

from pydantic import BaseModel, ConfigDict, Field
from tapaworker import InvalidInputError, Resource

resource = Resource()


class NormaliseInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=6, max_length=32)
    country_code: str = Field(default="91", pattern=r"^[1-9][0-9]{0,3}$")


class NormaliseOutput(BaseModel):
    name: str
    first_name: str
    phone: str = Field(pattern=r"^\+[1-9][0-9]{6,14}$")


@resource.action("normalise_lead")
def normalise_lead(input: NormaliseInput) -> NormaliseOutput:
    name = " ".join(part.capitalize() for part in input.name.split())
    raw = input.phone.strip()
    digits = re.sub(r"\D", "", raw)
    if raw.startswith("+"):
        e164 = "+" + digits
    elif raw.startswith("00"):
        e164 = "+" + digits[2:]
    else:
        e164 = "+" + input.country_code + digits.lstrip("0")
    if not re.fullmatch(r"\+[1-9][0-9]{6,14}", e164):
        raise InvalidInputError(f"cannot read a phone number from {input.phone!r}")
    return NormaliseOutput(name=name, first_name=name.split()[0], phone=e164)


class GreetingInput(BaseModel):
    model_config = ConfigDict(extra="forbid")

    first_name: str
    phone: str
    known_customer: bool | None = None
    crm_first_name: str | None = None


class GreetingOutput(BaseModel):
    greeting: str
    phone: str
    known_customer: bool


@resource.action("compose_greeting")
def compose_greeting(input: GreetingInput) -> GreetingOutput:
    if input.known_customer:
        return GreetingOutput(
            greeting=f"Welcome back, {input.crm_first_name or input.first_name}!",
            phone=input.phone,
            known_customer=True,
        )
    return GreetingOutput(
        greeting=f"Hi {input.first_name}, thanks for getting in touch!", phone=input.phone, known_customer=False
    )
