// Triggers: GitHub webhook server + polling fallback.
// Webhook needs a public URL (not available on this VM) — polling is the
// practical path here; the webhook server is for deployed use. Both feed
// the same runReview() loop. The server also serves the live status view
// (GET / and GET /status) and the kill switch (POST /kill).

import { createHmac, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { getConfig } from './config.js';
import { getPr, listOpenPrs } from './github.js';
import { armKill, isKillRequested } from './killswitch.js';
import { runReview } from './review.js';
import { StatusStore } from './trace.js';
import type { ReviewInput } from './types.js';

function sendJson(res: ServerResponse, code: number, obj: unknown): void {
  res.writeHead(code, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (chunk: Buffer) => {
      data += chunk.toString('utf8');
      if (data.length > 2_000_000) req.destroy();
    });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

function verifySignature(secret: string, payload: string, signature: string | undefined): boolean {
  if (!secret) return true; // no secret configured — accept (local/dev only)
  if (!signature) return false;
  const expected = `sha256=${createHmac('sha256', secret).update(payload).digest('hex')}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  return a.length === b.length && timingSafeEqual(a, b);
}

export function startServer(port: number, workdir: string): void {
  const config = getConfig(workdir);
  const status = new StatusStore(config.tracesDir);
  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? '/', `http://localhost:${port}`);
      if (req.method === 'GET' && url.pathname === '/health') {
        sendJson(res, 200, { ok: true });
        return;
      }
      if (req.method === 'GET' && url.pathname === '/status') {
        sendJson(res, 200, status.get());
        return;
      }
      if (req.method === 'GET' && url.pathname === '/') {
        const s = status.get();
        res.writeHead(200, { 'Content-Type': 'text/html' });
        res.end(`<!doctype html><html><head><title>Gatekeeper status</title></head><body>
<h1>Gatekeeper — live status</h1>
<p>Run: ${s.runId ?? 'none yet'}</p>
<p>Stage: ${s.stage} (${s.state})</p>
<p>Verdict: ${s.verdict ?? '—'}</p>
<p>Detail: ${s.detail ?? ''}</p>
<p>Kill switch: ${isKillRequested(workdir) ? 'ARMED' : 'off'}</p>
<p>Updated: ${s.updatedAt}</p>
<p><a href="/status">JSON</a></p>
</body></html>`);
        return;
      }
      if (req.method === 'POST' && url.pathname === '/kill') {
        armKill(workdir);
        status.update({ stage: 'kill-armed', detail: 'Kill switch armed via POST /kill' });
        sendJson(res, 200, { ok: true, kill: 'armed' });
        return;
      }
      if (req.method === 'POST' && url.pathname === '/webhook') {
        const raw = await readBody(req);
        const signature = req.headers['x-hub-signature-256'] as string | undefined;
        if (!verifySignature(config.webhookSecret, raw, signature)) {
          sendJson(res, 401, { error: 'bad signature' });
          return;
        }
        const event = req.headers['x-github-event'] as string | undefined;
        const payload = JSON.parse(raw) as {
          action?: string;
          repository?: { full_name: string };
          pull_request?: { number: number; title: string; body: string | null };
        };
        if (event !== 'pull_request' || !['opened', 'synchronize', 'reopened'].includes(payload.action ?? '')) {
          sendJson(res, 200, { queued: false, reason: 'not a PR open/update event' });
          return;
        }
        const repo = payload.repository?.full_name ?? config.repo;
        const prNumber = payload.pull_request?.number;
        if (!repo || !prNumber) {
          sendJson(res, 400, { error: 'missing repo or PR number' });
          return;
        }
        // Run async — the webhook answers immediately, the review runs behind it.
        void (async () => {
          const [owner, name] = repo.split('/');
          const pr = await getPr(owner, name, prNumber, config.token);
          const input: ReviewInput = {
            repo,
            prNumber,
            base: pr.baseRef,
            head: pr.headSha,
            title: pr.title,
            body: pr.body ?? undefined,
            dryRun: config.dryRun || !config.token,
            token: config.token || undefined,
          };
          await runReview(input, { workdir, tracesDir: config.tracesDir });
        })().catch((err: unknown) => {
          status.update({ stage: 'webhook-error', state: 'failed', detail: String(err) });
        });
        sendJson(res, 200, { queued: true, repo, pr: prNumber });
        return;
      }
      sendJson(res, 404, { error: 'not found' });
    } catch (err) {
      sendJson(res, 500, { error: String(err) });
    }
  });
  server.listen(port, () => {
    console.log(`Gatekeeper listening on http://localhost:${port}`);
    console.log(`  status:  GET  /status   (live run status)`);
    console.log(`  webhook: POST /webhook  (GitHub pull_request events)`);
    console.log(`  kill:    POST /kill     (arm the kill switch)`);
  });
}

interface PollState {
  seen: Record<string, string>; // "owner/repo#pr" -> headSha
}

function loadPollState(workdir: string): PollState {
  const file = join(workdir, '.gatekeeper-state.json');
  if (!existsSync(file)) return { seen: {} };
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as PollState;
  } catch {
    return { seen: {} };
  }
}

function savePollState(workdir: string, state: PollState): void {
  writeFileSync(join(workdir, '.gatekeeper-state.json'), JSON.stringify(state, null, 2), 'utf8');
}

/** Poll GitHub for open PRs and review any new/updated ones. */
export async function pollLoop(
  repo: string,
  intervalMs: number,
  workdir: string,
): Promise<void> {
  const config = getConfig(workdir);
  if (!config.token) {
    throw new Error('Polling needs GITHUB_TOKEN. Set it in .env or the environment.');
  }
  const [owner, name] = repo.split('/');
  if (!owner || !name) throw new Error(`Bad repo: ${repo} (want owner/name)`);
  const state = loadPollState(workdir);
  console.log(`Polling ${repo} every ${intervalMs / 1000}s (dry-run: ${config.dryRun})`);

  const tick = async () => {
    try {
      const prs = await listOpenPrs(owner, name, config.token);
      for (const pr of prs) {
        const key = `${repo}#${pr.number}`;
        if (state.seen[key] === pr.headSha) continue; // already reviewed
        console.log(`New/updated PR #${pr.number}: ${pr.title}`);
        const full = await getPr(owner, name, pr.number, config.token);
        const input: ReviewInput = {
          repo,
          prNumber: pr.number,
          base: full.baseRef,
          head: full.headSha,
          title: full.title,
          body: full.body ?? undefined,
          dryRun: config.dryRun,
          token: config.token,
        };
        const result = await runReview(input, { workdir, tracesDir: config.tracesDir });
        console.log(`PR #${pr.number} → ${result.verdict} (${result.runId})`);
        state.seen[key] = pr.headSha;
        savePollState(workdir, state);
      }
    } catch (err) {
      console.error(`poll tick failed: ${String(err)}`);
    }
  };
  await tick();
  setInterval(() => void tick(), intervalMs);
}
