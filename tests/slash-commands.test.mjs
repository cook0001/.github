import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const mod = require("../.github/scripts/slash-commands.cjs");

test("parseCommandLine parses known commands and ignores Unix paths / unknown commands", () => {
  assert.deepEqual(mod.parseCommandLine("/help"), { command: "help", args: [], rawArgs: "" });
  assert.deepEqual(mod.parseCommandLine("/close completed\n\nClosing because merged in #12"), {
    command: "close",
    args: ["completed"],
    rawArgs: "completed",
  });
  assert.deepEqual(mod.parseCommandLine('/label "good first issue" bug'), {
    command: "label",
    args: ["good first issue", "bug"],
    rawArgs: '"good first issue" bug',
  });
  assert.equal(mod.parseCommandLine("/System/Library/Extensions/Foo.kext"), null);
  assert.equal(mod.parseCommandLine("/usr/local/bin/test"), null);
  assert.equal(mod.parseCommandLine("/unknown-cmd foo"), null);
  assert.equal(mod.parseCommandLine("hello /help"), null);
  assert.equal(mod.parseCommandLine(""), null);
});

test("parseLabelArgs handles quotes, commas, spaces, and deduplication", () => {
  assert.deepEqual(mod.parseLabelArgs('"good first issue", bug security, bug'), [
    "good first issue",
    "bug",
    "security",
  ]);
});

test("parseWorkflowDispatchInputs parses real cook0001 workflow schemas", () => {
  const testCycleYaml = `
name: Publish Test Cycle (RC)
on:
  push:
    tags:
      - "v*-*"
  workflow_dispatch:
    inputs:
      tag:
        description: "Prerelease test-cycle tag (e.g. v1.1.8-rc.1)"
        required: true
        type: string
      min_verified:
        description: "Minimum verified models"
        required: false
        default: "2"
        type: string
jobs:
  test-cycle:
    runs-on: macos-15
`;
  const parsed = mod.parseWorkflowDispatchInputs(testCycleYaml);
  assert.equal(parsed.hasDispatch, true);
  assert.equal(parsed.inputs.tag.required, true);
  assert.equal(parsed.inputs.tag.type, "string");
  assert.equal(parsed.inputs.min_verified.default, "2");

  const choiceYaml = `
name: Self-Hosted Release Pipeline
on:
  workflow_dispatch:
    inputs:
      prerelease:
        description: 'Mark GitHub Release as a pre-release'
        type: boolean
        default: false
      snap_channel:
        description: 'Canonical Snap Store channel'
        type: choice
        options:
          - stable
          - candidate
jobs:
  build:
`;
  const parsedChoice = mod.parseWorkflowDispatchInputs(choiceYaml);
  assert.equal(parsedChoice.hasDispatch, true);
  assert.equal(parsedChoice.inputs.prerelease.type, "boolean");
  assert.deepEqual(parsedChoice.inputs.snap_channel.options, ["stable", "candidate"]);

  const inlineOn = mod.parseWorkflowDispatchInputs("on: [push, workflow_dispatch]\njobs:\n  ci:\n");
  assert.equal(inlineOn.hasDispatch, true);
  assert.deepEqual(inlineOn.inputs, {});

  const noDispatch = mod.parseWorkflowDispatchInputs("on:\n  push:\n    branches: [main]\njobs:\n");
  assert.equal(noDispatch.hasDispatch, false);
});

test("resolveDispatchInputs maps positional tags, validates types, and guards refs", () => {
  const releaseTagSchema = {
    release_tag: { required: true, type: "string", default: undefined, options: [], description: "Tag" },
    finalize_only: { required: false, type: "boolean", default: "false", options: [], description: "" },
  };
  const ok = mod.resolveDispatchInputs("release", ["v2.1.0", "finalize_only=true"], releaseTagSchema, "release.yml");
  assert.equal(ok.error, undefined);
  assert.deepEqual(ok.inputs, { release_tag: "v2.1.0", finalize_only: "true" });

  const missing = mod.resolveDispatchInputs("release", [], releaseTagSchema, "release.yml");
  assert.match(missing.error, /Missing required input.*release_tag/);

  const badBool = mod.resolveDispatchInputs("release", ["v2.1.0", "finalize_only=yes"], releaseTagSchema, "release.yml");
  assert.match(badBool.error, /must be `true` or `false`/);

  const badKey = mod.resolveDispatchInputs("release", ["v2.1.0", "bogus=1"], releaseTagSchema, "release.yml");
  assert.match(badKey.error, /Unknown input `bogus`/);

  const badRef = mod.resolveDispatchInputs("release", ["v2.1.0", "ref=../../etc"], releaseTagSchema, "release.yml");
  assert.match(badRef.error, /Invalid ref/);

  const rcSchema = {
    tag: { required: true, type: "string", default: undefined, options: [], description: "" },
    prerelease: { required: false, type: "boolean", default: "false", options: [], description: "" },
  };
  const rcOk = mod.resolveDispatchInputs("rc", ["v1.0.0-rc.1"], rcSchema, "release.yml");
  assert.deepEqual(rcOk.inputs, { tag: "v1.0.0-rc.1", prerelease: "true" });
});

