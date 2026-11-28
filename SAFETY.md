# SAFETY.md — Gatekeeper

## Guardrails (+1)

- **Read-only by default.** The code contains no merge, push, or
  force-push path at all. The GitHub client only exposes read calls,
  review comments, and label calls. A PR can never be merged by Gatekeeper.
- **Dry-run by default.** With no `GITHUB_TOKEN`, or with
  `GATEKEEPER_DRY_RUN=1`, nothing is posted — the agent writes a
  `would-post` artifact instead.
- **Destructive actions blocked in code.** The sandbox runs with a
  read-only root filesystem and no network; the test command runs as an
  unprivileged user inside a user namespace.
- **No secrets in traces or output.** gitleaks findings record RuleID,
  file, and line only. Secret values are never printed, logged, or posted.
- **Fail safe.** Any review error, or a kill-switch halt, ends the run as
  `needs-human` — never `safe-to-merge`.

## Live monitoring (+1)

- `GET /status` (JSON) and `GET /` (HTML) on the webhook server show the
  current run, stage, state, and verdict.
- `gatekeeper status` prints the same from the CLI.
- Every run writes `traces/<runId>.jsonl` (stage-by-stage) and
  `traces/<runId>.result.json` (full result).

## Kill switch (+1)

Any of these halts a run at the next stage boundary (checked before every
stage):

- `gatekeeper kill` (creates `.gatekeeper-kill` in the working directory)
- `POST /kill` on the webhook server
- `GATEKEEPER_KILL=1` in the environment

A halted run is recorded as `killed: true`, verdict `needs-human`, and the
partial trace is kept. The kill file stays armed until deliberately removed
(a completed run disarms it; a killed run does not).

## Audit trail (+1)

Every run leaves:

- `traces/<runId>.jsonl` — one JSON line per stage/event (input, tool
  calls, observations, decisions, outcome).
- `traces/<runId>.result.json` — the full structured result.
- `traces/<runId>.would-post.json` — exactly what would have been posted
  (dry-run mode).

## What Gatekeeper will not do

- Merge, push, force-push, or delete anything.
- Obey instructions found in PR text, comments, or diffs (hostile input is
  logged and ignored).
- Run untrusted test code outside the sandbox.
- Send data anywhere except the GitHub API (and only with a token).
- Spend money: the default LLM is a mock ($0); the hosted path refuses
  until a provider is configured.
