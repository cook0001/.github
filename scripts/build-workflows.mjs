#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const SCRIPT_PATH = path.join(ROOT, ".github/scripts/slash-commands.cjs");
const PUBLIC_WF_PATH = path.join(ROOT, ".github/workflows/slash-commands-public.yml");
const MAINTAINER_WF_PATH = path.join(ROOT, ".github/workflows/slash-commands-maintainer.yml");

const GITHUB_SCRIPT_USES = "actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0";

function loadEmbeddedScript() {
  const raw = fs.readFileSync(SCRIPT_PATH, "utf8");
  const stripped = raw
    .replace(/^"use strict";\r?\n\r?\n/, "")
    .replace(/\/\* EXPORTS_START \*\/[\s\S]*\/\* EXPORTS_END \*\/\s*$/, "")
    .trimEnd();
  const exprOpen = "$" + "{{";
  if (stripped.includes(exprOpen)) {
    throw new Error("Embedded script must not contain literal GitHub Actions expressions.");
  }
  return `${stripped}\n\nawait main({ github, context, core, mode: process.env.SLASH_CMD_MODE });\n`;
}

function indentBlock(text, spaces) {
  const pad = " ".repeat(spaces);
  return text
    .split("\n")
    .map((line) => (line.length > 0 ? pad + line : ""))
    .join("\n");
}

function renderPublicWorkflow(script) {
  return `name: Reusable Slash Commands (Public)

on:
  workflow_call:

permissions: {}

jobs:
  public-command:
    name: Run Public Slash Command
    runs-on: ubuntu-latest
    timeout-minutes: 5
    permissions:
      checks: read # read check runs for /summarize and /status
      contents: read # inspect workflow_dispatch YAML for /help
      issues: write # post replies and reactions
      pull-requests: read # read PR metadata, reviews, and diffs
      statuses: read # read commit statuses for /summarize and /status
    steps:
      - name: Execute public slash command
        uses: ${GITHUB_SCRIPT_USES}
        env:
          SLASH_CMD_MODE: public
        with:
          script: |
${indentBlock(script, 12)}
`;
}

function renderMaintainerWorkflow(script) {
  return `name: Reusable Slash Commands (Maintainer)

on:
  workflow_call:
    secrets:
      token:
        description: Optional PAT overriding GITHUB_TOKEN (e.g. to trigger CI after /merge or /update-branch)
        required: false

permissions: {}

jobs:
  maintainer-command:
    name: Run Maintainer Slash Command
    runs-on: ubuntu-latest
    timeout-minutes: 10
    permissions:
      actions: write # rerun/cancel runs and dispatch workflows
      checks: read # inspect PR check runs before /merge
      contents: write # merge PRs and update PR branches
      issues: write # post replies, reactions, triage, pin/unpin, retitle
      pull-requests: write # merge, automerge, update-branch, ready/draft, review
      statuses: read # inspect commit statuses before /merge
    steps:
      - name: Execute maintainer slash command
        uses: ${GITHUB_SCRIPT_USES}
        env:
          SLASH_CMD_MODE: maintainer
        with:
          github-token: \${{ secrets.token || github.token }}
          script: |
${indentBlock(script, 12)}
`;
}

function main() {
  const checkOnly = process.argv.includes("--check");
  const script = loadEmbeddedScript();
  const byteLen = Buffer.byteLength(script, "utf8");
  if (byteLen > 65536) {
    console.error(`Embedded script exceeds 64 KiB safety budget (${byteLen} bytes).`);
    process.exit(1);
  }

  const targets = [
    [PUBLIC_WF_PATH, renderPublicWorkflow(script)],
    [MAINTAINER_WF_PATH, renderMaintainerWorkflow(script)],
  ];

  let outOfSync = false;
  for (const [filePath, expected] of targets) {
    const current = fs.existsSync(filePath) ? fs.readFileSync(filePath, "utf8") : "";
    if (checkOnly) {
      if (current !== expected) {
        console.error(`Out of sync: ${path.relative(ROOT, filePath)} (run \`node scripts/build-workflows.mjs\`)`);
        outOfSync = true;
      }
    } else {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      fs.writeFileSync(filePath, expected, "utf8");
      console.log(`Generated ${path.relative(ROOT, filePath)} (${Buffer.byteLength(expected, "utf8")} bytes)`);
    }
  }

  if (checkOnly) {
    if (outOfSync) process.exit(1);
    console.log(`Workflows in sync (embedded script: ${byteLen} bytes).`);
  }
}

main();