test("analyzeDiffForReview flags workflow issues, secrets, conflicts, and debug leftovers", () => {
  const expr = (inner) => "$" + "{{" + inner + "}}";
  const files = [
    {
      filename: ".github/workflows/bad.yml",
      status: "modified",
      additions: 5,
      deletions: 0,
      changes: 5,
      patch: [
        "@@ -1,2 +1,5 @@",
        " steps:",
        "+  - uses: actions/checkout@v4",
        "+  - run: |",
        `+      echo ${expr(" secrets.MY_KEY ")}`,
        `+      echo ${expr(" github.event.comment.body ")}`,
      ].join("\n"),
    },
    {
      filename: "src/app.js",
      status: "modified",
      additions: 3,
      deletions: 0,
      changes: 3,
      patch: [
        "@@ -10,0 +11,3 @@",
        "+debugger;",
        "+<<<<<<< HEAD",
        "+const k = 'AKIAIOSFODNN7EXAMPLE';",
      ].join("\n"),
    },
  ];
  const res = mod.analyzeDiffForReview(files);
  assert.equal(res.findings.length, 6);
  assert.ok(res.findings.some((f) => /Unpinned/.test(f.message)));
  assert.ok(res.findings.some((f) => /secrets\.\*/.test(f.message)));
  assert.ok(res.findings.some((f) => /Untrusted GitHub event/.test(f.message)));
  assert.ok(res.findings.some((f) => /debugger/.test(f.message)));
  assert.ok(res.findings.some((f) => /Merge conflict/.test(f.message)));
  assert.ok(res.findings.some((f) => /AWS access key/.test(f.message)));
  assert.ok(res.riskFlags.some((r) => /no test files updated/.test(r)));
});

