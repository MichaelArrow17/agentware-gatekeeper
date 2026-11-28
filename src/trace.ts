// JSONL audit trace: every run appends one line per stage/event.
// A trace is the evidence that the run was real and unattended.

import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface TraceEvent {
  ts: string;
  runId: string;
  stage: string;
  event: string;
  data?: Record<string, unknown>;
}

export class TraceWriter {
  readonly runId: string;
  readonly file: string;

  constructor(runId: string, tracesDir: string) {
    this.runId = runId;
    mkdirSync(tracesDir, { recursive: true });
    this.file = join(tracesDir, `${runId}.jsonl`);
    writeFileSync(this.file, '', 'utf8');
  }

  log(stage: string, event: string, data?: Record<string, unknown>): void {
    const entry: TraceEvent = {
      ts: new Date().toISOString(),
      runId: this.runId,
      stage,
      event,
      ...(data ? { data } : {}),
    };
    appendFileSync(this.file, JSON.stringify(entry) + '\n', 'utf8');
  }
}

/** Live status view: a small JSON file the webhook server and the CLI read. */
export interface RunStatus {
  runId: string | null;
  stage: string;
  state: 'idle' | 'running' | 'done' | 'failed' | 'killed';
  startedAt: string | null;
  updatedAt: string;
  verdict?: string;
  detail?: string;
}

export class StatusStore {
  readonly file: string;
  private status: RunStatus;

  constructor(tracesDir: string) {
    mkdirSync(tracesDir, { recursive: true });
    this.file = join(tracesDir, 'status.json');
    this.status = {
      runId: null,
      stage: 'idle',
      state: 'idle',
      startedAt: null,
      updatedAt: new Date().toISOString(),
    };
    if (!existsSync(this.file)) this.flush();
    else {
      try {
        const prev = JSON.parse(readFileSync(this.file, 'utf8') || '{}') as Partial<RunStatus>;
        this.status = { ...this.status, ...prev };
      } catch {
        this.flush();
      }
    }
  }

  update(patch: Partial<RunStatus>): void {
    this.status = {
      ...this.status,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.flush();
  }

  get(): RunStatus {
    return { ...this.status };
  }

  private flush(): void {
    writeFileSync(this.file, JSON.stringify(this.status, null, 2), 'utf8');
  }
}
