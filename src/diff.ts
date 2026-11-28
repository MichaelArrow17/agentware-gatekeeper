// Unified-diff parser. Turns `git diff` output into structured hunks so the
// scanners can work on added lines only, and so review comments can be
// attached to exact new-file line numbers.

export interface DiffLine {
  type: 'add' | 'del' | 'ctx';
  oldLine: number | null;
  newLine: number | null;
  text: string;
}

export interface DiffHunk {
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface DiffFile {
  path: string;
  oldPath: string | null;
  status: 'added' | 'deleted' | 'modified' | 'renamed';
  hunks: DiffHunk[];
  /** Added lines with their new-file line numbers. */
  addedLines: Array<{ line: number; text: string }>;
}

const DIFF_FILE_RE = /^diff --git a\/(.*) b\/(.*)$/;
const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;

export function parseDiff(diffText: string): DiffFile[] {
  const files: DiffFile[] = [];
  let current: DiffFile | null = null;
  let hunk: DiffHunk | null = null;
  let oldLine = 0;
  let newLine = 0;

  const finishFile = () => {
    if (current) files.push(current);
    current = null;
    hunk = null;
  };

  for (const raw of diffText.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const fileMatch = DIFF_FILE_RE.exec(line);
    if (fileMatch) {
      finishFile();
      current = {
        path: fileMatch[2],
        oldPath: fileMatch[1] === fileMatch[2] ? null : fileMatch[1],
        status: 'modified',
        hunks: [],
        addedLines: [],
      };
      continue;
    }
    if (!current) continue;
    if (line.startsWith('new file mode')) {
      current.status = 'added';
      continue;
    }
    if (line.startsWith('deleted file mode')) {
      current.status = 'deleted';
      continue;
    }
    if (line.startsWith('rename from')) {
      current.status = 'renamed';
      current.oldPath = line.slice('rename from '.length);
      continue;
    }
    const hunkMatch = HUNK_RE.exec(line);
    if (hunkMatch) {
      oldLine = parseInt(hunkMatch[1], 10);
      newLine = parseInt(hunkMatch[2], 10);
      hunk = { oldStart: oldLine, newStart: newLine, lines: [] };
      current.hunks.push(hunk);
      continue;
    }
    if (!hunk) continue;
    if (line.startsWith('+++') || line.startsWith('---')) continue;
    if (line.startsWith('\\')) continue; // "\ No newline at end of file"
    const first = line[0];
    if (first === '+') {
      const text = line.slice(1);
      hunk.lines.push({ type: 'add', oldLine: null, newLine, text });
      current.addedLines.push({ line: newLine, text });
      newLine++;
    } else if (first === '-') {
      hunk.lines.push({ type: 'del', oldLine, newLine: null, text: line.slice(1) });
      oldLine++;
    } else {
      // Context line (starts with a space) or empty line.
      hunk.lines.push({ type: 'ctx', oldLine, newLine, text: line.slice(1) });
      oldLine++;
      newLine++;
    }
  }
  finishFile();
  return files;
}

/** All added lines across all files, as "file:line: text" for scanning. */
export function allAddedLines(files: DiffFile[]): Array<{ file: string; line: number; text: string }> {
  const out: Array<{ file: string; line: number; text: string }> = [];
  for (const f of files) {
    for (const a of f.addedLines) out.push({ file: f.path, line: a.line, text: a.text });
  }
  return out;
}

/** True if the given file+line is an added line in the diff. */
export function isAddedLine(files: DiffFile[], file: string, line: number): boolean {
  const f = files.find((d) => d.path === file);
  return !!f && f.addedLines.some((a) => a.line === line);
}

/** Nearest added line at or after `line` in the same file (for anchoring a
 *  comment when a finding points at a context line). */
export function nearestAddedLine(
  files: DiffFile[],
  file: string,
  line: number,
): number | null {
  const f = files.find((d) => d.path === file);
  if (!f || f.addedLines.length === 0) return null;
  const after = f.addedLines.filter((a) => a.line >= line);
  if (after.length > 0) return after[0].line;
  return f.addedLines[f.addedLines.length - 1].line;
}