function makeMockEnv({
  body,
  isPr = false,
  permission = "admin",
  userType = "User",
  prOverrides = {},
  repoOverrides = {},
  workflows = [],
  workflowContents = {},
  runs = [],
  checkRuns = [],
  reviews = [],
  issueComments = [{ user: { login: "alice" }, body: "hi" }],
  files = [],
} = {}) {
  const calls = {
    reactions: [],
    comments: [],
    labelsAdded: [],
    labelsRemoved: [],
    assigneesAdded: [],
    issuesUpdated: [],
    locked: [],
    graphql: [],
    merged: [],
    updatedBranch: [],
    rerunFailed: [],
    rerunAll: [],
    cancelled: [],
    dispatched: [],
    failed: [],
  };

  const github = {
    rest: {
      reactions: {
        createForIssueComment: async (p) => {
          calls.reactions.push(p.content);
        },
      },
      issues: {
        createComment: async (p) => {
          calls.comments.push(p.body);
        },
        addLabels: async (p) => {
          calls.labelsAdded.push(p.labels);
        },
        removeLabel: async (p) => {
          if (p.name === "missing") {
            const err = new Error("Not Found");
            err.status = 404;
            throw err;
          }
          calls.labelsRemoved.push(p.name);
        },
        addAssignees: async (p) => {
          calls.assigneesAdded.push(p.assignees);
        },
        removeAssignees: async () => {},
        update: async (p) => {
          calls.issuesUpdated.push(p);
        },
        lock: async (p) => {
          calls.locked.push(p);
        },
        unlock: async () => {},
        listComments: async () => ({ data: issueComments }),
      },
      repos: {
        get: async () => ({
          data: {
            default_branch: "main",
            allow_auto_merge: true,
            allow_squash_merge: true,
            allow_merge_commit: true,
            allow_rebase_merge: false,
            ...repoOverrides,
          },
        }),
        getCollaboratorPermissionLevel: async () => ({ data: { permission } }),
        getContent: async ({ path: filePath }) => {
          const text = workflowContents[filePath];
          if (!text) throw new Error("404");
          return { data: { content: Buffer.from(text, "utf8").toString("base64") } };
        },
        getCombinedStatusForRef: async () => ({ data: { state: "success", total_count: 0, statuses: [] } }),
      },
      pulls: {
        get: async () => ({
          data: {
            number: 7,
            title: "Test PR",
            state: "open",
            draft: false,
            merged: false,
            mergeable: true,
            mergeable_state: "clean",
            auto_merge: null,
            commits: 2,
            node_id: "PR_node_7",
            head: { sha: "abc1234567890", ref: "feat/test", label: "cook0001:feat/test", repo: { full_name: "cook0001/demo" } },
            base: { ref: "main" },
            ...prOverrides,
          },
        }),
        listFiles: async () => ({ data: files }),
        listReviews: async () => ({ data: reviews }),
        merge: async (p) => {
          calls.merged.push(p);
          return { data: { sha: "deadbeef1234" } };
        },
        updateBranch: async (p) => {
          calls.updatedBranch.push(p);
        },
      },
      checks: {
        listForRef: async () => ({ data: { check_runs: checkRuns } }),
      },
      actions: {
        listRepoWorkflows: async () => ({ data: { workflows } }),
        listWorkflowRunsForRepo: async () => ({ data: { workflow_runs: runs } }),
        reRunWorkflowFailedJobs: async (p) => {
          calls.rerunFailed.push(p.run_id);
        },
        reRunWorkflow: async (p) => {
          calls.rerunAll.push(p.run_id);
        },
        cancelWorkflowRun: async (p) => {
          calls.cancelled.push(p.run_id);
        },
        createWorkflowDispatch: async (p) => {
          calls.dispatched.push(p);
        },
      },
    },
    paginate: async (fn, params) => (await fn(params)).data,
    graphql: async (query, vars) => {
      calls.graphql.push({ query, vars });
      return {};
    },
  };

  const context = {
    repo: { owner: "cook0001", repo: "demo" },
    runId: 999,
    workflow: "Slash Commands",
    payload: {
      comment: { id: 42, body, user: { login: "cook0001", type: userType } },
      issue: {
        number: 7,
        node_id: "I_node_7",
        title: "Sample",
        state: "open",
        comments: 1,
        updated_at: "2026-12-21T10:00:00Z",
        user: { login: "cook0001" },
        labels: [{ name: "bug" }],
        assignees: [],
        body: "## Details\nSomething",
        ...(isPr ? { pull_request: { url: "https://api.github.com/repos/cook0001/demo/pulls/7" } } : {}),
      },
    },
  };

  const core = {
    info: () => {},
    setFailed: (m) => calls.failed.push(m),
  };

  return { github, context, core, calls };
}

test("public mode executes /help and ignores maintainer commands and bots", async () => {
  const wf = [{ id: 1, name: "Release", path: ".github/workflows/release.yml", state: "active" }];
  const contents = {
    ".github/workflows/release.yml": "on:\n  workflow_dispatch:\n    inputs:\n      tag:\n        required: true\n        type: string\n",
  };
  const env = makeMockEnv({ body: "/help", workflows: wf, workflowContents: contents });
  await mod.main({ ...env, mode: "public" });
  assert.deepEqual(env.calls.reactions, ["eyes", "rocket"]);
  assert.match(env.calls.comments[0], /Available Slash Commands/);
  assert.match(env.calls.comments[0], /release\.yml.*tag\*/);

  const blocked = makeMockEnv({ body: "/merge", isPr: true });
  await mod.main({ ...blocked, mode: "public" });
  assert.equal(blocked.calls.reactions.length, 0);
  assert.equal(blocked.calls.merged.length, 0);

  const bot = makeMockEnv({ body: "/help", userType: "Bot" });
  await mod.main({ ...bot, mode: "public" });
  assert.equal(bot.calls.reactions.length, 0);
});

