// GitHub API client (plain fetch, no dependencies). Every call is gated:
// without a token the agent runs in dry-run mode and only reports what it
// WOULD post. Nothing here merges, pushes, or force-pushes — the client
// only exposes read + review-comment + label calls.

import type { ReviewComment } from './types.js';

const API = 'https://api.github.com';

export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(`GitHub API ${status}: ${message}`);
    this.name = 'GitHubError';
    this.status = status;
  }
}

async function ghFetch(
  path: string,
  token: string,
  init: RequestInit = {},
): Promise<unknown> {
  const res = await fetch(`${API}${path}`, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'gatekeeper-agentware-2026',
      Authorization: `Bearer ${token}`,
      ...(init.headers ?? {}),
    },
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new GitHubError(res.status, text.slice(0, 500) || res.statusText);
  }
  if (res.status === 204) return null;
  return res.json() as Promise<unknown>;
}

export interface PrInfo {
  number: number;
  title: string;
  body: string | null;
  baseSha: string;
  headSha: string;
  baseRef: string;
  headRef: string;
  state: string;
}

export interface PrFile {
  filename: string;
  status: string;
  patch?: string;
  additions: number;
  deletions: number;
}

export async function getPr(
  owner: string,
  repo: string,
  prNumber: number,
  token: string,
): Promise<PrInfo> {
  const p = (await ghFetch(`/repos/${owner}/${repo}/pulls/${prNumber}`, token)) as {
    number: number;
    title: string;
    body: string | null;
    state: string;
    base: { sha: string; ref: string };
    head: { sha: string; ref: string };
  };
  return {
    number: p.number,
    title: p.title,
    body: p.body,
    baseSha: p.base.sha,
    headSha: p.head.sha,
    baseRef: p.base.ref,
    headRef: p.head.ref,
    state: p.state,
  };
}

export async function listPrFiles(
  owner: string,
  repo: string,
  prNumber: number,
  token: string,
): Promise<PrFile[]> {
  const files = (await ghFetch(
    `/repos/${owner}/${repo}/pulls/${prNumber}/files?per_page=100`,
    token,
  )) as PrFile[];
  return files;
}

/** Rebuild a parseable unified diff from the files API (patch fields). */
export function filesToDiff(files: PrFile[]): string {
  const parts: string[] = [];
  for (const f of files) {
    if (!f.patch) continue;
    parts.push(`diff --git a/${f.filename} b/${f.filename}`);
    parts.push(`--- a/${f.filename}`);
    parts.push(`+++ b/${f.filename}`);
    parts.push(f.patch);
  }
  return parts.join('\n');
}

/** Download the PR head as a tarball and return the raw bytes. */
export async function downloadHeadTarball(
  owner: string,
  repo: string,
  sha: string,
  token: string,
): Promise<Buffer> {
  const res = await fetch(`${API}/repos/${owner}/${repo}/tarball/${sha}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'gatekeeper-agentware-2026',
      Authorization: `Bearer ${token}`,
    },
  });
  if (!res.ok) {
    throw new GitHubError(res.status, `tarball download failed: ${res.statusText}`);
  }
  return Buffer.from(await res.arrayBuffer());
}

export interface PostResult {
  reviewId?: number;
  reviewUrl?: string;
  labelsApplied: string[];
}

/** Post a review (comments + body) and apply the verdict label. */
export async function postReview(
  owner: string,
  repo: string,
  prNumber: number,
  headSha: string,
  comments: ReviewComment[],
  body: string,
  verdictLabel: string,
  token: string,
): Promise<PostResult> {
  const review = (await ghFetch(`/repos/${owner}/${repo}/pulls/${prNumber}/reviews`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      commit_id: headSha,
      event: 'COMMENT',
      body,
      comments: comments.map((c) => ({ path: c.file, line: c.line, body: c.body })),
    }),
  })) as { id: number; html_url: string };
  await ghFetch(`/repos/${owner}/${repo}/issues/${prNumber}/labels`, token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ labels: [verdictLabel] }),
  });
  return { reviewId: review.id, reviewUrl: review.html_url, labelsApplied: [verdictLabel] };
}

export interface OpenPr {
  number: number;
  title: string;
  headSha: string;
  updatedAt: string;
}

export async function listOpenPrs(
  owner: string,
  repo: string,
  token: string,
): Promise<OpenPr[]> {
  const prs = (await ghFetch(
    `/repos/${owner}/${repo}/pulls?state=open&per_page=50`,
    token,
  )) as Array<{ number: number; title: string; head: { sha: string }; updated_at: string }>;
  return prs.map((p) => ({
    number: p.number,
    title: p.title,
    headSha: p.head.sha,
    updatedAt: p.updated_at,
  }));
}
