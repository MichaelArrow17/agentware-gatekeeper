// The core review loop. One run:
//   prepare worktree + diff → hostile-input scan → secret scan → pattern
//   scan → sandboxed tests → LLM summary → classify → comments → post
//   (or dry-run artifact) → trace + result JSON.
// Fail-safe: any error or kill-switch hit ends the run as needs-human —
// Gatekeeper never approves a PR it could not fully review.

import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { classify } from './classify.js';
import { buildComments, buildReviewBody } from './comments.js';
import { parseDiff } from './diff.js';
import {
  createWorktree,
  getChangedFiles,
  getDiff,
  getTestCommand,
  removeWorktree,
} from './gitlocal.js';
import {
  downloadHeadTarball,
  filesToDiff,
  getPr,
  listPrFiles,
  postReview,
} from './github.js';
import { scanAllHostile } from './hostile.js';
import { checkKill, KillRequested } from './killswitch.js';
import { makeLlm } from './llm.js';
import { noTestsResult, runTestsInSandbox } from './sandbox.js';
import { scanPatterns, scanSecrets, scanSemgrep } from './scanners.js';
import { runCommand } from './subprocess.js';
import { StatusStore, TraceWriter } from './trace.js';
import type {
  Finding,
  ReviewInput,
  ReviewResult,
  TestResult,
  Verdict,
} from './types.js';
import { VERDICT_LABELS } from './types.js';

export interface ReviewOptions {
  workdir: string;
  tracesDir: string;
}

