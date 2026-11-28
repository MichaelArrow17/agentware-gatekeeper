// Kill switch: halts a run at the next stage boundary.
// Sources, in order: GATEKEEPER_KILL=1 env var, or a `.gatekeeper-kill`
// file in the working directory (created by `gatekeeper kill` or by
// POST /kill on the webhook server). Checking is cheap; the review loop
// calls checkKill() before every stage.

import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export class KillRequested extends Error {
  constructor() {
    super('Kill switch engaged — run halted at stage boundary');
    this.name = 'KillRequested';
  }
}

export function isKillRequested(workdir: string): boolean {
  if (process.env.GATEKEEPER_KILL === '1') return true;
  return existsSync(join(workdir, '.gatekeeper-kill'));
}

export function checkKill(workdir: string): void {
  if (isKillRequested(workdir)) throw new KillRequested();
}

/** Arm the kill switch for the working directory. */
export function armKill(workdir: string): void {
  writeFileSync(
    join(workdir, '.gatekeeper-kill'),
    `armed at ${new Date().toISOString()}\n`,
    'utf8',
  );
}

/** Disarm after a run ends (a killed run must be re-armed deliberately). */
export function disarmKill(workdir: string): void {
  rmSync(join(workdir, '.gatekeeper-kill'), { force: true });
}
