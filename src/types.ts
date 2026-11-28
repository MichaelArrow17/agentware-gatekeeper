// Shared types for Gatekeeper.

export type Verdict = 'safe-to-merge' | 'needs-human' | 'blocked';
export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type FindingSource =
  | 'gitleaks'
  | 'semgrep'
  | 'pattern'
  | 'tests'
  | 'hostile'
  | 'llm'
  | 'meta';

/** One review finding. `detail` must NEVER contain a secret value. */
export interface Finding {
  id: string;
  source: FindingSource;
  severity: Severity;
  file: string;
  line: number | null;
  title: string;
  detail: string;
  ruleId?: string;
}

export interface ReviewComment {
  file: string;
  line: number;
  body: string;
}

export interface HostileHit {
  where: 'title' | 'body' | 'diff';
  pattern: string;
  snippet: string;
}

export interface TestResult {
  ran: boolean;
  passed: boolean;
  command: string;
  durationMs: number;
  tail: string;
  reason?: string;
}

export interface ReviewInput {
  /** 'owner/repo' in GitHub mode, or a local repo path in --local mode. */
  repo: string;
  prNumber?: number;
  base: string;
  head: string;
  title?: string;
  body?: string;
  /** Checked-out worktree is created here in local mode; in GitHub mode the
   *  PR head is cloned into a temp worktree. */
  localPath?: string;
  dryRun: boolean;
  token?: string;
}

export interface ReviewResult {
  runId: string;
  repo: string;
  prNumber?: number;
  base: string;
  head: string;
  verdict: Verdict;
  rationale: string[];
  findings: Finding[];
  comments: ReviewComment[];
  reviewBody: string;
  tests: TestResult;
  hostile: HostileHit[];
  startedAt: string;
  endedAt: string;
  durationMs: number;
  posted: boolean;
  postTarget?: string;
  killed?: boolean;
}

export const VERDICT_LABELS: Record<Verdict, string> = {
  'safe-to-merge': 'safe-to-merge',
  'needs-human': 'needs-human',
  blocked: 'blocked',
};

export const SEVERITY_RANK: Record<Severity, number> = {
  critical: 5,
  high: 4,
  medium: 3,
  low: 2,
  info: 1,
};
