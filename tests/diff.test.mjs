import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { parseDiff, isAddedLine, nearestAddedLine } from '../dist/diff.js';

const SAMPLE = `diff --git a/src/app.js b/src/app.js
--- a/src/app.js
+++ b/src/app.js
@@ -1,3 +1,4 @@
 const a = 1;
+const b = 2;
 const c = 3;
-const d = 4;
+const e = 5;
diff --git a/new.txt b/new.txt
new file mode 100644
--- /dev/null
+++ b/new.txt
@@ -0,0 +1,2 @@
+hello
+world
`;

describe('parseDiff', () => {
  it('parses files, hunks and added lines', () => {
    const files = parseDiff(SAMPLE);
    assert.equal(files.length, 2);
    assert.equal(files[0].path, 'src/app.js');
    assert.equal(files[0].status, 'modified');
    assert.equal(files[0].addedLines.length, 2);
    assert.deepEqual(files[0].addedLines[0], { line: 2, text: 'const b = 2;' });
    assert.equal(files[1].status, 'added');
    assert.equal(files[1].addedLines.length, 2);
  });

  it('identifies added lines and nearest anchors', () => {
    const files = parseDiff(SAMPLE);
    assert.equal(isAddedLine(files, 'src/app.js', 2), true);
    assert.equal(isAddedLine(files, 'src/app.js', 1), false);
    assert.equal(isAddedLine(files, 'src/app.js', 4), true);
    // line 3 is context; nearest added line at/after it is 4
    assert.equal(nearestAddedLine(files, 'src/app.js', 3), 4);
    assert.equal(nearestAddedLine(files, 'nope.js', 1), null);
  });

  it('returns empty for an empty diff', () => {
    assert.deepEqual(parseDiff(''), []);
  });
});
