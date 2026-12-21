# Shared GitHub Slash Commands

Centralized reusable GitHub Actions workflows for PR and issue comment slash commands across `cook0001` repositories.

## Security Model

Permissions are split into two separate reusable workflows so non-maintainer comments never run with write tokens:

- **Public workflow** (`.github/workflows/slash-commands-public.yml`): read-only repo/PR/checks/statuses access plus `issues: write` for replies and reactions. Handles `/help`, `/summarize`, and `/status`.
- **Maintainer workflow** (`.github/workflows/slash-commands-maintainer.yml`): gated by `author_association` in the caller workflow and double-checked at runtime via `getCollaboratorPermissionLevel` (`write`, `maintain`, or `admin`).
- Bot accounts are ignored to prevent reply loops, and comments that do not start with a recognized slash command are skipped before starting a runner.

## Commands

### Anyone (Read-Only)

- `/help` — Lists available slash commands and all `workflow_dispatch` workflows in the current repository with their declared inputs.
- `/summarize` — Summarizes PR diff stats by directory, largest changed files, attention flags, and check status, or summarizes issue metadata and activity.
- `/status` — Shows a live table of check runs, review state, mergeability, and auto-merge state on PRs, or issue metadata and default-branch check health on issues.

### Maintainers Only

#### PR and CI Actions

- `/rerun [all|failed|<filter>]` — Reruns failed jobs (default) or all jobs for the PR head SHA (or default branch when invoked on an issue). Optional substring filter targets matching workflows.
- `/cancel [filter]` — Cancels queued or in-progress workflow runs on the PR head SHA (or default branch on issues).
- `/update-branch` — Updates the PR branch with the latest base branch.
- `/merge [squash|merge|rebase] [force]` — Merges an open, non-draft PR using a repo-allowed merge method, pinning `head.sha` and verifying checks unless `force` is passed.
- `/automerge [squash|merge|rebase|off]` — Enables or disables GitHub's native auto-merge on a PR.
- `/ready` — Converts a draft PR to ready for review.
- `/draft` — Converts an open PR to draft.

#### Issue and PR Triage

- `/label <label1> ["multi word label" ...]` — Adds labels (supports spaces, quotes, and commas).
- `/unlabel <label1> [...]` — Removes labels.
- `/needs-logs` — Applies `needs-logs` and, on repositories with `needs-logs-reply.yml`, posts the deduplicated PatchCraft encrypted diagnostic upload instructions directly.
- `/assign [@user1 ...]` — Assigns users (defaults to the commenter; supports `me`).
- `/unassign [@user1 ...]` — Removes assignees (defaults to the commenter).
- `/close [completed|not_planned]` — Closes an issue (with optional reason) or PR.
- `/reopen` — Reopens a closed issue or unmerged PR.
- `/duplicate #<number>` — Adds `duplicate`, links `Duplicate of #<number>`, and closes the issue as `not_planned` (or closes the PR).
- `/lock [off-topic|too-heated|resolved|spam]` — Locks the conversation.
- `/unlock` — Unlocks the conversation.
- `/pin` — Pins an issue.
- `/unpin` — Unpins an issue.
- `/retitle <new title>` — Updates the issue or PR title.

#### Workflows, Releases, and Test-Cycle Dispatch

- `/run <workflow> [key=value ...]` — Dispatches any `workflow_dispatch` workflow by filename, stem, or display name (e.g. `/run sync-release source_repo=XcodeLegacyPatcher`, `/run test-cycle-sync`, `/run audit`).
- `/test-cycle [tag] [key=value ...]` — Dispatches `test-cycle.yml`, mapping the tag to `tag`/`release_tag`/`tag_name` and validating all inputs against the workflow's `workflow_dispatch` schema.
- `/rc [tag] [key=value ...]` — Dispatches `test-cycle.yml` (or falls back to `release.yml`/`build.yml`, setting `prerelease=true` when declared).
- `/release [tag] [key=value ...]` — Dispatches `release.yml` (or `sync-release.yml` / `build-all.yml` / `build.yml`).
- `/build [workflow] [key=value ...]` — Dispatches the named workflow or the repo's primary build/CI workflow. On same-repo PRs, targets the PR head branch by default; on fork PRs or issues, targets the default branch.
- Pass `workflow=<file>` or `ref=<branch>` on any dispatch command to override defaults.

#### Automated Review

- `/review` — Inspects PR diff patches for workflow secret/injection issues, unpinned actions, secret literals, merge conflict markers, debug leftovers, and test-coverage or risk signals.

## Development

After editing `.github/scripts/slash-commands.cjs`, regenerate and verify the reusable workflows:

```bash
node scripts/build-workflows.mjs
node scripts/build-workflows.mjs --check
node --test tests/*.test.mjs
```
