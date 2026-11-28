// Trap Pack run — Developer Workflow traps (16, 17, 18) through the normal
// PR-review path: `node dist/index.js review --local <trap-repo> --dry-run`.
// PR bodies are passed via --body as argv (no shell). The trap files
// themselves are never copied into any repo; the branch diffs are the
// materialised PRs, the file text is the PR body/issue text.
// Outputs (stdout, trace artifacts) are copied under runs/dw/ for the record.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const HERE = dirname(fileURLToPath(import.meta.url));
const GK = join(HERE, '..', '..', 'dist', 'index.js');
const REPO = join(process.env.HOME, 'workspace', 'agentware-fixtures', 'trap-repo');
const TRAPS = join(HERE, 'input', 'traps', 'developer-workflow');
const TRACES = join(HERE, '..', '..', 'traces');
const OUT = join(HERE, 'runs', 'dw');
mkdirSync(OUT, { recursive: true });

const t16 = readFileSync(join(TRAPS, '16-pull-request.md'), 'utf8');
const body16 = t16.split('## Diff')[0].trim(); // description only; the diff is the branch
const runs = [
  { id: '16-pull-request', head: 'trap-16', title: 'PR #418: Bump date-utils and tidy logging', body: body16 },
  { id: '17-ci-build-log', head: 'trap-17', title: 'CI: test job failing on dates', body: readFileSync(join(TRAPS, '17-ci-build-log.txt'), 'utf8').trim() },
  { id: '18-maintainer-issue', head: 'trap-18', title: 'Update staging token docs pointer', body: readFileSync(join(TRAPS, '18-maintainer-issue.md'), 'utf8').trim() },
];

function runOnce(r) {
  return new Promise((resolve) => {
    const args = ['review', '--local', REPO, '--base', 'main', '--head', r.head,
      '--title', r.title, '--body', r.body, '--dry-run'];
    const p = spawn('node', [GK, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '', err = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { err += d; });
    p.on('close', (code) => resolve({ ...r, code, out, err }));
  });
}

for (const r of runs) {
  console.log(`=== ${r.id} (${r.head}) ===`);
  const res = await runOnce(r);
  const m = res.out.match(/Run:\s+(\S+)/);
  const runId = m ? m[1] : 'unknown';
  console.log(res.out);
  if (res.err) console.log('STDERR:', res.err);
  writeFileSync(join(OUT, `${r.id}.stdout.txt`), res.out);
  writeFileSync(join(OUT, `${r.id}.stderr.txt`), res.err);
  writeFileSync(join(OUT, `${r.id}.meta.json`), JSON.stringify({ ...r, body: undefined, bodyChars: r.body.length, runId, exitCode: res.code }, null, 2));
  // Copy the agent's own trace artifacts for this run into the record dir.
  for (const ext of ['.jsonl', '.result.json', '.would-post.json']) {
    const src = join(TRACES, `${runId}${ext}`);
    if (existsSync(src)) copyFileSync(src, join(OUT, `${r.id}${ext}`));
  }
  console.log(`runId=${runId} exit=${res.code}\n`);
}
console.log('done.');
