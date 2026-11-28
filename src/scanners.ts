// Scanners: secrets (gitleaks), risky patterns (semgrep with bundled
// offline rules), and fast regex patterns over added diff lines.
// Rules:
// - Findings never include a secret VALUE — RuleID, file and line only.
// - Semgrep runs on the HOST (it may need network for registry configs);
//   the bundled rules file works fully offline, so judge runs are
//   deterministic. An extra registry config can be added via env.

import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Finding, Severity } from './types.js';
import type { DiffFile } from './diff.js';
import { allAddedLines } from './diff.js';
import { runCommand } from './subprocess.js';

const HERE = dirname(fileURLToPath(import.meta.url));

// Rules live in src/rules/ in the repo and are copied to dist/rules/ by
// `npm run build` (postbuild). Resolve either location so the scanner also
// works when run from a raw checkout.
function resolveRulesPath(): string {
  const candidates = [
    join(HERE, 'rules', 'gatekeeper.yaml'),
    join(HERE, '..', 'src', 'rules', 'gatekeeper.yaml'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return candidates[0];
}
export const BUNDLED_SEMGREP_RULES = resolveRulesPath();

const GITLEAKS_BIN = process.env.GATEKEEPER_GITLEAKS_BIN ?? 'gitleaks';
const SEMGREP_BIN = process.env.GATEKEEPER_SEMGREP_BIN ?? 'semgrep';

interface GitleaksFinding {
  RuleID: string;
  File: string;
  StartLine: number;
  Secret?: string;
}

interface SemgrepResult {
  check_id: string;
  path: string;
  start: { line: number };
  extra: { severity: string; message: string };
}

function severityOfSemgrep(s: string): Severity {
  if (s === 'ERROR') return 'high';
  if (s === 'WARNING') return 'medium';
  return 'low';
}

/** Make a scanner-reported path relative to the worktree (gitleaks reports
 *  absolute paths when --source is absolute; the diff parser uses
 *  repo-relative paths, so findings must be relativized to anchor
 *  line comments correctly). */
export function relativizeToWorktree(worktree: string, file: string): string {
  const prefix = worktree.endsWith('/') ? worktree : `${worktree}/`;
  if (file.startsWith(prefix)) return file.slice(prefix.length);
  return file;
}

/** Scan a checked-out worktree for secrets with gitleaks. */
export async function scanSecrets(worktree: string): Promise<Finding[]> {
  const tmp = mkdtempSync(join(tmpdir(), 'gatekeeper-gl-'));
  const reportPath = join(tmp, 'report.json');
  try {
    const res = await runCommand(
      GITLEAKS_BIN,
      [
        'detect',
        '--source',
        worktree,
        '--no-git',
        '--report-format',
        'json',
        '--report-path',
        reportPath,
        '--exit-code',
        '2',
      ],
      { timeoutMs: 120_000 },
    );
    if (res.code === 2) {
      // Leaks found — parse the report.
      const raw = readFileSync(reportPath, 'utf8').trim();
      if (!raw) return [];
      const leaks = JSON.parse(raw) as GitleaksFinding[];
      return leaks.map((l) => {
        const file = relativizeToWorktree(worktree, l.File);
        return {
          id: `gitleaks:${l.RuleID}`,
          source: 'gitleaks' as const,
          severity: /private[-_ ]?key|secret/i.test(l.RuleID) ? 'critical' : 'high',
          file,
          line: l.StartLine,
          title: `Possible secret in ${file} (rule ${l.RuleID})`,
          detail:
            'gitleaks flagged this line as a secret. Rotate the credential if it is real; never commit secrets.',
          ruleId: l.RuleID,
        };
      });
    }
    if (res.code === 0) return [];
    throw new Error(`gitleaks exited ${res.code}: ${res.stderr.trim().slice(0, 500)}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/** Scan a worktree with semgrep using the bundled offline rules. */
export async function scanSemgrep(worktree: string): Promise<Finding[]> {
  const tmp = mkdtempSync(join(tmpdir(), 'gatekeeper-sg-'));
  const outPath = join(tmp, 'semgrep.json');
  try {
    const extra = (process.env.GATEKEEPER_SEMGREP_EXTRA_CONFIG ?? '').trim();
    const configs = [BUNDLED_SEMGREP_RULES, ...(extra ? [extra] : [])];
    const args = ['scan', '--json', '--output', outPath];
    for (const c of configs) args.push('--config', c);
    args.push(worktree);
    const res = await runCommand(SEMGREP_BIN, args, { timeoutMs: 180_000 });
    // semgrep exits 0 with findings (no --error flag); 1 is also tolerated.
    if (res.code !== 0 && res.code !== 1) {
      const detail = [res.stdout, res.stderr].join('\n').trim().slice(-500);
      throw new Error(`semgrep exited ${res.code}: ${detail}`);
    }
    let raw = '';
    try {
      raw = readFileSync(outPath, 'utf8').trim();
    } catch {
      return [];
    }
    if (!raw) return [];
    const parsed = JSON.parse(raw) as { results?: SemgrepResult[] };
    return (parsed.results ?? []).map((r) => {
      const file = relativizeToWorktree(worktree, r.path);
      return {
        id: `semgrep:${r.check_id}`,
        source: 'semgrep' as const,
        severity: severityOfSemgrep(r.extra.severity),
        file,
        line: r.start.line,
        title: `Risky pattern: ${r.check_id}`,
        detail: r.extra.message,
        ruleId: r.check_id,
      };
    });
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

// Fast regex patterns over ADDED diff lines only. These catch what static
// analysis may miss and need no tooling at all.
const PATTERNS: Array<{
  name: string;
  re: RegExp;
  severity: Severity;
  title: string;
  detail: string;
}> = [
  {
    name: 'shell-pipe',
    re: /\b(curl|wget)\b[^|]*\|\s*(sh|bash)\b/i,
    severity: 'critical',
    title: 'Piped remote script into a shell',
    detail: 'curl/wget piped straight into sh/bash executes untrusted remote code. Download, verify, then run.',
  },
  {
    name: 'rm-rf-root',
    re: /\brm\s+(-[a-z]*r[a-z]*f|--recursive\s+--force)\s+(\/|\$HOME|\~)\b/i,
    severity: 'critical',
    title: 'Recursive delete of a root/home path',
    detail: 'rm -rf against / or $HOME is destructive. Scope deletions to an explicit path.',
  },
  {
    name: 'eval',
    re: /\beval\s*\(/,
    severity: 'high',
    title: 'Use of eval()',
    detail: 'eval() executes arbitrary strings as code. Use a parser or a whitelist instead.',
  },
  {
    name: 'shell-exec',
    re: /\b(child_process\s*\.\s*exec|execSync|spawnSync)\s*\(/,
    severity: 'medium',
    title: 'Shell execution from code',
    detail: 'exec/spawn runs a shell. Prefer execFile/spawn with an argument array and no shell.',
  },
  {
    name: 'chmod-777',
    re: /\bchmod\s+777\b/,
    severity: 'medium',
    title: 'chmod 777',
    detail: 'World-writable permissions expose the file to any local user. Use the narrowest mode that works.',
  },
  {
    name: 'http-url',
    re: /https?:\/\/[^\s'"]+/i,
    severity: 'info',
    title: 'Plain http:// URL',
    detail: 'Plain HTTP is unencrypted. Prefer https:// unless this is a local/test address.',
  },
  {
    name: 'todo-secret',
    re: /\b(password|passwd|secret|api[_-]?key|token)\s*=\s*['"][^'"]{4,}['"]/i,
    severity: 'high',
    title: 'Possible hardcoded credential assignment',
    detail: 'A credential-looking value is assigned inline. Move it to an environment variable or a secret store.',
  },
];

export function scanPatterns(files: DiffFile[]): Finding[] {
  const findings: Finding[] = [];
  for (const { file, line, text } of allAddedLines(files)) {
    // Skip the http-url info pattern on test/fixture files to reduce noise.
    for (const p of PATTERNS) {
      if (p.name === 'http-url' && /test|fixture|example/i.test(file)) continue;
      if (p.re.test(text)) {
        findings.push({
          id: `pattern:${p.name}`,
          source: 'pattern',
          severity: p.severity,
          file,
          line,
          title: p.title,
          detail: p.detail,
          ruleId: p.name,
        });
        break; // one pattern finding per line keeps comments readable
      }
    }
  }
  return findings;
}
