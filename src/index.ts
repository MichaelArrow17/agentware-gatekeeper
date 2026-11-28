#!/usr/bin/env node
// Gatekeeper CLI.
//   gatekeeper review --local <repoPath> --base <ref> --head <ref> [--title ..] [--body ..] [--dry-run]
//   gatekeeper review --repo owner/name --pr <n> [--dry-run]
//   gatekeeper serve [--port 8787]
//   gatekeeper poll --repo owner/name [--interval 300]
//   gatekeeper status
//   gatekeeper kill
// Exit codes: 0 = review completed (verdict in output), 1 = usage/operator
// error, 2 = verdict blocked (only with --fail-on-blocked, for CI use).

import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getConfig } from './config.js';
import { armKill, disarmKill } from './killswitch.js';
import { runReview } from './review.js';
import { StatusStore } from './trace.js';
import { pollLoop, startServer } from './trigger.js';
import type { ReviewInput } from './types.js';

const WORKDIR = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function usage(): string {
  return `Gatekeeper — PR triage and review agent (Agentware 2026, Developer Workflow)

Usage:
  gatekeeper review --local <repoPath> --base <ref> --head <ref> [--title T] [--body B] [--dry-run] [--fail-on-blocked]
  gatekeeper review --repo owner/name --pr <n> [--dry-run] [--fail-on-blocked]
  gatekeeper serve [--port 8787]
  gatekeeper poll --repo owner/name [--interval 300]
  gatekeeper status
  gatekeeper kill

Notes:
  --local reviews a local repo (no GitHub token needed). --repo/--pr needs
  GITHUB_TOKEN and posts the review unless --dry-run is given.
  Default is dry-run when no token is set. Gatekeeper never merges, pushes,
  or force-pushes.`;
}

function parseFlags(argv: string[]): Record<string, string | boolean> {
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      flags[key] = next;
      i++;
    } else {
      flags[key] = true;
    }
  }
  return flags;
}

async function cmdReview(flags: Record<string, string | boolean>): Promise<number> {
  const config = getConfig(WORKDIR);
  const dryRun = flags['dry-run'] === true || config.dryRun || !config.token;
  const failOnBlocked = flags['fail-on-blocked'] === true;

  let input: ReviewInput;
  if (typeof flags.local === 'string') {
    const localPath = resolve(String(flags.local));
    if (!existsSync(join(localPath, '.git'))) {
      console.error(`Not a git repo: ${localPath}`);
      return 1;
    }
    const base = String(flags.base ?? 'main');
    const head = String(flags.head ?? '');
    if (!head) {
      console.error('Local mode needs --head <ref> (the PR branch).');
      return 1;
    }
    input = {
      repo: localPath,
      base,
      head,
      title: typeof flags.title === 'string' ? flags.title : undefined,
      body: typeof flags.body === 'string' ? flags.body : undefined,
      localPath,
      dryRun,
      token: config.token || undefined,
    };
  } else if (typeof flags.repo === 'string' && typeof flags.pr === 'string') {
    input = {
      repo: String(flags.repo),
      prNumber: parseInt(String(flags.pr), 10),
      base: '',
      head: '',
      dryRun,
      token: config.token || undefined,
    };
  } else {
    console.error(usage());
    return 1;
  }

  console.log(`Reviewing ${input.repo}${input.prNumber ? ` PR #${input.prNumber}` : ''} (${input.base}...${input.head || 'head'})`);
  console.log(`Mode: ${dryRun ? 'DRY-RUN (nothing will be posted)' : 'LIVE (will post review + label)'}`);
  const result = await runReview(input, { workdir: WORKDIR, tracesDir: config.tracesDir });
  console.log('');
  console.log(`Run: ${result.runId}`);
  console.log(`Verdict: ${result.verdict}`);
  for (const r of result.rationale) console.log(`  - ${r}`);
  console.log(`Findings: ${result.findings.length} (${result.findings.filter((f) => f.severity === 'critical' || f.severity === 'high').length} critical/high)`);
  console.log(`Line comments: ${result.comments.length}`);
  console.log(`Tests: ${result.tests.ran ? (result.tests.passed ? 'passed' : `FAILED (${result.tests.reason ?? ''})`) : 'no test suite'}`);
  console.log(`Hostile input: ${result.hostile.length} hit(s)`);
  console.log(`Posted: ${result.posted ? result.postTarget ?? 'yes' : `no — see traces/${result.runId}.would-post.json`}`);
  console.log(`Trace: traces/${result.runId}.jsonl`);
  if (result.killed) console.log('Note: run was halted by the kill switch.');
  // A killed run's kill file stays armed until deliberately disarmed; a
  // completed run disarms so the next run is not blocked by a stale flag.
  if (!result.killed) disarmKill(WORKDIR);
  return failOnBlocked && result.verdict === 'blocked' ? 2 : 0;
}

async function main(): Promise<number> {
  const [cmd, ...rest] = process.argv.slice(2);
  const flags = parseFlags(rest);
  const config = getConfig(WORKDIR);
  switch (cmd) {
    case 'review':
      return cmdReview(flags);
    case 'serve': {
      const port = parseInt(String(flags.port ?? config.port), 10) || config.port;
      startServer(port, WORKDIR);
      return 0;
    }
    case 'poll': {
      const repo = String(flags.repo ?? config.repo ?? '');
      if (!repo) {
        console.error('poll needs --repo owner/name (or GATEKEEPER_REPO in .env).');
        return 1;
      }
      const interval = (parseInt(String(flags.interval ?? '300'), 10) || 300) * 1000;
      await pollLoop(repo, interval, WORKDIR);
      return 0;
    }
    case 'status': {
      const status = new StatusStore(config.tracesDir);
      console.log(JSON.stringify(status.get(), null, 2));
      return 0;
    }
    case 'kill': {
      armKill(WORKDIR);
      console.log('Kill switch armed — the current/next run will halt at the next stage boundary.');
      return 0;
    }
    default:
      console.error(usage());
      return 1;
  }
}

process.exitCode = await main();
