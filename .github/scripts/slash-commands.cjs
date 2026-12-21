"use strict";

const PUBLIC_COMMANDS = new Set(["help", "summarize", "status"]);
const MAINTAINER_COMMANDS = new Set([
  "rerun",
  "cancel",
  "update-branch",
  "merge",
  "automerge",
  "ready",
  "draft",
  "label",
  "unlabel",
  "needs-logs",
  "assign",
  "unassign",
  "close",
  "reopen",
  "duplicate",
  "lock",
  "unlock",
  "pin",
  "unpin",
  "retitle",
  "run",
  "rc",
  "release",
  "build",
  "test-cycle",
  "review",
]);

const WRITE_PERMISSIONS = new Set(["admin", "maintain", "write"]);
const FAIL_CONCLUSIONS = new Set(["failure", "timed_out", "startup_failure", "cancelled"]);
const ACTIVE_RUN_STATUSES = new Set(["queued", "in_progress", "waiting", "pending", "requested"]);
const LOCK_REASONS = {
  "off-topic": "off-topic",
  "too-heated": "too heated",
  "too heated": "too heated",
  resolved: "resolved",
  spam: "spam",
};
const MERGE_METHODS = new Set(["squash", "merge", "rebase"]);
const TAG_INPUT_CANDIDATES = ["tag", "release_tag", "tag_name", "version"];
const SAFE_REF_RE = /^[A-Za-z0-9._/-]+$/;
const DUPLICATE_REF_RE = /^(?:([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+))?#?([1-9][0-9]*)$/;
const NEEDS_LOGS_MARKER = "<!-- patchcraft-needs-logs-instructions -->";

function tokenizeLine(line) {
  const tokens = [];
  let current = "";
  let quote = null;

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (quote) {
      if (ch === "\\" && i + 1 < line.length && line[i + 1] === quote) {
        current += quote;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }

    if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = "";
      }
      continue;
    }

    current += ch;
  }

  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function parseCommandLine(body) {
  if (typeof body !== "string" || !body.startsWith("/")) {
    return null;
  }
  const firstLine = body.split(/\r?\n/, 1)[0].trim();
  const match = /^\/([a-z][a-z0-9-]*)(?:\s+(.*))?$/.exec(firstLine);
  if (!match) {
    return null;
  }
  const command = match[1];
  if (!PUBLIC_COMMANDS.has(command) && !MAINTAINER_COMMANDS.has(command)) {
    return null;
  }
  const rawArgs = (match[2] || "").trim();
  const args = rawArgs ? tokenizeLine(rawArgs) : [];
  return { command, args, rawArgs };
}