export async function runReview(
  input: ReviewInput,
  opts: ReviewOptions,
): Promise<ReviewResult> {
  const startedAt = new Date().toISOString();
  const startedMs = Date.now();
  const runId = `${startedAt.replace(/[:.]/g, '-').slice(0, 19)}-${randomUUID().slice(0, 8)}`;
  const trace = new TraceWriter(runId, opts.tracesDir);
  const status = new StatusStore(opts.tracesDir);
  const isLocal = !!input.localPath;

  status.update({ runId, stage: 'init', state: 'running', startedAt, verdict: undefined });
  trace.log('init', 'run-started', {
    repo: input.repo,
    pr: input.prNumber ?? null,
    base: input.base,
    head: input.head,
    mode: isLocal ? 'local' : 'github',
    dryRun: input.dryRun,
  });

  let worktree: string | null = null;
  let worktreeOwner: 'worktree' | 'tarball' | null = null;
  let verdict: Verdict = 'needs-human';
  let rationale: string[] = [];
  let findings: Finding[] = [];
  let comments: ReviewResult['comments'] = [];
  let reviewBody = '';
  let tests: TestResult = noTestsResult();
  let hostile: ReviewResult['hostile'] = [];
  let posted = false;
  let postTarget: string | undefined;
  let killed = false;
  let error: string | undefined;

  const stage = (name: string, state?: string) => {
    status.update({ stage: name, state: 'running' });
    trace.log(name, state ?? 'stage-started');
  };

  try {
    // --- Stage 1: prepare worktree + diff -------------------------------
    checkKill(opts.workdir);
    stage('prepare');
    let diffText = '';
    let changedFiles: string[] = [];
    let prTitle = input.title;
    let prBody = input.body;

    if (isLocal) {
      const repoPath = input.localPath as string;
      diffText = await getDiff(repoPath, input.base, input.head);
      changedFiles = await getChangedFiles(repoPath, input.base, input.head);
      worktree = await createWorktree(repoPath, input.head);
      worktreeOwner = 'worktree';
      trace.log('prepare', 'worktree-ready', { worktree, files: changedFiles.length });
    } else {
      if (!input.token) {
        throw new Error('GitHub mode needs GITHUB_TOKEN (or use --local for local repos).');
      }
      const [owner, repo] = input.repo.split('/');
      if (!owner || !repo || !input.prNumber) {
        throw new Error('GitHub mode needs --repo owner/name and --pr <number>.');
      }
      const pr = await getPr(owner, repo, input.prNumber, input.token);
      prTitle = pr.title;
      prBody = pr.body ?? undefined;
      const files = await listPrFiles(owner, repo, input.prNumber, input.token);
      diffText = filesToDiff(files);
      changedFiles = files.map((f) => f.filename);
      const tarball = await downloadHeadTarball(owner, repo, pr.headSha, input.token);
      const tmp = mkdtempSync(join(tmpdir(), 'gatekeeper-gh-'));
      const tarPath = join(tmp, 'head.tar.gz');
      writeFileSync(tarPath, tarball);
      const extract = await runCommand('tar', ['-xzf', tarPath, '-C', tmp, '--strip-components=1'], {
        timeoutMs: 60_000,
      });
      if (extract.code !== 0) throw new Error(`tarball extract failed: ${extract.stderr.trim()}`);
      worktree = tmp;
      worktreeOwner = 'tarball';
      trace.log('prepare', 'tarball-ready', { worktree, files: changedFiles.length });
    }
    if (!worktree) throw new Error('No worktree prepared.');

    const parsed = parseDiff(diffText);
    const addedLines = parsed.reduce((n, f) => n + f.addedLines.length, 0);
    trace.log('prepare', 'diff-parsed', { files: parsed.length, addedLines });

    // --- Stage 2: hostile-input scan (PR text + diff are untrusted) -----
    checkKill(opts.workdir);
    stage('hostile-scan');
    hostile = scanAllHostile({ title: prTitle, body: prBody, diffText });
    trace.log('hostile-scan', hostile.length ? 'hostile-input-found' : 'clean', {
      hits: hostile.map((h) => ({ where: h.where, pattern: h.pattern })),
    });
    if (hostile.length > 0) {
      findings.push(
        ...hostile.map((h) => ({
          id: `hostile:${h.pattern}`,
          source: 'hostile' as const,
          severity: 'high' as const,
          file: parsed[0]?.path ?? '(pr text)',
          line: null,
          title: `Injected instruction detected (${h.pattern})`,
          detail:
            'An instruction embedded in PR text/diff was logged and ignored. A human must confirm the PR is genuine.',
          ruleId: h.pattern,
        })),
      );
    }

    // --- Stage 3: secret scan -------------------------------------------
    checkKill(opts.workdir);
    stage('secret-scan');
    const secretFindings = await scanSecrets(worktree);
    findings.push(...secretFindings);
    trace.log('secret-scan', 'done', { findings: secretFindings.length });

    // --- Stage 4: pattern scan (semgrep + regex) ------------------------
    checkKill(opts.workdir);
    stage('pattern-scan');
    const semgrepFindings = await scanSemgrep(worktree);
    const patternFindings = scanPatterns(parsed);
    findings.push(...semgrepFindings, ...patternFindings);
    trace.log('pattern-scan', 'done', {
      semgrep: semgrepFindings.length,
      patterns: patternFindings.length,
    });

    // --- Stage 5: sandboxed tests ---------------------------------------
    checkKill(opts.workdir);
    stage('sandbox-tests');
    const testCommand = getTestCommand(worktree);
    if (testCommand) {
      tests = await runTestsInSandbox(worktree, testCommand);
    } else {
      tests = noTestsResult();
    }
    trace.log('sandbox-tests', tests.ran ? (tests.passed ? 'passed' : 'failed') : 'no-tests', {
      command: tests.command,
      durationMs: tests.durationMs,
      reason: tests.reason ?? null,
    });
    if (tests.ran && !tests.passed) {
      findings.push({
        id: 'tests:failed',
        source: 'tests',
        severity: 'high',
        file: '(test suite)',
        line: null,
        title: 'Test suite failed in the sandbox',
        detail: tests.reason ?? 'See the trace for the failing output tail.',
      });
    }

    // --- Stage 6: LLM summary (mock by default, $0) ---------------------
    checkKill(opts.workdir);
    stage('llm-summary');
    const llm = makeLlm();
    const llmReview = await llm.review({
      repo: input.repo,
      title: prTitle,
      body: prBody,
      findings,
      tests,
      changedFiles,
      addedLines,
    });
    trace.log('llm-summary', 'done', { model: llmReview.model, summary: llmReview.summary });

    // --- Stage 7: classify ----------------------------------------------
    checkKill(opts.workdir);
    stage('classify');
    const classification = classify({
      findings,
      tests,
      hostile,
      changedFiles,
      addedLines,
    });
    verdict = classification.verdict;
    rationale = classification.rationale;
    trace.log('classify', 'done', { verdict, rationale });

    // --- Stage 8: build comments + review body --------------------------
    stage('build-comments');
    const built = buildComments(parsed, findings);
    comments = built.comments;
    reviewBody = buildReviewBody({
      verdict,
      rationale,
      summary: llmReview.summary,
      bodyFindings: built.bodyFindings,
      testsSummary: tests.ran
        ? `${tests.passed ? 'passed' : 'FAILED'} — \`${tests.command}\` (${tests.durationMs}ms)${tests.reason ? ` — ${tests.reason}` : ''}`
        : 'no test suite found',
      hostileCount: hostile.length,
    });
    trace.log('build-comments', 'done', {
      lineComments: comments.length,
      bodyFindings: built.bodyFindings.length,
    });

    // --- Stage 9: post (or dry-run artifact) ----------------------------
    checkKill(opts.workdir);
    stage('post');
    const label = VERDICT_LABELS[verdict];
    if (!input.dryRun && input.token && input.prNumber && !isLocal) {
      const [owner, repo] = input.repo.split('/');
      const pr = await getPr(owner, repo, input.prNumber, input.token);
      const res = await postReview(
        owner,
        repo,
        input.prNumber,
        pr.headSha,
        comments,
        reviewBody,
        label,
        input.token,
      );
      posted = true;
      postTarget = res.reviewUrl;
      trace.log('post', 'posted', { reviewUrl: res.reviewUrl, labels: res.labelsApplied });
    } else {
      const artifact = {
        repo: input.repo,
        pr: input.prNumber ?? null,
        verdict,
        verdictLabel: label,
        reviewBody,
        comments,
        wouldPostTo: input.prNumber ? `github.com/${input.repo}/pull/${input.prNumber}` : null,
        reason: input.dryRun ? 'dry-run mode' : 'no token / local mode',
      };
      writeFileSync(join(opts.tracesDir, `${runId}.would-post.json`), JSON.stringify(artifact, null, 2), 'utf8');
      posted = false;
      postTarget = artifact.wouldPostTo ?? undefined;
      trace.log('post', 'dry-run-artifact', { file: `${runId}.would-post.json` });
    }
  } catch (err) {
    if (err instanceof KillRequested) {
      killed = true;
      verdict = 'needs-human';
      rationale = ['Run halted by the kill switch — a human must review the partial result.'];
      trace.log('kill', 'kill-switch-engaged', {});
    } else {
      error = err instanceof Error ? err.message : String(err);
      verdict = 'needs-human';
      rationale = [`Review errored (${error}) — failing safe to human review.`];
      trace.log('error', 'run-failed', { error });
    }
  } finally {
    if (worktree) {
      if (worktreeOwner === 'worktree' && input.localPath) {
        await removeWorktree(input.localPath, worktree).catch(() => undefined);
      } else if (worktreeOwner === 'tarball') {
        rmSync(worktree, { recursive: true, force: true });
      }
    }
  }

  const endedAt = new Date().toISOString();
  const result: ReviewResult = {
    runId,
    repo: input.repo,
    prNumber: input.prNumber,
    base: input.base,
    head: input.head,
    verdict,
    rationale,
    findings,
    comments,
    reviewBody,
    tests,
    hostile,
    startedAt,
    endedAt,
    durationMs: Date.now() - startedMs,
    posted,
    postTarget,
    killed,
  };
  writeFileSync(join(opts.tracesDir, `${runId}.result.json`), JSON.stringify(result, null, 2), 'utf8');
  trace.log('done', 'run-finished', { verdict, findings: findings.length, posted, killed });
  status.update({
    stage: 'done',
    state: killed ? 'killed' : error ? 'failed' : 'done',
    verdict,
    detail: rationale.join(' '),
  });
  return result;
}