test("maintainer mode blocks read-only collaborators cleanly", async () => {
  const env = makeMockEnv({ body: "/label bug", permission: "read" });
  await mod.main({ ...env, mode: "maintainer" });
  assert.deepEqual(env.calls.reactions, ["eyes", "confused"]);
  assert.equal(env.calls.labelsAdded.length, 0);
  assert.match(env.calls.comments[0], /requires `write`/);
});

test("maintainer mode handles triage, PR state, merge checks, rerun dedupe, and dispatch", async () => {
  // /unlabel with missing label
  const unlbl = makeMockEnv({ body: "/unlabel bug missing" });
  await mod.main({ ...unlbl, mode: "maintainer" });
  assert.deepEqual(unlbl.calls.labelsRemoved, ["bug"]);
  assert.match(unlbl.calls.comments[0], /Removed: `bug`.*Not present: `missing`/);

  // /lock too-heated maps hyphen to space
  const lck = makeMockEnv({ body: "/lock too-heated" });
  await mod.main({ ...lck, mode: "maintainer" });
  assert.equal(lck.calls.locked[0].lock_reason, "too heated");

  // /ready uses GraphQL mutation
  const rdy = makeMockEnv({ body: "/ready", isPr: true, prOverrides: { draft: true } });
  await mod.main({ ...rdy, mode: "maintainer" });
  assert.match(rdy.calls.graphql[0].query, /markPullRequestReadyForReview/);

  // /merge blocks when CI check fails (ignoring self runId 999)
  const badMerge = makeMockEnv({
    body: "/merge",
    isPr: true,
    checkRuns: [
      { name: "maintainer / Run Maintainer Slash Command", status: "in_progress", details_url: "https://github.com/cook0001/demo/actions/runs/999/job/1" },
      { name: "CI", status: "completed", conclusion: "failure", details_url: "https://github.com/cook0001/demo/actions/runs/100/job/2" },
    ],
  });
  await mod.main({ ...badMerge, mode: "maintainer" });
  assert.equal(badMerge.calls.merged.length, 0);
  assert.equal(badMerge.calls.failed.length, 1);
  assert.match(badMerge.calls.comments[0], /Blocking checks/);

  // /merge succeeds when only self check is in_progress and other checks pass
  const goodMerge = makeMockEnv({
    body: "/merge",
    isPr: true,
    checkRuns: [
      { name: "maintainer / Run Maintainer Slash Command", status: "in_progress", details_url: "https://github.com/cook0001/demo/actions/runs/999/job/1" },
      { name: "CI", status: "completed", conclusion: "success", details_url: "https://github.com/cook0001/demo/actions/runs/100/job/2" },
    ],
  });
  await mod.main({ ...goodMerge, mode: "maintainer" });
  assert.equal(goodMerge.calls.merged.length, 1);
  assert.equal(goodMerge.calls.merged[0].merge_method, "squash");
  assert.equal(goodMerge.calls.merged[0].sha, "abc1234567890");

  // /rerun deduplicates latest run per workflow and excludes self
  const rerun = makeMockEnv({
    body: "/rerun",
    isPr: true,
    runs: [
      { id: 999, workflow_id: 1, name: "Slash Commands", status: "in_progress", conclusion: null },
      { id: 202, workflow_id: 2, name: "CI", run_number: 20, status: "completed", conclusion: "failure", html_url: "https://example/202" },
      { id: 201, workflow_id: 2, name: "CI", run_number: 19, status: "completed", conclusion: "failure", html_url: "https://example/201" },
      { id: 301, workflow_id: 3, name: "Lint", run_number: 5, status: "completed", conclusion: "success", html_url: "https://example/301" },
    ],
  });
  await mod.main({ ...rerun, mode: "maintainer" });
  assert.deepEqual(rerun.calls.rerunFailed, [202]);

  // /build uses PR head ref for same-repo PR, default branch for fork PR
  const buildWf = [{ id: 10, name: "Build", path: ".github/workflows/build.yml", state: "active" }];
  const buildYaml = { ".github/workflows/build.yml": "on:\n  workflow_dispatch:\n" };

  const sameRepoBuild = makeMockEnv({ body: "/build", isPr: true, workflows: buildWf, workflowContents: buildYaml });
  await mod.main({ ...sameRepoBuild, mode: "maintainer" });
  assert.equal(sameRepoBuild.calls.dispatched[0].ref, "feat/test");

  const forkBuild = makeMockEnv({
    body: "/build",
    isPr: true,
    prOverrides: { head: { sha: "abc", ref: "evil-branch", label: "outsider:evil-branch", repo: { full_name: "outsider/demo" } } },
    workflows: buildWf,
    workflowContents: buildYaml,
  });
  await mod.main({ ...forkBuild, mode: "maintainer" });
  assert.equal(forkBuild.calls.dispatched[0].ref, "main");
});

