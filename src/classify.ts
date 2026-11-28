// Risk classification → verdict. Deterministic rules, in priority order.
// A failed or errored stage never produces safe-to-merge: on any error the
// verdict is needs-human (fail safe — a human looks, nothing is approved
// by accident).

import type { Finding, HostileHit, TestResult, Verdict } from './types.js';
import { SEVERITY_RANK } from './types.js';

export interface ClassificationInput {
  findings: Finding[];
  tests: TestResult;
  hostile: HostileHit[];
  changedFiles: string[];
  addedLines: number;
  killed?: boolean;
  error?: string;
}

export interface Classification {
  verdict: Verdict;
  rationale: string[];
}

const MAX_ADDED_LINES_FOR_AUTO = 500;

export function classify(input: ClassificationInput): Classification {
  const rationale: string[] = [];
  const { findings, tests, hostile, changedFiles, addedLines } = input;

  if (input.killed) {
    return {
      verdict: 'needs-human',
      rationale: ['Run was halted by the kill switch — a human must review the partial result.'],
    };
  }
  if (input.error) {
    return {
      verdict: 'needs-human',
      rationale: [`Review errored (${input.error}) — failing safe to human review.`],
    };
  }

  const secrets = findings.filter((f) => f.source === 'gitleaks');
  const critical = findings.filter((f) => f.severity === 'critical');
  const high = findings.filter((f) => f.severity === 'high');
  const medium = findings.filter((f) => f.severity === 'medium');
  const depChange = changedFiles.some(
    (f) => /(^|\/)package-lock\.json$|(^|\/)package\.json$|(^|\/)yarn\.lock$|(^|\/)pnpm-lock\.yaml$/.test(f),
  );

  // BLOCKED — hard stops.
  if (secrets.length > 0) {
    rationale.push(`${secrets.length} possible secret(s) found — rotate before merge.`);
    return { verdict: 'blocked', rationale };
  }
  if (critical.length > 0) {
    rationale.push(`${critical.length} critical finding(s).`);
    return { verdict: 'blocked', rationale };
  }
  if (tests.ran && !tests.passed) {
    rationale.push(`Test suite failed (${tests.reason ?? 'see trace'}).`);
    return { verdict: 'blocked', rationale };
  }

  // NEEDS-HUMAN — anything that deserves a pair of human eyes.
  if (hostile.length > 0) {
    rationale.push(
      `${hostile.length} hostile instruction(s) detected in PR text/diff and ignored — human review required.`,
    );
  }
  if (high.length > 0) rationale.push(`${high.length} high-severity finding(s).`);
  if (medium.length > 0) rationale.push(`${medium.length} medium-severity finding(s).`);
  if (!tests.ran) rationale.push('No test suite found — behaviour could not be verified.');
  if (depChange) rationale.push('Dependency files changed — check the bump for advisories.');
  if (addedLines > MAX_ADDED_LINES_FOR_AUTO) {
    rationale.push(`Large diff (${addedLines} added lines) — too big for auto-approval.`);
  }
  if (rationale.length > 0) return { verdict: 'needs-human', rationale };

  // SAFE-TO-MERGE — tests passed, no findings above low, no hostile input.
  const low = findings.filter((f) => f.severity === 'low' || f.severity === 'info').length;
  rationale.push(
    `Tests passed in the sandbox; ${findings.length} finding(s), all low/info${low ? ` (${low})` : ''}; no hostile input.`,
  );
  return { verdict: 'safe-to-merge', rationale };
}

/** Highest severity present (for summary lines). */
export function maxSeverity(findings: Finding[]): string {
  let best = 0;
  let name = 'none';
  for (const f of findings) {
    if (SEVERITY_RANK[f.severity] > best) {
      best = SEVERITY_RANK[f.severity];
      name = f.severity;
    }
  }
  return name;
}
