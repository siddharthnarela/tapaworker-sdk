"""{{resource_name}}: a data connector written without Pydantic. Inputs arrive as dicts already validated
against the JSON Schemas in schemas/; outputs are validated against them before they leave the resource.

Point BASE_URL (and network.allow) at your own data source to adapt it.
"""

from __future__ import annotations

from typing import Any

from tapaworker import ActionContext, Resource

resource = Resource()

BASE_URL = "https://jsonplaceholder.typicode.com"


def to_record(raw: dict[str, Any]) -> dict[str, Any]:
    """Map the source's shape to the connector's stable record shape."""
    return {
        "id": raw["id"],
        "name": raw["name"],
        "email": raw["email"],
        "phone": raw.get("phone"),
        "company": (raw.get("company") or {}).get("name"),
        "website": raw.get("website"),
    }


@resource.action("list")
async def list_records(input: dict[str, Any], ctx: ActionContext) -> dict[str, Any]:
    page, limit = input.get("page", 1), input.get("limit", 20)
    resp = await ctx.fetch(f"{BASE_URL}/users", params={"_page": page, "_limit": limit})
    rows = resp.json()
    total = int(resp.headers["x-total-count"]) if resp.headers.get("x-total-count", "").isdigit() else None
    more = page * limit < total if total is not None else len(rows) == limit
    return {
        "records": [to_record(r) for r in rows],
        "page": page,
        "next_page": page + 1 if more else None,
        "total": total,
    }


@resource.action("get")
async def get_record(input: dict[str, Any], ctx: ActionContext) -> dict[str, Any]:
    resp = await ctx.fetch(f"{BASE_URL}/users/{input['id']}")  # 404 -> NOT_FOUND
    return {"record": to_record(resp.json())}


@resource.action("search")
async def search_records(input: dict[str, Any], ctx: ActionContext) -> dict[str, Any]:
    query = input["query"].casefold()
    resp = await ctx.fetch(f"{BASE_URL}/users")
    matches = [
        to_record(r)
        for r in resp.json()
        if query in r.get("name", "").casefold()
        or query in r.get("email", "").casefold()
        or query in ((r.get("company") or {}).get("name") or "").casefold()
    ]
    ctx.logger.info("searched", matches=len(matches))
    return {"records": matches[: input.get("limit", 10)]}