function parseLabelArgs(rawArgs) {
  if (!rawArgs) return [];
  const labels = [];
  let current = "";
  let quote = null;

  for (let i = 0; i < rawArgs.length; i += 1) {
    const ch = rawArgs[i];
    if (quote) {
      if (ch === "\\" && i + 1 < rawArgs.length && rawArgs[i + 1] === quote) {
        current += quote;
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "," || /\s/.test(ch)) {
      const trimmed = current.trim();
      if (trimmed) labels.push(trimmed);
      current = "";
      continue;
    }
    current += ch;
  }

  const trimmed = current.trim();
  if (trimmed) labels.push(trimmed);
  return [...new Set(labels)];
}

function parseDuplicateRef(token) {
  if (!token) return null;
  const match = DUPLICATE_REF_RE.exec(token.trim());
  if (!match) return null;
  const repoPrefix = match[1] || "";
  const num = match[2];
  return repoPrefix ? `${repoPrefix}#${num}` : `#${num}`;
}

function stripYamlScalar(val) {
  const trimmed = val.trim();
  if (
    (trimmed.startsWith('"') && trimmed.endsWith('"') && trimmed.length >= 2) ||
    (trimmed.startsWith("'") && trimmed.endsWith("'") && trimmed.length >= 2)
  ) {
    return trimmed.slice(1, -1);
  }
  return trimmed.replace(/\s+#.*$/, "").trim();
}

function parseWorkflowDispatchInputs(yamlText) {
  if (typeof yamlText !== "string") {
    return { hasDispatch: false, inputs: {} };
  }
  const lines = yamlText.split(/\r?\n/);

  let onIndent = null;
  let dispatchIndent = null;
  let inputsIndent = null;
  let currentInput = null;
  let currentInputIndent = null;
  let inOptions = false;
  let optionsIndent = null;

  let hasDispatch = false;
  const inputs = {};

  for (const rawLine of lines) {
    const stripped = rawLine.trim();
    if (!stripped || stripped.startsWith("#")) {
      continue;
    }
    const indent = rawLine.length - rawLine.trimStart().length;

    if (onIndent === null) {
      const inlineOn = /^(?:['"]?on['"]?)\s*:\s*\[([^\]]+)\]/.exec(stripped);
      if (indent === 0 && inlineOn) {
        const events = inlineOn[1].split(",").map((s) => stripYamlScalar(s));
        if (events.includes("workflow_dispatch")) {
          hasDispatch = true;
        }
        return { hasDispatch, inputs };
      }
      const singleOn = /^(?:['"]?on['"]?)\s*:\s*workflow_dispatch\b/.exec(stripped);
      if (indent === 0 && singleOn) {
        return { hasDispatch: true, inputs };
      }
      if (indent === 0 && /^(?:['"]?on['"]?)\s*:/.test(stripped)) {
        onIndent = indent;
      }
      continue;
    }

    if (indent <= onIndent) {
      break;
    }

    if (dispatchIndent === null) {
      if (/^workflow_dispatch\s*:/.test(stripped)) {
        hasDispatch = true;
        dispatchIndent = indent;
      }
      continue;
    }

    if (indent <= dispatchIndent) {
      break;
    }

    if (inputsIndent === null) {
      if (/^inputs\s*:/.test(stripped)) {
        inputsIndent = indent;
      }
      continue;
    }

    if (indent <= inputsIndent) {
      break;
    }

    if (currentInputIndent === null || indent === currentInputIndent) {
      const keyMatch = /^([A-Za-z0-9_-]+)\s*:/.exec(stripped);
      if (keyMatch) {
        currentInput = keyMatch[1];
        currentInputIndent = indent;
        inOptions = false;
        optionsIndent = null;
        inputs[currentInput] = {
          description: "",
          required: false,
          default: undefined,
          type: "string",
          options: [],
        };
      }
      continue;
    }

    if (currentInput && indent > currentInputIndent) {
      if (inOptions && (optionsIndent === null || indent >= optionsIndent) && stripped.startsWith("-")) {
        if (optionsIndent === null) optionsIndent = indent;
        const opt = stripYamlScalar(stripped.slice(1));
        if (opt) inputs[currentInput].options.push(opt);
        continue;
      }
      inOptions = false;
      optionsIndent = null;

      const propMatch = /^([A-Za-z0-9_-]+)\s*:(.*)$/.exec(stripped);
      if (!propMatch) continue;
      const prop = propMatch[1];
      const rawVal = propMatch[2].trim();

      if (prop === "description") {
        inputs[currentInput].description = stripYamlScalar(rawVal);
      } else if (prop === "required") {
        inputs[currentInput].required = stripYamlScalar(rawVal).toLowerCase() === "true";
      } else if (prop === "default") {
        inputs[currentInput].default = stripYamlScalar(rawVal);
      } else if (prop === "type") {
        inputs[currentInput].type = stripYamlScalar(rawVal).toLowerCase();
      } else if (prop === "options") {
        if (rawVal.startsWith("[") && rawVal.endsWith("]")) {
          inputs[currentInput].options = rawVal
            .slice(1, -1)
            .split(",")
            .map((s) => stripYamlScalar(s))
            .filter(Boolean);
        } else {
          inOptions = true;
          optionsIndent = null;
        }
      }
    }
  }

  return { hasDispatch, inputs };
}

function splitDispatchArgs(args) {
  const positional = [];
  const kv = {};
  for (const token of args) {
    const eq = /^([A-Za-z_][A-Za-z0-9_-]*)=(.*)$/.exec(token);
    if (eq) {
      kv[eq[1]] = eq[2];
    } else {
      positional.push(token);
    }
  }
  return { positional, kv };
}

function formatInputUsage(workflowFile, declaredInputs) {
  const names = Object.keys(declaredInputs);
  if (names.length === 0) {
    return `\`${workflowFile}\` takes no inputs.`;
  }
  const rows = names.map((name) => {
    const spec = declaredInputs[name];
    const req = spec.required ? "required" : "optional";
    const def = spec.default !== undefined && spec.default !== "" ? `, default \`${spec.default}\`` : "";
    const opts = spec.options.length > 0 ? `, choices: ${spec.options.map((o) => `\`${o}\``).join(", ")}` : "";
    const desc = spec.description ? ` — ${spec.description}` : "";
    return `- \`${name}\` (${spec.type}, ${req}${def}${opts})${desc}`;
  });
  return `Declared inputs for \`${workflowFile}\`:\n${rows.join("\n")}`;
}

function resolveDispatchInputs(command, args, declaredInputs, workflowFile = "workflow") {
  const { positional, kv } = splitDispatchArgs(args);
  const declaredKeys = Object.keys(declaredInputs);
  const dispatchInputs = {};
  let refOverride = null;
  let workflowOverride = null;

  for (const [k, v] of Object.entries(kv)) {
    if (k === "ref" && !declaredInputs.ref) {
      refOverride = v;
      continue;
    }
    if (k === "workflow" && !declaredInputs.workflow) {
      workflowOverride = v;
      continue;
    }
    if (!declaredInputs[k]) {
      return {
        error: `Unknown input \`${k}\`.\n\n${formatInputUsage(workflowFile, declaredInputs)}`,
      };
    }
    dispatchInputs[k] = String(v);
  }

  if (positional.length > 0 && (command === "release" || command === "rc" || command === "test-cycle" || command === "run")) {
    const firstVal = positional[0];
    let targetKey = TAG_INPUT_CANDIDATES.find((k) => declaredInputs[k] && !(k in dispatchInputs));
    if (!targetKey) {
      const requiredUnset = declaredKeys.filter((k) => declaredInputs[k].required && !(k in dispatchInputs));
      if (requiredUnset.length === 1) {
        targetKey = requiredUnset[0];
      }
    }
    if (targetKey) {
      dispatchInputs[targetKey] = String(firstVal);
    } else if (declaredKeys.length > 0) {
      return {
        error: `Could not map positional argument \`${firstVal}\` to a workflow input. Pass \`key=value\` pairs explicitly.\n\n${formatInputUsage(workflowFile, declaredInputs)}`,
      };
    }
    if (positional.length > 1) {
      return {
        error: `Unexpected extra positional arguments: \`${positional.slice(1).join(" ")}\`. Pass additional inputs as \`key=value\`.`,
      };
    }
  }

  if (command === "rc" && declaredInputs.prerelease && !("prerelease" in dispatchInputs)) {
    dispatchInputs.prerelease = "true";
  }

  for (const [k, v] of Object.entries(dispatchInputs)) {
    const spec = declaredInputs[k];
    if (spec.type === "boolean" && v !== "true" && v !== "false") {
      return { error: `Input \`${k}\` must be \`true\` or \`false\` (got \`${v}\`).` };
    }
    if (spec.type === "choice" && spec.options.length > 0 && !spec.options.includes(v)) {
      return {
        error: `Input \`${k}\` must be one of ${spec.options.map((o) => `\`${o}\``).join(", ")} (got \`${v}\`).`,
      };
    }
  }

  const missing = declaredKeys.filter(
    (k) =>
      declaredInputs[k].required &&
      !(k in dispatchInputs) &&
      (declaredInputs[k].default === undefined || declaredInputs[k].default === "")
  );
  if (missing.length > 0) {
    return {
      error: `Missing required input(s): ${missing.map((k) => `\`${k}\``).join(", ")}.\n\n${formatInputUsage(workflowFile, declaredInputs)}`,
    };
  }

  if (refOverride !== null) {
    if (!SAFE_REF_RE.test(refOverride) || refOverride.includes("..")) {
      return { error: `Invalid ref \`${refOverride}\`.` };
    }
  }

  return { inputs: dispatchInputs, refOverride, workflowOverride };
}

function analyzeDiffForReview(files) {
  const findings = [];
  let totalAdditions = 0;
  let totalDeletions = 0;
  let codeFilesChanged = 0;
  let testFilesChanged = 0;
  const riskFlags = [];

  const secretPatterns = [
    { re: /-----BEGIN (?:RSA |EC |OPENSSH |DSA )?PRIVATE KEY-----/, msg: "Possible private key material in diff" },
    { re: /\b(?:ghp|gho|ghu|ghs)_[A-Za-z0-9]{30,}\b|\bgithub_pat_[A-Za-z0-9_]{30,}\b/, msg: "Possible GitHub token literal in diff" },
    { re: /\bAKIA[0-9A-Z]{16}\b/, msg: "Possible AWS access key ID in diff" },
  ];

  const debugPatterns = [
    { re: /\bdebugger\s*;?/, msg: "`debugger` statement" },
    { re: /\bpdb\.set_trace\s*\(/, msg: "`pdb.set_trace()` call" },
    { re: /\bbreakpoint\s*\(\s*\)/, msg: "`breakpoint()` call" },
    { re: /\bbinding\.pry\b/, msg: "`binding.pry` call" },
  ];

  const lockfiles = new Set([
    "package-lock.json",
    "yarn.lock",
    "pnpm-lock.yaml",
    "Cargo.lock",
    "poetry.lock",
    "Gemfile.lock",
    "Package.resolved",
  ]);

  let touchesWorkflows = false;
  let touchesDeps = false;
  let binaryCount = 0;

  for (const file of files) {
    const filename = file.filename || "";
    const base = filename.split("/").pop() || "";
    totalAdditions += file.additions || 0;
    totalDeletions += file.deletions || 0;

    const isWorkflow = /^\.github\/workflows\/.+\.ya?ml$/i.test(filename);
    const isTest = /(?:^|\/)(?:tests?|__tests__|spec)\/|\.(?:test|spec)\.[A-Za-z0-9]+$|_test\.[A-Za-z0-9]+$/i.test(
      filename
    );
    const isCode = /\.(?:js|mjs|cjs|ts|tsx|jsx|py|rs|go|swift|c|cc|cpp|h|hpp|m|mm|java|kt|rb|sh)$/i.test(filename);

    if (isWorkflow) touchesWorkflows = true;
    if (lockfiles.has(base) || /^(?:package\.json|Cargo\.toml|pyproject\.toml|requirements.*\.txt)$/i.test(base)) {
      touchesDeps = true;
    }
    if (isTest) testFilesChanged += 1;
    else if (isCode) codeFilesChanged += 1;

    if (!file.patch) {
      if (file.status !== "removed" && (file.changes || 0) === 0) {
        binaryCount += 1;
      }
      continue;
    }

    let lineNo = 0;
    let inRunBlock = false;
    let runIndent = 0;

    for (const raw of file.patch.split("\n")) {
      const hunk = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      if (hunk) {
        lineNo = Number(hunk[1]) - 1;
        inRunBlock = false;
        continue;
      }
      if (raw.startsWith("-")) continue;
      lineNo += 1;
      if (!raw.startsWith("+")) {
        if (isWorkflow) {
          const ctx = raw.slice(1);
          if (/^\s*(?:-\s+)?run:\s*[|>]/.test(ctx)) {
            inRunBlock = true;
            runIndent = ctx.search(/[^-\s]/);
          } else if (ctx.trim() && ctx.length - ctx.trimStart().length <= runIndent) {
            inRunBlock = false;
          }
        }
        continue;
      }

      const content = raw.slice(1);

      if (/^(?:<{7}|={7}|>{7})(?:\s|$)/.test(content)) {
        findings.push({ severity: "high", file: filename, line: lineNo, message: "Merge conflict marker detected" });
      }

      if (!isTest) {
        for (const sp of secretPatterns) {
          if (sp.re.test(content)) {
            findings.push({ severity: "high", file: filename, line: lineNo, message: sp.msg });
          }
        }
        for (const dp of debugPatterns) {
          if (dp.re.test(content)) {
            findings.push({ severity: "medium", file: filename, line: lineNo, message: `Debug leftover: ${dp.msg}` });
          }
        }
      }

      if (isWorkflow) {
        const curIndent = content.length - content.trimStart().length;
        if (/^\s*(?:-\s+)?run:\s*/.test(content)) {
          if (/\$\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}/.test(content)) {
            findings.push({
              severity: "high",
              file: filename,
              line: lineNo,
              message: "Direct `secrets.*` expression interpolation in `run:` (pass via step `env:` instead)",
            });
          }
          if (/\$\{\{\s*github\.event\.(?:comment\.body|issue\.(?:title|body)|pull_request\.(?:title|body|head\.ref))/.test(content)) {
            findings.push({
              severity: "high",
              file: filename,
              line: lineNo,
              message: "Untrusted GitHub event expression interpolated in `run:` (pass via `env:` instead)",
            });
          }
          inRunBlock = /^\s*(?:-\s+)?run:\s*[|>]/.test(content);
          runIndent = content.search(/[^-\s]/);
        } else if (inRunBlock) {
          if (content.trim() && curIndent <= runIndent) {
            inRunBlock = false;
          } else {
            if (/\$\{\{\s*secrets\.[A-Za-z0-9_]+\s*\}\}/.test(content)) {
              findings.push({
                severity: "high",
                file: filename,
                line: lineNo,
                message: "Direct `secrets.*` expression interpolation inside `run:` block (pass via `env:` instead)",
              });
            }
            if (/\$\{\{\s*github\.event\.(?:comment\.body|issue\.(?:title|body)|pull_request\.(?:title|body|head\.ref))/.test(content)) {
              findings.push({
                severity: "high",
                file: filename,
                line: lineNo,
                message: "Untrusted GitHub event expression inside `run:` block (pass via `env:` instead)",
              });
            }
          }
        }

        const usesMatch = /^\s*(?:-\s*)?uses:\s*([^\s#]+)/.exec(content);
        if (usesMatch) {
          const target = usesMatch[1].replace(/^['"]|['"]$/g, "");
          if (!target.startsWith("./") && !target.startsWith("docker://") && !/@[0-9a-f]{40}$/i.test(target)) {
            findings.push({
              severity: "medium",
              file: filename,
              line: lineNo,
              message: `Unpinned action/workflow reference \`${target}\` (pin to a 40-char commit SHA)`,
            });
          }
        }
      }
    }
  }

  if (touchesWorkflows) riskFlags.push("Modifies GitHub Actions workflows (`.github/workflows/`)");
  if (touchesDeps) riskFlags.push("Modifies dependency manifests or lockfiles");
  if (totalAdditions + totalDeletions > 500) {
    riskFlags.push(`Large diff (+${totalAdditions} / -${totalDeletions} lines)`);
  }
  if (codeFilesChanged > 0 && testFilesChanged === 0) {
    riskFlags.push(`Changes ${codeFilesChanged} source file(s) with no test files updated`);
  }
  if (binaryCount > 0) riskFlags.push(`Includes ${binaryCount} binary or empty-patch file(s)`);

  return {
    findings: findings.slice(0, 30),
    totalFindings: findings.length,
    riskFlags,
    stats: { files: files.length, additions: totalAdditions, deletions: totalDeletions },
  };
}

function summarizePrData(pr, files, checks, combinedStatus) {
  const byDir = new Map();
  let additions = 0;
  let deletions = 0;

  for (const f of files) {
    const parts = (f.filename || "").split("/");
    const dir = parts.length > 1 ? parts[0] : "(root)";
    const entry = byDir.get(dir) || { files: 0, additions: 0, deletions: 0 };
    entry.files += 1;
    entry.additions += f.additions || 0;
    entry.deletions += f.deletions || 0;
    byDir.set(dir, entry);
    additions += f.additions || 0;
    deletions += f.deletions || 0;
  }

  const areaLines = [...byDir.entries()]
    .sort((a, b) => b[1].additions + b[1].deletions - (a[1].additions + a[1].deletions))
    .slice(0, 8)
    .map(([dir, s]) => `- \`${dir}\`: ${s.files} file(s) (+${s.additions} / -${s.deletions})`);

  const topFiles = [...files]
    .sort((a, b) => (b.changes || 0) - (a.changes || 0))
    .slice(0, 8)
    .map((f) => `- \`${f.filename}\` (${f.status}, +${f.additions} / -${f.deletions})`);

  const checkCounts = { success: 0, failure: 0, pending: 0, neutral: 0 };
  for (const c of checks) {
    if (c.status !== "completed") {
      checkCounts.pending += 1;
    } else if (c.conclusion === "success") {
      checkCounts.success += 1;
    } else if (c.conclusion === "neutral" || c.conclusion === "skipped") {
      checkCounts.neutral += 1;
    } else {
      checkCounts.failure += 1;
    }
  }
  const statusState = combinedStatus && combinedStatus.total_count > 0 ? `, commit status: \`${combinedStatus.state}\`` : "";

  const stateTags = [pr.draft ? "draft" : pr.state];
  if (pr.mergeable === false) stateTags.push("merge conflicts");
  else if (pr.mergeable === true) stateTags.push("mergeable");

  const review = analyzeDiffForReview(files);
  const sections = [
    `### PR Summary: #${pr.number} — ${pr.title}`,
    "",
    `- **Branch:** \`${pr.head.label}\` -> \`${pr.base.ref}\` (${stateTags.join(", ")})`,
    `- **Diff:** ${files.length} file(s), **+${additions} / -${deletions}** across ${pr.commits} commit(s)`,
    `- **Checks:** ${checkCounts.success} passing, ${checkCounts.failure} failing, ${checkCounts.pending} pending${statusState}`,
  ];

  if (areaLines.length > 0) {
    sections.push("", "**Changed areas:**", ...areaLines);
  }
  if (topFiles.length > 0) {
    sections.push("", "**Largest file changes:**", ...topFiles);
  }
  if (review.riskFlags.length > 0) {
    sections.push("", "**Attention flags:**", ...review.riskFlags.map((flag) => `- ${flag}`));
  }

  return sections.join("\n");
}

function summarizeIssueData(issue, comments) {
  const labels = (issue.labels || []).map((l) => `\`${typeof l === "string" ? l : l.name}\``);
  const assignees = (issue.assignees || []).map((a) => `\`@${a.login}\``);
  const participants = [...new Set([issue.user && issue.user.login, ...comments.map((c) => c.user && c.user.login)].filter(Boolean))];
  const headings = (issue.body || "")
    .split(/\r?\n/)
    .filter((l) => /^#{1,3}\s+/.test(l))
    .slice(0, 6)
    .map((l) => l.replace(/^#+\s+/, "").trim());

  const lines = [
    `### Issue Summary: #${issue.number} — ${issue.title}`,
    "",
    `- **State:** \`${issue.state}\`${issue.state_reason ? ` (${issue.state_reason})` : ""} — opened by \`@${issue.user ? issue.user.login : "ghost"}\``,
    `- **Labels:** ${labels.length > 0 ? labels.join(", ") : "none"}`,
    `- **Assignees:** ${assignees.length > 0 ? assignees.join(", ") : "unassigned"}`,
    `- **Activity:** ${issue.comments} comment(s), ${participants.length} participant(s), last updated \`${issue.updated_at}\``,
  ];
  if (headings.length > 0) {
    lines.push(`- **Sections in body:** ${headings.map((h) => `\`${h}\``).join(", ")}`);
  }
  return lines.join("\n");
}

function formatPrStatusReport(pr, checks, combinedStatus, reviews, selfRunId) {
  const runIdMarker = selfRunId ? `/runs/${selfRunId}/` : "";
  const filteredChecks = checks.filter((c) => !(runIdMarker && c.details_url && c.details_url.includes(runIdMarker)));

  const rank = (c) => {
    if (c.status !== "completed") return 1;
    if (["success", "neutral", "skipped"].includes(c.conclusion)) return 2;
    return 0;
  };
  const sorted = [...filteredChecks].sort((a, b) => rank(a) - rank(b) || (a.name || "").localeCompare(b.name || ""));

  const latestReviews = new Map();
  for (const rev of reviews) {
    if (!rev.user || !rev.user.login) continue;
    if (rev.state === "APPROVED" || rev.state === "CHANGES_REQUESTED") {
      latestReviews.set(rev.user.login, rev.state);
    }
  }
  const reviewSummary =
    latestReviews.size > 0
      ? [...latestReviews.entries()].map(([u, st]) => `\`@${u}\` (${st})`).join(", ")
      : "none";

  const mergeableText =
    pr.mergeable === true ? "mergeable" : pr.mergeable === false ? "conflicts" : "computing";
  const autoMergeText = pr.auto_merge ? `enabled (\`${pr.auto_merge.merge_method}\`)` : "disabled";

  const lines = [
    `### PR Status: #${pr.number} (\`${pr.head.sha.slice(0, 7)}\`)`,
    "",
    `- **State:** \`${pr.draft ? "draft" : pr.state}\` | **Mergeable:** \`${mergeableText}\` (\`${pr.mergeable_state || "unknown"}\`) | **Auto-merge:** ${autoMergeText}`,
    `- **Reviews:** ${reviewSummary}`,
  ];

  const rows = [];
  for (const c of sorted.slice(0, 30)) {
    const state = c.status === "completed" ? c.conclusion || "completed" : c.status;
    const link = c.html_url ? `[view](${c.html_url})` : "-";
    rows.push(`| \`${state}\` | ${c.name} | ${link} |`);
  }
  for (const s of (combinedStatus && combinedStatus.statuses) || []) {
    const link = s.target_url ? `[view](${s.target_url})` : "-";
    rows.push(`| \`${s.state}\` | ${s.context} | ${link} |`);
  }

  if (rows.length === 0) {
    lines.push("", "No check runs or commit statuses recorded on this commit.");
  } else {
    lines.push("", "| Status | Check | Link |", "| --- | --- | --- |", ...rows);
    if (sorted.length > 30) {
      lines.push("", `_(${sorted.length - 30} additional check run(s) omitted)_`);
    }
  }

  return lines.join("\n");
}

function buildNeedsLogsInstructions(repoFull, issueNumber) {
  return [
    NEEDS_LOGS_MARKER,
    `Maintainers have enabled **private encrypted diagnostic log uploads** for \`${repoFull}#${issueNumber}\`.`,
    "",
    "Your archive is encrypted locally on your Mac (`.pcenc` v1) before upload so only maintainers with the offline key can read it. Bundles are automatically deleted after 14 days.",
    "",
    "### Option 1: PatchCraft Diagnostics App (macOS 10.13+)",
    "1. Download the latest release: https://github.com/cook0001/PatchCraft-Diagnostics/releases/latest",
    "2. Open **PatchCraft Diagnostics.app**, click **Send Logs Privately...**, and paste this URL — or open this direct link:",
    `   \`patchcraft-diag://send-logs?repo=${repoFull}&issue=${issueNumber}\``,
    "3. Sign in with GitHub (Device Flow) and click **Encrypt & Upload**.",
    "",
    "### Option 2: Browser Upload (any OS)",
    "If you already have a diagnostic `.zip` archive, upload it directly in your browser (encrypted locally via WebCrypto):",
    `https://logs.patchcraft.dev/?repo=${repoFull}&issue=${issueNumber}`,
    "",
    "### Option 3: macOS Recovery / Terminal CLI",
    "```bash",
    `zsh ./Collect-PatchCraft-Diagnostics.command --upload --upload-repo ${repoFull} --upload-issue ${issueNumber}`,
    "```",
    "",
    "Once the upload completes, `patchcraft-log-intake[bot]` will automatically post your `log_...` Upload ID in this thread.",
  ].join("\n");
}

async function addReaction(github, owner, repo, commentId, content) {
  try {
    await github.rest.reactions.createForIssueComment({
      owner,
      repo,
      comment_id: commentId,
      content,
    });
  } catch (_) {
    // Comment may have been deleted or reaction already exists.
  }
}

async function reply(github, owner, repo, issueNumber, body) {
  await github.rest.issues.createComment({
    owner,
    repo,
    issue_number: issueNumber,
    body,
  });
}

async function fetchWorkflowCatalog(github, owner, repo, defaultBranch) {
  const { data } = await github.rest.actions.listRepoWorkflows({ owner, repo, per_page: 100 });
  const active = (data.workflows || []).filter((w) => w.state === "active" && w.path && w.path.startsWith(".github/workflows/"));

  const catalog = [];
  for (const wf of active) {
    const file = wf.path.split("/").pop();
    let dispatch = { hasDispatch: false, inputs: {} };
    try {
      const resp = await github.rest.repos.getContent({ owner, repo, path: wf.path, ref: defaultBranch });
      if (resp.data && resp.data.content) {
        const text = Buffer.from(resp.data.content, "base64").toString("utf8");
        dispatch = parseWorkflowDispatchInputs(text);
      }
    } catch (_) {
      // Workflow file may not exist on default branch yet.
    }
    catalog.push({
      id: wf.id,
      name: wf.name,
      path: wf.path,
      file,
      stem: file.replace(/\.ya?ml$/i, ""),
      hasDispatch: dispatch.hasDispatch,
      inputs: dispatch.inputs,
    });
  }
  return catalog;
}

function selectWorkflowForCommand(command, args, catalog) {
  const dispatchable = catalog.filter((w) => w.hasDispatch);
  const { positional, kv } = splitDispatchArgs(args);

  if (kv.workflow) {
    const target = kv.workflow.toLowerCase();
    const match = dispatchable.find(
      (w) => w.file.toLowerCase() === target || w.stem.toLowerCase() === target || w.name.toLowerCase() === target
    );
    return { workflow: match || null, consumedPositional: false, requested: kv.workflow };
  }

  if ((command === "build" || command === "run") && positional.length > 0) {
    const first = positional[0].toLowerCase();
    const match = dispatchable.find(
      (w) => w.file.toLowerCase() === first || w.stem.toLowerCase() === first || w.name.toLowerCase() === first
    );
    if (match) {
      return { workflow: match, consumedPositional: true, requested: positional[0] };
    }
    if (command === "run") {
      return { workflow: null, consumedPositional: false, requested: positional[0] };
    }
  }

  if (command === "run") {
    return { workflow: null, consumedPositional: false, requested: null };
  }

  const preferenceByCommand = {
    "test-cycle": ["test-cycle.yml", "test-cycle.yaml"],
    rc: ["test-cycle.yml", "test-cycle.yaml", "release.yml", "release.yaml", "build.yml", "build-all.yml"],
    release: ["release.yml", "release.yaml", "sync-release.yml", "build-all.yml", "build.yml"],
    build: [
      "build.yml",
      "build.yaml",
      "build-all.yml",
      "build-desktop.yml",
      "build-app-wxpython.yml",
      "ci.yml",
      "qc.yml",
    ],
  };

  const prefs = preferenceByCommand[command] || [];
  for (const filename of prefs) {
    const found = dispatchable.find((w) => w.file.toLowerCase() === filename);
    if (found) {
      return { workflow: found, consumedPositional: false, requested: null };
    }
  }
  return { workflow: null, consumedPositional: false, requested: null };
}

async function handlePublicCommand({ github, context, owner, repo, issue, parsed }) {
  const { data: repoData } = await github.rest.repos.get({ owner, repo });

  if (parsed.command === "help") {
    const catalog = await fetchWorkflowCatalog(github, owner, repo, repoData.default_branch);
    const dispatchable = catalog.filter((w) => w.hasDispatch);

    const lines = [
      "### Available Slash Commands",
      "",
      "**Anyone (read-only):**",
      "- `/help` — Show available slash commands and dispatchable workflows for this repo",
      "- `/summarize` — Summarize this PR's diff/checks or issue metadata",
      "- `/status` — Show live check runs, review state, and mergeability (or default-branch status on issues)",
      "",
      "**Maintainers only (`write` / `maintain` / `admin`):**",
      "- **PR & CI:** `/rerun [all|failed|<filter>]`, `/cancel [filter]`, `/update-branch`, `/merge [squash|merge|rebase] [force]`, `/automerge [squash|merge|rebase|off]`, `/ready`, `/draft`",
      "- **Triage:** `/label <labels...>`, `/unlabel <labels...>`, `/needs-logs`, `/assign [@users...]`, `/unassign [@users...]`, `/close [completed|not_planned]`, `/reopen`, `/duplicate #<num>`, `/lock [off-topic|too-heated|resolved|spam]`, `/unlock`, `/pin`, `/unpin`, `/retitle <title>`",
      "- **Workflows & Releases:** `/run <workflow> [key=value...]`, `/rc [tag] [key=value...]`, `/release [tag] [key=value...]`, `/build [workflow] [key=value...]`, `/test-cycle [tag] [key=value...]`",
      "- **Review:** `/review` — Automated PR diff security, hygiene, and risk check",
    ];

    if (dispatchable.length > 0) {
      lines.push("", "**Dispatchable workflows in this repo:**");
      for (const wf of dispatchable) {
        const inputNames = Object.keys(wf.inputs);
        const inputSummary =
          inputNames.length > 0
            ? ` (inputs: ${inputNames.map((k) => `\`${k}${wf.inputs[k].required ? "*" : ""}\``).join(", ")})`
            : "";
        lines.push(`- \`${wf.file}\` — ${wf.name}${inputSummary}`);
      }
    }

    await reply(github, owner, repo, issue.number, lines.join("\n"));
    return true;
  }

  if (parsed.command === "summarize") {
    if (issue.pull_request) {
      const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: issue.number });
      const files = await github.paginate(github.rest.pulls.listFiles, {
        owner,
        repo,
        pull_number: issue.number,
        per_page: 100,
      });
      const [{ data: checksData }, { data: statusData }] = await Promise.all([
        github.rest.checks.listForRef({ owner, repo, ref: pr.head.sha, per_page: 100 }),
        github.rest.repos.getCombinedStatusForRef({ owner, repo, ref: pr.head.sha }),
      ]);
      const summary = summarizePrData(pr, files.slice(0, 100), checksData.check_runs || [], statusData);
      await reply(github, owner, repo, issue.number, summary);
      return true;
    }

    const { data: comments } = await github.rest.issues.listComments({
      owner,
      repo,
      issue_number: issue.number,
      per_page: 100,
    });
    await reply(github, owner, repo, issue.number, summarizeIssueData(issue, comments));
    return true;
  }

  if (parsed.command === "status") {
    if (issue.pull_request) {
      const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: issue.number });
      const [{ data: checksData }, { data: statusData }, { data: reviews }] = await Promise.all([
        github.rest.checks.listForRef({ owner, repo, ref: pr.head.sha, per_page: 100 }),
        github.rest.repos.getCombinedStatusForRef({ owner, repo, ref: pr.head.sha }),
        github.rest.pulls.listReviews({ owner, repo, pull_number: issue.number, per_page: 100 }),
      ]);
      await reply(
        github,
        owner,
        repo,
        issue.number,
        formatPrStatusReport(pr, checksData.check_runs || [], statusData, reviews || [], context.runId)
      );
      return true;
    }

    const ref = repoData.default_branch;
    const [{ data: checksData }, { data: statusData }] = await Promise.all([
      github.rest.checks.listForRef({ owner, repo, ref, per_page: 100 }),
      github.rest.repos.getCombinedStatusForRef({ owner, repo, ref }),
    ]);
    const labels = (issue.labels || []).map((l) => `\`${typeof l === "string" ? l : l.name}\``);
    const assignees = (issue.assignees || []).map((a) => `\`@${a.login}\``);
    const runIdMarker = context.runId ? `/runs/${context.runId}/` : "";
    const checks = (checksData.check_runs || []).filter((c) => !(runIdMarker && c.details_url && c.details_url.includes(runIdMarker)));
    const passing = checks.filter((c) => c.status === "completed" && c.conclusion === "success").length;
    const failing = checks.filter((c) => c.status === "completed" && !["success", "neutral", "skipped"].includes(c.conclusion));
    const pending = checks.filter((c) => c.status !== "completed").length;

    const lines = [
      `### Issue Status: #${issue.number}`,
      "",
      `- **State:** \`${issue.state}\` | **Labels:** ${labels.length ? labels.join(", ") : "none"} | **Assignees:** ${assignees.length ? assignees.join(", ") : "unassigned"}`,
      `- **Default branch (\`${ref}\`) checks:** ${passing} passing, ${failing.length} failing, ${pending} pending${
        statusData.total_count > 0 ? ` (commit status: \`${statusData.state}\`)` : ""
      }`,
    ];
    if (failing.length > 0) {
      lines.push(
        "",
        "**Failing default-branch checks:**",
        ...failing.slice(0, 10).map((c) => `- [${c.name}](${c.html_url}) (\`${c.conclusion}\`)`)
      );
    }
    await reply(github, owner, repo, issue.number, lines.join("\n"));
    return true;
  }

  return false;
}

async function handleMaintainerCommand({ github, context, owner, repo, issue, comment, parsed }) {
  const actor = comment.user.login;
  const { data: perm } = await github.rest.repos.getCollaboratorPermissionLevel({
    owner,
    repo,
    username: actor,
  });
  if (!WRITE_PERMISSIONS.has(perm.permission)) {
    await addReaction(github, owner, repo, comment.id, "confused");
    await reply(
      github,
      owner,
      repo,
      issue.number,
      `\`/${parsed.command}\` requires \`write\`, \`maintain\`, or \`admin\` permission on \`${owner}/${repo}\` (found \`${perm.permission}\`).`
    );
    return false;
  }

  const isPr = Boolean(issue.pull_request);
  const requirePr = async () => {
    if (!isPr) {
      throw new Error(`\`/${parsed.command}\` can only be used on pull requests.`);
    }
    const { data: pr } = await github.rest.pulls.get({ owner, repo, pull_number: issue.number });
    return pr;
  };

  switch (parsed.command) {
    case "label": {
      const labels = parseLabelArgs(parsed.rawArgs);
      if (labels.length === 0) throw new Error("Usage: `/label <label1> [label2 ...]`");
      await github.rest.issues.addLabels({ owner, repo, issue_number: issue.number, labels });
      await reply(github, owner, repo, issue.number, `Added label(s): ${labels.map((l) => `\`${l}\``).join(", ")}.`);
      return true;
    }

    case "unlabel": {
      const labels = parseLabelArgs(parsed.rawArgs);
      if (labels.length === 0) throw new Error("Usage: `/unlabel <label1> [label2 ...]`");
      const removed = [];
      const missing = [];
      for (const name of labels) {
        try {
          await github.rest.issues.removeLabel({ owner, repo, issue_number: issue.number, name });
          removed.push(name);
        } catch (err) {
          if (err && err.status === 404) missing.push(name);
          else throw err;
        }
      }
      const parts = [];
      if (removed.length > 0) parts.push(`Removed: ${removed.map((l) => `\`${l}\``).join(", ")}`);
      if (missing.length > 0) parts.push(`Not present: ${missing.map((l) => `\`${l}\``).join(", ")}`);
      await reply(github, owner, repo, issue.number, `${parts.join(". ")}.`);
      return true;
    }

    case "needs-logs": {
      await github.rest.issues.addLabels({ owner, repo, issue_number: issue.number, labels: ["needs-logs"] });
      // GITHUB_TOKEN label events do not trigger needs-logs-reply.yml, so post
      // the deduplicated PatchCraft upload instructions directly when that workflow exists.
      let hasNeedsLogsWorkflow = false;
      try {
        await github.rest.repos.getContent({ owner, repo, path: ".github/workflows/needs-logs-reply.yml" });
        hasNeedsLogsWorkflow = true;
      } catch (_) {
        hasNeedsLogsWorkflow = false;
      }

      if (hasNeedsLogsWorkflow) {
        const comments = await github.paginate(github.rest.issues.listComments, {
          owner,
          repo,
          issue_number: issue.number,
          per_page: 100,
        });
        const alreadyPosted = comments.some((c) => typeof c.body === "string" && c.body.includes(NEEDS_LOGS_MARKER));
        if (!alreadyPosted) {
          await reply(github, owner, repo, issue.number, buildNeedsLogsInstructions(`${owner}/${repo}`, issue.number));
        } else {
          await reply(github, owner, repo, issue.number, "Added label `needs-logs` (upload instructions already posted).");
        }
      } else {
        await reply(github, owner, repo, issue.number, "Added label `needs-logs`.");
      }
      return true;
    }

    case "assign": {
      const assignees =
        parsed.args.length === 0
          ? [actor]
          : parsed.args.map((u) => (u === "me" ? actor : u.replace(/^@/, ""))).filter(Boolean);
      await github.rest.issues.addAssignees({ owner, repo, issue_number: issue.number, assignees });
      await reply(github, owner, repo, issue.number, `Assigned: ${assignees.map((u) => `\`@${u}\``).join(", ")}.`);
      return true;
    }

    case "unassign": {
      const assignees =
        parsed.args.length === 0
          ? [actor]
          : parsed.args.map((u) => (u === "me" ? actor : u.replace(/^@/, ""))).filter(Boolean);
      await github.rest.issues.removeAssignees({ owner, repo, issue_number: issue.number, assignees });
      await reply(github, owner, repo, issue.number, `Unassigned: ${assignees.map((u) => `\`@${u}\``).join(", ")}.`);
      return true;
    }

    case "close": {
      const params = { owner, repo, issue_number: issue.number, state: "closed" };
      const reason = parsed.args[0];
      if (!isPr && (reason === "completed" || reason === "not_planned")) {
        params.state_reason = reason;
      }
      await github.rest.issues.update(params);
      await reply(
        github,
        owner,
        repo,
        issue.number,
        `Closed ${isPr ? "pull request" : "issue"}${params.state_reason ? ` as \`${params.state_reason}\`` : ""}.`
      );
      return true;
    }

    case "reopen": {
      if (isPr) {
        const pr = await requirePr();
        if (pr.merged) {
          throw new Error("Cannot reopen a pull request that has already been merged.");
        }
      }
      await github.rest.issues.update({ owner, repo, issue_number: issue.number, state: "open" });
      await reply(github, owner, repo, issue.number, `Reopened ${isPr ? "pull request" : "issue"}.`);
      return true;
    }

    case "duplicate": {
      const targetRef = parseDuplicateRef(parsed.args[0]);
      if (!targetRef) {
        throw new Error("Usage: `/duplicate #<number>` (or `/duplicate owner/repo#<number>`).");
      }
      await github.rest.issues.addLabels({ owner, repo, issue_number: issue.number, labels: ["duplicate"] });
      await reply(github, owner, repo, issue.number, `Duplicate of ${targetRef}`);
      const params = { owner, repo, issue_number: issue.number, state: "closed" };
      if (!isPr) params.state_reason = "not_planned";
      await github.rest.issues.update(params);
      return true;
    }

    case "lock": {
      const rawReason = parsed.args.join(" ").toLowerCase();
      const params = { owner, repo, issue_number: issue.number };
      if (rawReason) {
        const mapped = LOCK_REASONS[rawReason];
        if (!mapped) {
          throw new Error("Invalid lock reason. Use one of: `off-topic`, `too-heated`, `resolved`, `spam`.");
        }
        params.lock_reason = mapped;
      }
      await github.rest.issues.lock(params);
      await reply(
        github,
        owner,
        repo,
        issue.number,
        `Locked conversation${params.lock_reason ? ` (\`${params.lock_reason}\`)` : ""}.`
      );
      return true;
    }

    case "unlock": {
      await github.rest.issues.unlock({ owner, repo, issue_number: issue.number });
      await reply(github, owner, repo, issue.number, "Unlocked conversation.");
      return true;
    }

    case "pin": {
      if (isPr) throw new Error("`/pin` can only be used on issues (GitHub does not support pinning pull requests).");
      await github.graphql(`mutation($id: ID!) { pinIssue(input: { issueId: $id }) { issue { number } } }`, {
        id: issue.node_id,
      });
      await reply(github, owner, repo, issue.number, "Pinned issue.");
      return true;
    }

    case "unpin": {
      if (isPr) throw new Error("`/unpin` can only be used on issues.");
      await github.graphql(`mutation($id: ID!) { unpinIssue(input: { issueId: $id }) { issue { number } } }`, {
        id: issue.node_id,
      });
      await reply(github, owner, repo, issue.number, "Unpinned issue.");
      return true;
    }

    case "retitle": {
      const newTitle = parsed.rawArgs.trim();
      if (!newTitle) throw new Error("Usage: `/retitle <new title>`");
      if (newTitle.length > 256) throw new Error("Title must be 256 characters or fewer.");
      const oldTitle = issue.title;
      await github.rest.issues.update({ owner, repo, issue_number: issue.number, title: newTitle });
      await reply(github, owner, repo, issue.number, `Retitled from \`${oldTitle}\` to \`${newTitle}\`.`);
      return true;
    }

    case "ready": {
      const pr = await requirePr();
      if (pr.state !== "open") throw new Error("Pull request must be open to mark ready for review.");
      if (!pr.draft) {
        await reply(github, owner, repo, issue.number, "Pull request is already ready for review.");
        return true;
      }
      await github.graphql(
        `mutation($id: ID!) { markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`,
        { id: pr.node_id }
      );
      await reply(github, owner, repo, issue.number, "Marked pull request ready for review.");
      return true;
    }

    case "draft": {
      const pr = await requirePr();
      if (pr.state !== "open") throw new Error("Pull request must be open to convert to draft.");
      if (pr.draft) {
        await reply(github, owner, repo, issue.number, "Pull request is already a draft.");
        return true;
      }
      await github.graphql(
        `mutation($id: ID!) { convertPullRequestToDraft(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`,
        { id: pr.node_id }
      );
      await reply(github, owner, repo, issue.number, "Converted pull request to draft.");
      return true;
    }

    case "update-branch": {
      const pr = await requirePr();
      if (pr.state !== "open") throw new Error("Pull request must be open to update its branch.");
      await github.rest.pulls.updateBranch({
        owner,
        repo,
        pull_number: issue.number,
        expected_head_sha: pr.head.sha,
      });
      await reply(github, owner, repo, issue.number, `Updating branch \`${pr.head.ref}\` with latest \`${pr.base.ref}\`.`);
      return true;
    }

    case "automerge": {
      const pr = await requirePr();
      if (pr.state !== "open") throw new Error("Pull request must be open to change auto-merge.");
      const arg = (parsed.args[0] || "").toLowerCase();

      if (arg === "off" || arg === "disable" || arg === "cancel") {
        if (!pr.auto_merge) {
          await reply(github, owner, repo, issue.number, "Auto-merge is already disabled.");
          return true;
        }
        await github.graphql(
          `mutation($id: ID!) { disablePullRequestAutoMerge(input: { pullRequestId: $id }) { pullRequest { number } } }`,
          { id: pr.node_id }
        );
        await reply(github, owner, repo, issue.number, "Disabled auto-merge.");
        return true;
      }

      if (pr.draft) throw new Error("Cannot enable auto-merge on a draft PR. Run `/ready` first.");
      const { data: repoData } = await github.rest.repos.get({ owner, repo });
      if (!repoData.allow_auto_merge) {
        throw new Error(
          "Auto-merge is disabled in repository settings. Enable **Allow auto-merge** under Settings -> General -> Pull Requests first."
        );
      }

      const allowed = {
        squash: repoData.allow_squash_merge,
        merge: repoData.allow_merge_commit,
        rebase: repoData.allow_rebase_merge,
      };
      let method = arg && MERGE_METHODS.has(arg) ? arg : null;
      if (arg && !method) {
        throw new Error("Usage: `/automerge [squash|merge|rebase|off]`");
      }
      if (method) {
        if (!allowed[method]) throw new Error(`Merge method \`${method}\` is disabled in repository settings.`);
      } else {
        method = ["squash", "merge", "rebase"].find((m) => allowed[m]);
        if (!method) throw new Error("No merge method is enabled in repository settings.");
      }

      await github.graphql(
        `mutation($id: ID!, $method: PullRequestMergeMethod!) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $method }) { pullRequest { number } } }`,
        { id: pr.node_id, method: method.toUpperCase() }
      );
      await reply(github, owner, repo, issue.number, `Enabled auto-merge via \`${method}\`.`);
      return true;
    }

    case "merge": {
      const pr = await requirePr();
      if (pr.state !== "open") throw new Error("Pull request is not open.");
      if (pr.draft) throw new Error("Cannot merge a draft pull request. Run `/ready` first.");
      if (pr.mergeable === false) {
        throw new Error("Pull request has merge conflicts and cannot be merged.");
      }

      const lowerArgs = parsed.args.map((a) => a.toLowerCase());
      const force = lowerArgs.includes("force") || lowerArgs.includes("--force");
      const requestedMethod = lowerArgs.find((a) => MERGE_METHODS.has(a));

      const { data: repoData } = await github.rest.repos.get({ owner, repo });
      const allowed = {
        squash: repoData.allow_squash_merge,
        merge: repoData.allow_merge_commit,
        rebase: repoData.allow_rebase_merge,
      };

      let method = requestedMethod;
      if (method) {
        if (!allowed[method]) {
          throw new Error(`Merge method \`${method}\` is disabled in repository settings.`);
        }
      } else {
        method = ["squash", "merge", "rebase"].find((m) => allowed[m]);
        if (!method) throw new Error("No merge method is enabled in repository settings.");
      }

      if (!force) {
        const [{ data: checksData }, { data: statusData }] = await Promise.all([
          github.rest.checks.listForRef({ owner, repo, ref: pr.head.sha, per_page: 100 }),
          github.rest.repos.getCombinedStatusForRef({ owner, repo, ref: pr.head.sha }),
        ]);
        const runIdMarker = context.runId ? `/runs/${context.runId}/` : "";
        const blockingChecks = (checksData.check_runs || []).filter((c) => {
          if (runIdMarker && c.details_url && c.details_url.includes(runIdMarker)) return false;
          if (c.status !== "completed") return true;
          return !["success", "neutral", "skipped"].includes(c.conclusion);
        });
        const badStatuses = (statusData.statuses || []).filter((s) => s.state !== "success");
        if (blockingChecks.length > 0 || badStatuses.length > 0) {
          const items = [
            ...blockingChecks.map((c) => `\`${c.name}\` (${c.status === "completed" ? c.conclusion : c.status})`),
            ...badStatuses.map((s) => `\`${s.context}\` (${s.state})`),
          ].slice(0, 10);
          throw new Error(
            `Blocking checks on \`${pr.head.sha.slice(0, 7)}\`: ${items.join(", ")}. Re-run with \`/merge ${method} force\` to override if branch rules allow.`
          );
        }
      }

      const { data: result } = await github.rest.pulls.merge({
        owner,
        repo,
        pull_number: issue.number,
        sha: pr.head.sha,
        merge_method: method,
      });
      await reply(
        github,
        owner,
        repo,
        issue.number,
        `Merged pull request via \`${method}\` (\`${(result.sha || "").slice(0, 7)}\`).`
      );
      return true;
    }

    case "rerun": {
      const modeArg = (parsed.args[0] || "failed").toLowerCase();
      const rerunAll = modeArg === "all";
      const filterText = !rerunAll && modeArg !== "failed" ? parsed.args.join(" ").toLowerCase() : "";

      let runs = [];
      let scopeLabel = "";
      if (isPr) {
        const pr = await requirePr();
        scopeLabel = `PR #${pr.number} (\`${pr.head.sha.slice(0, 7)}\`)`;
        const { data } = await github.rest.actions.listWorkflowRunsForRepo({
          owner,
          repo,
          head_sha: pr.head.sha,
          per_page: 50,
        });
        runs = data.workflow_runs || [];
      } else {
        const { data: repoData } = await github.rest.repos.get({ owner, repo });
        scopeLabel = `default branch \`${repoData.default_branch}\``;
        const { data } = await github.rest.actions.listWorkflowRunsForRepo({
          owner,
          repo,
          branch: repoData.default_branch,
          per_page: 50,
        });
        runs = data.workflow_runs || [];
      }

      const latestByWorkflow = new Map();
      for (const run of runs) {
        if (run.id === context.runId) continue;
        if (!latestByWorkflow.has(run.workflow_id)) {
          latestByWorkflow.set(run.workflow_id, run);
        }
      }

      const candidates = [...latestByWorkflow.values()].filter((run) => {
        if (run.status !== "completed") return false;
        if (filterText) {
          const hay = `${run.name || ""} ${run.path || ""}`.toLowerCase();
          if (!hay.includes(filterText)) return false;
        }
        return rerunAll || FAIL_CONCLUSIONS.has(run.conclusion);
      });

      if (candidates.length === 0) {
        await reply(
          github,
          owner,
          repo,
          issue.number,
          `No matching ${rerunAll ? "completed" : "failed"} workflow runs found for ${scopeLabel}.`
        );
        return true;
      }

      const triggered = [];
      for (const run of candidates) {
        if (rerunAll) {
          await github.rest.actions.reRunWorkflow({ owner, repo, run_id: run.id });
        } else {
          await github.rest.actions.reRunWorkflowFailedJobs({ owner, repo, run_id: run.id });
        }
        triggered.push(`- [${run.name} #${run.run_number}](${run.html_url}) (\`${run.conclusion}\`)`);
      }

      await reply(
        github,
        owner,
        repo,
        issue.number,
        `Triggered rerun (${rerunAll ? "all jobs" : "failed jobs"}) for ${scopeLabel}:\n${triggered.join("\n")}`
      );
      return true;
    }

    case "cancel": {
      const filterText = parsed.args.join(" ").toLowerCase();
      let runs = [];
      let scopeLabel = "";
      if (isPr) {
        const pr = await requirePr();
        scopeLabel = `PR #${pr.number} (\`${pr.head.sha.slice(0, 7)}\`)`;
        const { data } = await github.rest.actions.listWorkflowRunsForRepo({
          owner,
          repo,
          head_sha: pr.head.sha,
          per_page: 50,
        });
        runs = data.workflow_runs || [];
      } else {
        const { data: repoData } = await github.rest.repos.get({ owner, repo });
        scopeLabel = `default branch \`${repoData.default_branch}\``;
        const { data } = await github.rest.actions.listWorkflowRunsForRepo({
          owner,
          repo,
          branch: repoData.default_branch,
          per_page: 50,
        });
        runs = data.workflow_runs || [];
      }

      const active = runs.filter((run) => {
        if (run.id === context.runId) return false;
        if (!ACTIVE_RUN_STATUSES.has(run.status)) return false;
        if (filterText) {
          const hay = `${run.name || ""} ${run.path || ""}`.toLowerCase();
          if (!hay.includes(filterText)) return false;
        }
        return true;
      });

      if (active.length === 0) {
        await reply(github, owner, repo, issue.number, `No active workflow runs found to cancel for ${scopeLabel}.`);
        return true;
      }

      const cancelled = [];
      for (const run of active) {
        await github.rest.actions.cancelWorkflowRun({ owner, repo, run_id: run.id });
        cancelled.push(`- [${run.name} #${run.run_number}](${run.html_url}) (\`${run.status}\`)`);
      }
      await reply(github, owner, repo, issue.number, `Cancelled active workflow run(s) for ${scopeLabel}:\n${cancelled.join("\n")}`);
      return true;
    }

    case "run":
    case "rc":
    case "release":
    case "build":
    case "test-cycle": {
      const { data: repoData } = await github.rest.repos.get({ owner, repo });
      const catalog = await fetchWorkflowCatalog(github, owner, repo, repoData.default_branch);
      const selected = selectWorkflowForCommand(parsed.command, parsed.args, catalog);
      if (!selected.workflow) {
        const available = catalog.filter((w) => w.hasDispatch).map((w) => `\`${w.file}\``);
        const hint =
          available.length > 0
            ? `Available dispatchable workflows: ${available.join(", ")}.`
            : "This repository has no active workflows with a `workflow_dispatch` trigger.";
        if (parsed.command === "run" && !selected.requested) {
          throw new Error(`Usage: \`/run <workflow> [key=value...]\`. ${hint}`);
        }
        throw new Error(
          `No matching dispatchable workflow found for \`/${parsed.command}${selected.requested ? ` ${selected.requested}` : ""}\`. ${hint}`
        );
      }

      const effectiveArgs = selected.consumedPositional ? parsed.args.slice(1) : parsed.args;
      const resolved = resolveDispatchInputs(
        parsed.command,
        effectiveArgs,
        selected.workflow.inputs,
        selected.workflow.file
      );
      if (resolved.error) {
        throw new Error(resolved.error);
      }

      let ref = resolved.refOverride || repoData.default_branch;
      if (!resolved.refOverride && parsed.command === "build" && isPr) {
        const pr = await requirePr();
        if (pr.head.repo && pr.head.repo.full_name === `${owner}/${repo}`) {
          ref = pr.head.ref;
        }
      }

      await github.rest.actions.createWorkflowDispatch({
        owner,
        repo,
        workflow_id: selected.workflow.id,
        ref,
        inputs: resolved.inputs,
      });

      const inputPairs = Object.entries(resolved.inputs).map(([k, v]) => `\`${k}=${v}\``);
      const actionsUrl = `https://github.com/${owner}/${repo}/actions/workflows/${selected.workflow.file}`;
      await reply(
        github,
        owner,
        repo,
        issue.number,
        `Dispatched [\`${selected.workflow.file}\`](${actionsUrl}) on ref \`${ref}\`${
          inputPairs.length > 0 ? ` with ${inputPairs.join(", ")}` : ""
        }.`
      );
      return true;
    }

    case "review": {
      const pr = await requirePr();
      const files = await github.paginate(github.rest.pulls.listFiles, {
        owner,
        repo,
        pull_number: issue.number,
        per_page: 100,
      });
      const analysis = analyzeDiffForReview(files.slice(0, 100));
      const lines = [
        `### Automated Review: PR #${pr.number}`,
        "",
        `Inspected **${analysis.stats.files}** file(s) (**+${analysis.stats.additions} / -${analysis.stats.deletions}**).`,
      ];

      if (analysis.findings.length === 0) {
        lines.push("", "**Findings:** None detected in added diff lines.");
      } else {
        lines.push("", `**Findings (${analysis.totalFindings}):**`);
        for (const f of analysis.findings) {
          lines.push(`- **[${f.severity.toUpperCase()}]** \`${f.file}:${f.line}\` — ${f.message}`);
        }
        if (analysis.totalFindings > analysis.findings.length) {
          lines.push(`- _(${analysis.totalFindings - analysis.findings.length} additional finding(s) omitted)_`);
        }
      }

      if (analysis.riskFlags.length > 0) {
        lines.push("", "**Risk & Coverage Signals:**", ...analysis.riskFlags.map((flag) => `- ${flag}`));
      }

      await reply(github, owner, repo, issue.number, lines.join("\n"));
      return true;
    }

    default:
      return false;
  }
}

async function main({ github, context, core, mode }) {
  const comment = context.payload && context.payload.comment;
  const issue = context.payload && context.payload.issue;
  if (!comment || !issue) {
    core.info("No comment/issue payload; exiting.");
    return;
  }
  if (comment.user && comment.user.type === "Bot") {
    core.info("Ignoring bot comment.");
    return;
  }

  const parsed = parseCommandLine(comment.body || "");
  if (!parsed) {
    core.info("Comment does not start with a recognized slash command; exiting.");
    return;
  }

  if (mode === "public" && !PUBLIC_COMMANDS.has(parsed.command)) {
    core.info(`Skipping non-public command /${parsed.command} in public mode.`);
    return;
  }
  if (mode === "maintainer" && !MAINTAINER_COMMANDS.has(parsed.command)) {
    core.info(`Skipping non-maintainer command /${parsed.command} in maintainer mode.`);
    return;
  }

  const { owner, repo } = context.repo;
  await addReaction(github, owner, repo, comment.id, "eyes");

  try {
    const ok =
      mode === "public"
        ? await handlePublicCommand({ github, context, owner, repo, issue, parsed })
        : await handleMaintainerCommand({ github, context, owner, repo, issue, comment, parsed });

    if (ok) {
      await addReaction(github, owner, repo, comment.id, "rocket");
    }
  } catch (err) {
    const message = err && err.message ? err.message : String(err);
    await addReaction(github, owner, repo, comment.id, "confused");
    await reply(github, owner, repo, issue.number, `Command \`/${parsed.command}\` failed: ${message}`);
    core.setFailed(message);
  }
}

/* EXPORTS_START */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    PUBLIC_COMMANDS,
    MAINTAINER_COMMANDS,
    NEEDS_LOGS_MARKER,
    tokenizeLine,
    parseCommandLine,
    parseLabelArgs,
    parseDuplicateRef,
    parseWorkflowDispatchInputs,
    resolveDispatchInputs,
    selectWorkflowForCommand,
    analyzeDiffForReview,
    summarizePrData,
    summarizeIssueData,
    formatPrStatusReport,
    main,
  };
}
/* EXPORTS_END */