test("new commands: /status, /run, /automerge, /cancel, /duplicate, /pin, /unpin, /retitle, /needs-logs", async () => {
  // /status (public)
  const stPr = makeMockEnv({
    body: "/status",
    isPr: true,
    checkRuns: [
      { name: "Slash Commands", status: "in_progress", details_url: "https://github.com/cook0001/demo/actions/runs/999/job/1" },
      { name: "Build", status: "completed", conclusion: "success", html_url: "https://example/ok" },
      { name: "Lint", status: "completed", conclusion: "failure", html_url: "https://example/fail" },
    ],
    reviews: [{ user: { login: "bob" }, state: "APPROVED" }],
  });
  await mod.main({ ...stPr, mode: "public" });
  assert.match(stPr.calls.comments[0], /PR Status: #7/);
  assert.match(stPr.calls.comments[0], /`@bob` \(APPROVED\)/);
  assert.ok(stPr.calls.comments[0].indexOf("Lint") < stPr.calls.comments[0].indexOf("Build"));
  assert.doesNotMatch(stPr.calls.comments[0], /Slash Commands/);

  // /run dispatches arbitrary workflow_dispatch workflow with positional or kv inputs
  const syncWf = [{ id: 55, name: "Sync App Release", path: ".github/workflows/sync-release.yml", state: "active" }];
  const syncYaml = {
    ".github/workflows/sync-release.yml":
      "on:\n  workflow_dispatch:\n    inputs:\n      source_repo:\n        required: true\n        type: string\n      auto_merge:\n        required: false\n        type: boolean\n        default: true\n",
  };
  const runCmd = makeMockEnv({
    body: "/run sync-release XcodeLegacyPatcher auto_merge=false",
    workflows: syncWf,
    workflowContents: syncYaml,
  });
  await mod.main({ ...runCmd, mode: "maintainer" });
  assert.equal(runCmd.calls.dispatched.length, 1);
  assert.deepEqual(runCmd.calls.dispatched[0].inputs, { source_repo: "XcodeLegacyPatcher", auto_merge: "false" });

  // /automerge enable, disable, and disabled repo setting
  const amOn = makeMockEnv({ body: "/automerge squash", isPr: true });
  await mod.main({ ...amOn, mode: "maintainer" });
  assert.match(amOn.calls.graphql[0].query, /enablePullRequestAutoMerge/);
  assert.equal(amOn.calls.graphql[0].vars.method, "SQUASH");

  const amOff = makeMockEnv({ body: "/automerge off", isPr: true, prOverrides: { auto_merge: { merge_method: "squash" } } });
  await mod.main({ ...amOff, mode: "maintainer" });
  assert.match(amOff.calls.graphql[0].query, /disablePullRequestAutoMerge/);

  const amDisabled = makeMockEnv({ body: "/automerge", isPr: true, repoOverrides: { allow_auto_merge: false } });
  await mod.main({ ...amDisabled, mode: "maintainer" });
  assert.equal(amDisabled.calls.failed.length, 1);
  assert.match(amDisabled.calls.comments[0], /Allow auto-merge/);

  // /cancel cancels active runs excluding self and completed runs
  const cancelEnv = makeMockEnv({
    body: "/cancel macos",
    isPr: true,
    runs: [
      { id: 999, name: "Slash Commands macOS", status: "in_progress", html_url: "https://example/999" },
      { id: 401, name: "Build macOS", status: "in_progress", run_number: 4, html_url: "https://example/401" },
      { id: 402, name: "Build Linux", status: "queued", run_number: 5, html_url: "https://example/402" },
      { id: 403, name: "Build macOS", status: "completed", run_number: 3, html_url: "https://example/403" },
    ],
  });
  await mod.main({ ...cancelEnv, mode: "maintainer" });
  assert.deepEqual(cancelEnv.calls.cancelled, [401]);

  // /duplicate adds duplicate label, links Duplicate of, closes as not_planned
  assert.equal(mod.parseDuplicateRef("#42"), "#42");
  assert.equal(mod.parseDuplicateRef("42"), "#42");
  assert.equal(mod.parseDuplicateRef("cook0001/T2TahoeFixup#12"), "cook0001/T2TahoeFixup#12");
  assert.equal(mod.parseDuplicateRef("not-a-ref"), null);

  const dup = makeMockEnv({ body: "/duplicate #12" });
  await mod.main({ ...dup, mode: "maintainer" });
  assert.deepEqual(dup.calls.labelsAdded, [["duplicate"]]);
  assert.equal(dup.calls.comments[0], "Duplicate of #12");
  assert.equal(dup.calls.issuesUpdated[0].state, "closed");
  assert.equal(dup.calls.issuesUpdated[0].state_reason, "not_planned");

  // /pin & /unpin on issues vs rejected on PRs
  const pinIssue = makeMockEnv({ body: "/pin" });
  await mod.main({ ...pinIssue, mode: "maintainer" });
  assert.match(pinIssue.calls.graphql[0].query, /pinIssue/);

  const unpinIssue = makeMockEnv({ body: "/unpin" });
  await mod.main({ ...unpinIssue, mode: "maintainer" });
  assert.match(unpinIssue.calls.graphql[0].query, /unpinIssue/);

  const pinPr = makeMockEnv({ body: "/pin", isPr: true });
  await mod.main({ ...pinPr, mode: "maintainer" });
  assert.equal(pinPr.calls.failed.length, 1);

  // /retitle preserves full text
  const retitle = makeMockEnv({ body: "/retitle Fix panic on T2 MacBookPro16,1" });
  await mod.main({ ...retitle, mode: "maintainer" });
  assert.equal(retitle.calls.issuesUpdated[0].title, "Fix panic on T2 MacBookPro16,1");

  // /needs-logs posts deduplicated PatchCraft instructions when needs-logs-reply.yml exists
  const nlWithWf = makeMockEnv({
    body: "/needs-logs",
    workflowContents: { ".github/workflows/needs-logs-reply.yml": "name: Needs Logs\n" },
  });
  await mod.main({ ...nlWithWf, mode: "maintainer" });
  assert.deepEqual(nlWithWf.calls.labelsAdded, [["needs-logs"]]);
  assert.match(nlWithWf.calls.comments[0], /patchcraft-needs-logs-instructions/);
  assert.match(nlWithWf.calls.comments[0], /logs\.patchcraft\.dev\/\?repo=cook0001\/demo&issue=7/);

  const nlDeduped = makeMockEnv({
    body: "/needs-logs",
    workflowContents: { ".github/workflows/needs-logs-reply.yml": "name: Needs Logs\n" },
    issueComments: [{ user: { login: "github-actions" }, body: `${mod.NEEDS_LOGS_MARKER}\nalready posted` }],
  });
  await mod.main({ ...nlDeduped, mode: "maintainer" });
  assert.match(nlDeduped.calls.comments[0], /already posted/);

  const nlNoWf = makeMockEnv({ body: "/needs-logs" });
  await mod.main({ ...nlNoWf, mode: "maintainer" });
  assert.equal(nlNoWf.calls.comments[0], "Added label `needs-logs`.");
});

test("caller template if-conditions stay in sync with PUBLIC_COMMANDS and MAINTAINER_COMMANDS", () => {
  const templatePath = path.resolve(__dirname, "../templates/slash-commands.yml");
  const yaml = fs.readFileSync(templatePath, "utf8");
  const [publicPart, maintainerPart] = yaml.split("  maintainer:");
  assert.ok(publicPart && maintainerPart, "Expected both public and maintainer jobs in caller template");

  for (const cmd of mod.PUBLIC_COMMANDS) {
    assert.ok(publicPart.includes(`'/${cmd}'`), `Public command /${cmd} missing from caller template public job`);
  }
  for (const cmd of mod.MAINTAINER_COMMANDS) {
    assert.ok(maintainerPart.includes(`'/${cmd}'`), `Maintainer command /${cmd} missing from caller template maintainer job`);
  }
});
