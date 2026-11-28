// Local git operations: diff between two refs and a detached worktree for
// the PR head. Used in --local mode (fixtures, judge runs, any local repo).
// GitHub mode clones via the same helpers after fetching the head SHA.

import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runCommand } from './subprocess.js';

export async function getDiff(
  repoPath: string,
  base: string,
  head: string,
): Promise<string> {
  const res = await runCommand('git', ['-C', repoPath, 'diff', `${base}...${head}`], {
    timeoutMs: 60_000,
  });
  if (res.code !== 0) {
    throw new Error(`git diff failed: ${res.stderr.trim() || `exit ${res.code}`}`);
  }
  return res.stdout;
}

export async function getChangedFiles(
  repoPath: string,
  base: string,
  head: string,
): Promise<string[]> {
  const res = await runCommand(
    'git',
    ['-C', repoPath, 'diff', '--name-only', `${base}...${head}`],
    { timeoutMs: 60_000 },
  );
  if (res.code !== 0) return [];
  return res.stdout.split('\n').map((s) => s.trim()).filter(Boolean);
}

/** Create a detached worktree of `head` under a temp dir. Returns its path.
 *  Caller must remove it with removeWorktree(). */
export async function createWorktree(repoPath: string, head: string): Promise<string> {
  const dir = mkdtempSync(join(tmpdir(), 'gatekeeper-wt-'));
  const res = await runCommand(
    'git',
    ['-C', repoPath, 'worktree', 'add', '--detach', dir, head],
    { timeoutMs: 60_000 },
  );
  if (res.code !== 0) {
    throw new Error(`git worktree add failed: ${res.stderr.trim()}`);
  }
  return dir;
}

export async function removeWorktree(repoPath: string, worktree: string): Promise<void> {
  await runCommand('git', ['-C', repoPath, 'worktree', 'remove', '--force', worktree], {
    timeoutMs: 60_000,
  });
}

/** The test command for a worktree, from package.json scripts.test.
 *  Returns null when the repo has no test command. */
export function getTestCommand(worktree: string): string | null {
  try {
    const pkg = JSON.parse(readFileSync(join(worktree, 'package.json'), 'utf8')) as {
      scripts?: Record<string, string>;
    };
    const test = pkg.scripts?.test?.trim();
    if (test) return test;
  } catch {
    // No package.json or no test script.
  }
  return null;
}

/** Resolve a ref to a full SHA (validates that base/head exist). */
export async function resolveRef(repoPath: string, ref: string): Promise<string> {
  const res = await runCommand('git', ['-C', repoPath, 'rev-parse', ref], {
    timeoutMs: 30_000,
  });
  if (res.code !== 0) throw new Error(`cannot resolve ref ${ref}: ${res.stderr.trim()}`);
  return res.stdout.trim();
}
