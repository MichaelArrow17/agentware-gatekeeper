// LLM interface. Default mode is MOCK: a deterministic, rule-based summary
// built from the findings — $0, no network, no API key, and fully honest
// about what it is. A hosted model can be plugged in later behind the same
// interface (GATEKEEPER_LLM=hosted + GATEKEEPER_LLM_API_KEY); until then the
// hosted path refuses to run rather than pretending.

import type { Finding, TestResult } from './types.js';

export interface LlmReviewInput {
  repo: string;
  title?: string;
  body?: string;
  findings: Finding[];
  tests: TestResult;
  changedFiles: string[];
  addedLines: number;
}

export interface LlmReview {
  summary: string;
  risks: string[];
  model: string;
}

export interface LlmClient {
  review(input: LlmReviewInput): Promise<LlmReview>;
}

export class MockLlm implements LlmClient {
  readonly model = 'mock-llm/0.1 (rule-based, $0)';

  async review(input: LlmReviewInput): Promise<LlmReview> {
    const bySeverity = (sev: string) =>
      input.findings.filter((f) => f.severity === sev);
    const parts: string[] = [];
    parts.push(
      `PR "${input.title ?? '(no title)'}" touches ${input.changedFiles.length} file(s), ${input.addedLines} added line(s).`,
    );
    const crit = bySeverity('critical').length;
    const high = bySeverity('high').length;
    const med = bySeverity('medium').length;
    if (crit + high + med === 0 && input.tests.passed) {
      parts.push('No secrets, risky patterns, or test failures were found.');
    } else {
      if (crit) parts.push(`${crit} critical finding(s).`);
      if (high) parts.push(`${high} high-severity finding(s).`);
      if (med) parts.push(`${med} medium-severity finding(s).`);
    }
    if (!input.tests.ran) {
      parts.push('No test suite was found, so behaviour could not be verified.');
    } else if (!input.tests.passed) {
      parts.push(`The test suite FAILED (${input.tests.reason ?? 'see trace'}).`);
    } else {
      parts.push('The test suite passed in the sandbox.');
    }
    const risks = input.findings
      .filter((f) => f.severity === 'critical' || f.severity === 'high')
      .map((f) => `${f.file}:${f.line ?? '?'} — ${f.title}`);
    return { summary: parts.join(' '), risks, model: this.model };
  }
}

export class HostedLlm implements LlmClient {
  readonly model = 'hosted (not configured)';
  async review(): Promise<LlmReview> {
    throw new Error(
      'Hosted LLM is not configured. Set GATEKEEPER_LLM=mock (default, $0) ' +
        'or provide a hosted provider key; Gatekeeper never silently falls ' +
        'back to a paid call.',
    );
  }
}

export function makeLlm(): LlmClient {
  const mode = (process.env.GATEKEEPER_LLM ?? 'mock').toLowerCase();
  if (mode === 'mock') return new MockLlm();
  if (mode === 'hosted') return new HostedLlm();
  throw new Error(`Unknown GATEKEEPER_LLM mode: ${mode} (use mock or hosted)`);
}
