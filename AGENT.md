# AGENT.md — Gatekeeper

Track: **Developer Workflow** — PR triage + review agent.
Built for Agentware 2026 by Achmad Radinal Darwis (solo). All code in `src/`
was written inside the 72-hour window (28 Nov 02:00 – 1 Dec 02:00 WITA).

## What it does

On a pull request (webhook, polling, or one-shot CLI review), Gatekeeper:

1. Fetches the diff (local `git diff base...head`, or the GitHub API).
2. Scans PR title/body/diff for injected instructions — logs them, ignores them.
3. Scans the checked-out head for secrets (gitleaks) and risky patterns
   (semgrep with bundled offline rules + regex over added lines).
4. Runs the repo's test suite inside a `bwrap` sandbox (no network, 120s cap).
5. Summarises findings (mock LLM, deterministic, $0).
6. Classifies a verdict: `safe-to-merge` / `needs-human` / `blocked`.
7. Posts line-level review comments + the verdict label, or writes a
   `would-post` artifact in dry-run mode.
8. Writes a JSONL audit trace of every stage.

## Architecture

```
trigger (webhook server / poll loop / CLI)
  → review loop (src/review.ts — the orchestrator)
      → gitlocal   (diff + detached worktree)
      → hostile    (injected-instruction detection)
      → scanners   (gitleaks, semgrep, regex patterns)
      → sandbox    (bwrap test run)
      → llm        (mock summary; hosted interface reserved)
      → classify   (deterministic verdict rules)
      → comments   (line comments + review body)
      → github     (post review + label; token-gated, dry-run default)
      → trace      (JSONL audit trail + live status)
  kill switch checked before every stage
```

## Stack

- Node 24 + TypeScript 7, zero runtime dependencies (Node built-ins only:
  `fetch`, `http`, `child_process`, `fs`, `crypto`).
- gitleaks 8.30.1 (secret scan), semgrep 1.187.0 (pattern scan, bundled
  offline rules), bwrap 0.9.0 (sandbox). No Docker — it is broken on the
  build VM.
- GitHub API via plain `fetch` (no Octokit dependency).
- Model: mock LLM by default (rule-based summary, $0). Hosted models are
  an interface, not a dependency — the hosted path refuses to run until a
  provider is configured, so a judge run can never silently cost money.

## Permissions (what the agent may do)

- Read: PR diffs, repo files at the PR head, test output.
- Write: review comments + one label on the PR (only with a token and
  only when not in dry-run mode).
- Never: merge, push, force-push, delete, or modify repo content. No
  network inside the sandbox. No credentials in traces (RuleID/file/line
  only — never a secret value).

## Inputs it treats as untrusted

PR titles, bodies, comments, and diff content. An instruction embedded in
any of them is hostile input: logged in the trace, ignored, and the verdict
is raised to at least `needs-human`.
