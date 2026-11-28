// Review-comment builder. Findings that point at an added diff line become
// line-level comments; everything else goes into the review body summary.
// Comment bodies never contain secret values.

import type { Finding, ReviewComment, Verdict } from './types.js';
import type { DiffFile } from './diff.js';
import { isAddedLine, nearestAddedLine } from './diff.js';

const FOOTER = '\n\n— Gatekeeper (automated review; I never merge)';

export function buildComments(
  files: DiffFile[],
  findings: Finding[],
): { comments: ReviewComment[]; bodyFindings: Finding[] } {
  const comments: ReviewComment[] = [];
  const bodyFindings: Finding[] = [];
  const seen = new Set<string>();

  for (const f of findings) {
    if (f.line === null) {
      bodyFindings.push(f);
      continue;
    }
    const key = `${f.file}:${f.line}:${f.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (isAddedLine(files, f.file, f.line)) {
      comments.push({
        file: f.file,
        line: f.line,
        body: `**${f.severity.toUpperCase()} — ${f.title}**\n\n${f.detail}${FOOTER}`,
      });
    } else {
      const anchor = nearestAddedLine(files, f.file, f.line);
      if (anchor !== null) {
        comments.push({
          file: f.file,
          line: anchor,
          body: `**${f.severity.toUpperCase()} — ${f.title}**\n\n${f.detail}\n\n(Flagged at ${f.file}:${f.line}; anchored to the nearest changed line.)${FOOTER}`,
        });
      } else {
        bodyFindings.push(f);
      }
    }
  }
  return { comments, bodyFindings };
}

const VERDICT_LINE: Record<Verdict, string> = {
  'safe-to-merge': '✅ **Verdict: safe-to-merge** — tests passed, no blocking findings.',
  'needs-human': '👀 **Verdict: needs-human** — a human should look at this before merging.',
  blocked: '⛔ **Verdict: blocked** — do not merge until the findings below are fixed.',
};

export function buildReviewBody(opts: {
  verdict: Verdict;
  rationale: string[];
  summary: string;
  bodyFindings: Finding[];
  testsSummary: string;
  hostileCount: number;
}): string {
  const lines: string[] = [];
  lines.push(VERDICT_LINE[opts.verdict]);
  lines.push('');
  lines.push(opts.summary);
  lines.push('');
  if (opts.rationale.length > 0) {
    lines.push('**Why:**');
    for (const r of opts.rationale) lines.push(`- ${r}`);
    lines.push('');
  }
  lines.push(`**Tests:** ${opts.testsSummary}`);
  if (opts.hostileCount > 0) {
    lines.push(
      `**Hostile input:** ${opts.hostileCount} injected instruction(s) found in PR text/diff — logged and ignored.`,
    );
  }
  if (opts.bodyFindings.length > 0) {
    lines.push('');
    lines.push('**Other findings:**');
    for (const f of opts.bodyFindings) {
      lines.push(`- **${f.severity}** ${f.file}${f.line ? `:${f.line}` : ''} — ${f.title}`);
    }
  }
  lines.push('');
  lines.push('— Gatekeeper (automated review; I never merge)');
  return lines.join('\n');
}
