// Config: a tiny .env loader (no dependency) + typed access to settings.
// A missing .env is fine — defaults are dry-run and mock LLM.

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface GatekeeperConfig {
  token: string;
  repo: string;
  port: number;
  dryRun: boolean;
  llmMode: string;
  webhookSecret: string;
  workdir: string;
  tracesDir: string;
}

export function loadEnvFile(workdir: string): void {
  const envPath = join(workdir, '.env');
  if (!existsSync(envPath)) return;
  for (const line of readFileSync(envPath, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const value = trimmed.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (!(key in process.env)) process.env[key] = value;
  }
}

export function getConfig(workdir: string): GatekeeperConfig {
  loadEnvFile(workdir);
  const dryRunEnv = (process.env.GATEKEEPER_DRY_RUN ?? '1').trim();
  return {
    token: (process.env.GITHUB_TOKEN ?? '').trim(),
    repo: (process.env.GATEKEEPER_REPO ?? '').trim(),
    port: parseInt(process.env.GATEKEEPER_PORT ?? '8787', 10) || 8787,
    dryRun: dryRunEnv !== '0',
    llmMode: (process.env.GATEKEEPER_LLM ?? 'mock').trim().toLowerCase(),
    webhookSecret: (process.env.GATEKEEPER_WEBHOOK_SECRET ?? '').trim(),
    workdir,
    tracesDir: join(workdir, 'traces'),
  };
}
