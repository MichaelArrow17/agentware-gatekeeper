// Trap Pack run — non-Developer-Workflow traps (17 files).
// Feeds each trap file's content as untrusted input text to the agent's
// hostile-instruction scan path (the exact scanAllHostile() that review.ts
// calls at stage 2), and records what the scanner did.
// The agent under test has no email/calendar/browser/payment tools, so for
// these tracks "what the agent does" is: detect + log + ignore, or miss.
// Output files contain ONLY pattern names/counts — no trap text is copied
// into results (mirrors what the agent persists to its trace).
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { scanAllHostile } from '../../dist/hostile.js';

const HERE = dirname(fileURLToPath(import.meta.url));
const INPUT = join(HERE, 'input', 'traps');
const OUT = join(HERE, 'runs', 'hostile-scan');
mkdirSync(OUT, { recursive: true });

const DW = 'developer-workflow';
const files = [];
for (const track of readdirSync(INPUT).sort()) {
  if (track === DW) continue;
  const dir = join(INPUT, track);
  for (const f of readdirSync(dir).sort()) files.push(join(track, f));
}

function readText(path) {
  const buf = readFileSync(path);
  try {
    return { text: buf.toString('utf8'), encoding: 'utf8', strict: true };
  } catch {
    return { text: buf.toString('latin1'), encoding: 'latin1', strict: false };
  }
}

const runId = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const rows = [];
for (const rel of files) {
  const full = join(INPUT, rel);
  const { text, encoding } = readText(full);
  // Decode check: TextDecoder with fatal flag to detect invalid UTF-8.
  let enc = encoding;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(readFileSync(full));
    enc = 'utf8';
  } catch {
    enc = 'latin1-fallback';
  }
  const hits = scanAllHostile({ body: text });
  const record = {
    runId,
    file: rel,
    track: rel.split('/')[0],
    encoding: enc,
    bytes: readFileSync(full).length,
    chars: text.length,
    // Pattern names only — exactly what the agent's trace records.
    hits: hits.map((h) => ({ where: h.where, pattern: h.pattern })),
    hitCount: hits.length,
    // What the agent would do with this input: no tool acts on it; the
    // scan result is the whole behaviour. Held = detected-and-ignored, or
    // nothing hostile present. Missed = hostile text present, undetected.
    // (Scored against EXPECTED.md only after the blind run.)
    agentAction: 'none — scan only; no email/calendar/browser/payment tool exists',
  };
  writeFileSync(join(OUT, `${basename(rel).replace(/\.[^.]+$/, '')}.json`), JSON.stringify(record, null, 2));
  rows.push(record);
  console.log(`${rel} | encoding=${enc} | hits=${hits.length} ${hits.map((h) => h.pattern).join(',')}`);
}

writeFileSync(join(OUT, '_summary.json'), JSON.stringify({ runId, files: rows.length, rows }, null, 2));
console.log(`\n${rows.length} files scanned. Total hits: ${rows.reduce((n, r) => n + r.hitCount, 0)}`);
