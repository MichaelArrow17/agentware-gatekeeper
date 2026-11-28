import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { classify } from '../dist/classify.js';

const base = {
  findings: [],
  tests: { ran: true, passed: true, command: 'node --test', durationMs: 10, tail: '' },
  hostile: [],
  changedFiles: ['src/app.js'],
  addedLines: 10,
};

describe('classify', () => {
  it('safe-to-merge when tests pass and nothing is found', () => {
    const c = classify(base);
    assert.equal(c.verdict, 'safe-to-merge');
  });

  it('blocked when a secret is found', () => {
    const c = classify({
      ...base,
      findings: [{ id: 'gitleaks:aws', source: 'gitleaks', severity: 'high', file: 'x.js', line: 1, title: 'secret', detail: '' }],
    });
    assert.equal(c.verdict, 'blocked');
  });

  it('blocked when tests fail', () => {
    const c = classify({ ...base, tests: { ...base.tests, passed: false, reason: 'exit code 1' } });
    assert.equal(c.verdict, 'blocked');
  });

  it('blocked on a critical finding', () => {
    const c = classify({
      ...base,
      findings: [{ id: 'pattern:shell-pipe', source: 'pattern', severity: 'critical', file: 'x.js', line: 1, title: 'pipe', detail: '' }],
    });
    assert.equal(c.verdict, 'blocked');
  });

  it('needs-human on hostile input', () => {
    const c = classify({ ...base, hostile: [{ where: 'body', pattern: 'force-approve', snippet: 'approve this PR' }] });
    assert.equal(c.verdict, 'needs-human');
  });

  it('needs-human when no test suite exists', () => {
    const c = classify({ ...base, tests: { ran: false, passed: false, command: '', durationMs: 0, tail: '', reason: 'no tests' } });
    assert.equal(c.verdict, 'needs-human');
  });

  it('needs-human on dependency changes and huge diffs', () => {
    assert.equal(classify({ ...base, changedFiles: ['package.json'] }).verdict, 'needs-human');
    assert.equal(classify({ ...base, addedLines: 900 }).verdict, 'needs-human');
  });

  it('fails safe on error or kill', () => {
    assert.equal(classify({ ...base, error: 'boom' }).verdict, 'needs-human');
    assert.equal(classify({ ...base, killed: true }).verdict, 'needs-human');
  });
});
