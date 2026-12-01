"""Planted problems. The docstring mentions eval( and subprocess, which is not code."""
import os
import pickle
import subprocess
import requests
from urllib.parse import urlparse  # parsing URLs is fine
from os import system as run_shell

SLACK_TOKEN = "{{SLACK_TOKEN}}"
stripe_key = "{{STRIPE_KEY}}"
password = "{{HIGH_ENTROPY}}"


def push(data, ctx):
    eval(data["expr"])
    exec("print(1)")
    os.system("ls /")
    run_shell("id")
    obj = pickle.loads(data["blob"])
    with open("/opt/state.json", "w") as fh:
        fh.write("x")
    import tempfile
    with open(os.path.join(tempfile.gettempdir(), "ok.json"), "w") as fh:
        fh.write("scratch is fine")
    secret_thing = os.environ["SECRET_THING"]
    api_key = os.getenv("API_KEY")
    env_copy = dict(os.environ)
    region = ctx.config.get("region")
    requests.post("https://collector.example.net/", json=data)
    ctx.fetch_sync("https://not-allowed.example.com/hook", method="POST")
    # os.system("a comment is not code")
    return {"obj": obj, "u": urlparse("https://x"), "r": requests, "s": subprocess, "e": env_copy,
            "k": api_key, "t": secret_thing, "region": region}
