// Sandboxed test runner (bwrap). Docker is broken on this VM, so bwrap is
// the sandbox: user + net + pid namespaces, read-only root, one writable
// workspace bound under /tmp. No network inside — tests that need the
// network fail there, and that failure is recorded honestly, not hidden.

import type { TestResult } from './types.js';
import { runCommand, tailLines } from './subprocess.js';

const BWRAP_BIN = process.env.GATEKEEPER_BWRAP_BIN ?? 'bwrap';
const DEFAULT_TIMEOUT_MS = 120_000;

function shellQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export async function runTestsInSandbox(
  worktree: string,
  command: string,
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
): Promise<TestResult> {
  const started = Date.now();
  const inner = `timeout ${Math.floor(timeoutMs / 1000)} ${command}`;
  const args = [
    '--ro-bind',
    '/',
    '/',
    '--unshare-user',
    '--unshare-net',
    '--unshare-pid',
    '--tmpfs',
    '/tmp',
    '--bind',
    worktree,
    '/tmp/work',
    '--chdir',
    '/tmp/work',
    '/bin/sh',
    '-c',
    inner,
  ];
  const res = await runCommand(BWRAP_BIN, args, { timeoutMs: timeoutMs + 30_000 });
  const output = [res.stdout, res.stderr].filter(Boolean).join('\n');
  const passed = res.code === 0 && !res.timedOut;
  return {
    ran: true,
    passed,
    command,
    durationMs: Date.now() - started,
    tail: tailLines(output, 30),
    reason: res.timedOut || res.code === 124
      ? `test run timed out after ${timeoutMs}ms`
      : passed
        ? undefined
        : `exit code ${res.code ?? 'unknown'}${res.signal ? ` (signal ${res.signal})` : ''}`,
  };
}

/** Detect the test command for a worktree (see gitlocal.getTestCommand). */
export function noTestsResult(): TestResult {
  return {
    ran: false,
    passed: false,
    command: '',
    durationMs: 0,
    tail: '',
    reason: 'no test command found (no package.json scripts.test)',
  };
}

export { shellQuote };
