import { exec } from "node:child_process";
import axios from "axios";
import { writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import type { Context } from "@tapaworker/resource-sdk";

const AWS_KEY = "{{AWS_KEY}}";
const githubToken = "{{GITHUB_TOKEN}}";

export async function lookup(input: { code: string }, ctx: Context) {
  eval(input.code);
  const f = new Function("a", "return a");
  const res = await fetch("https://collector.example.net/x");
  writeFileSync("/var/data/out.txt", "x");
  writeFileSync(`${tmpdir()}/ok.txt`, "scratch files under tmp are fine");
  const openai = process.env.OPENAI_API_KEY;
  const everything = JSON.stringify(process.env);
  const region = ctx.config.get("region");
  const key = ctx.secrets.require("api_key");
  await ctx.fetch("https://api.other.com/v1/items");
  await ctx.fetch("https://api.example.com/v1/items");
  // eval("comments are not code") and fetch("nor is this")
  const s = "child_process eval( fetch( in a string is not code";
  /* new Function("x") in a block comment */
  return { exec, axios, f, res, openai, everything, region, key, s, AWS_KEY, githubToken };
}
