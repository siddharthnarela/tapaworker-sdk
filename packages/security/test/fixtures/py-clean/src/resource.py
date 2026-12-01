import json
import re
import tempfile
from pathlib import Path
from urllib.parse import urlparse

TITLE = re.compile(r"<title>(.*?)</title>", re.S)


async def summarize(data, ctx):
    ua = ctx.config.get("user_agent", "tapaworker-example")
    res = await ctx.fetch("https://example.com/", headers={"user-agent": ua})
    html = res.text
    m = TITLE.search(html)
    tmp_cache = Path(tempfile.gettempdir()) / "last.json"
    tmp_cache.write_text(json.dumps({"host": urlparse(data["url"]).hostname}))
    return {"title": m.group(1).strip() if m else "", "summary": html[:200]}
