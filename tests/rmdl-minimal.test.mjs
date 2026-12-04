import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {
  addedDependencies,
  analyzeChanges,
  globMatch,
  parseUnifiedDiff,
} from '../scripts/check-minimal-diff.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const guard = path.join(here, '../scripts/check-minimal-diff.mjs');
const cleanConfig = {ignore: [], allowNewFiles: []};
const roots = [];

function change(file, added, deleted = 0, extra = {}) {
  return {path: file, added, deleted, addedLines: [], isNew: false, isRename: false, ...extra};
}

function signals(result) {
  return result.findings.map(finding => finding.signal);
}

test('glob matching supports **, single * and exact paths', () => {
  assert.equal(globMatch('**/package-lock.json', 'apps/web/package-lock.json'), true);
  assert.equal(globMatch('package-lock.json', 'apps/web/package-lock.json'), false);
  assert.equal(globMatch('apps/*/package.json', 'apps/web/package.json'), true);
  assert.equal(globMatch('apps/*/package.json', 'apps/web/nested/package.json'), false);
});

test('small focused change has no signals', () => {
  const result = analyzeChanges([change('apps/web/src/users.ts', 3, 1, {addedLines: ['const x = 1;']})], cleanConfig);
  assert.equal(result.score, 0);
  assert.deepEqual(result.findings, []);
});

test('symmetric whole-file rewrite is flagged', () => {
  const result = analyzeChanges([change('apps/web/src/users.ts', 40, 38)], cleanConfig);
  assert.ok(signals(result).includes('whole-file-rewrite'));
});

test('large documentation rewrite is not treated as code rewrite', () => {
  const result = analyzeChanges([change('docs/guide.md', 200, 190)], cleanConfig);
  assert.equal(result.score, 0);
});

test('scope creep counts non-document files', () => {
  const changes = Array.from({length: 9}, (_, index) => change(`apps/web/src/module-${index}.ts`, 1, 0));
  const result = analyzeChanges(changes, cleanConfig);
  assert.ok(signals(result).includes('scope-creep'));
  const docs = Array.from({length: 9}, (_, index) => change(`docs/page-${index}.md`, 5, 0));
  assert.equal(analyzeChanges(docs, cleanConfig).score, 0);
});

test('bloated comment block is flagged', () => {
  const addedLines = Array.from({length: 12}, (_, index) => ` * line ${index}`);
  const result = analyzeChanges([change('apps/web/src/users.ts', 12, 0, {addedLines})], cleanConfig);
  assert.ok(signals(result).includes('bloated-comments'));
});

test('excessive error handling is flagged only above the ratio', () => {
  const heavy = ['try {', '  run();', '} catch (error) {', '  throw error;', '}', 'finally { done(); }'];
  const flagged = analyzeChanges([change('apps/web/src/users.ts', heavy.length, 0, {addedLines: heavy})], cleanConfig);
  assert.ok(signals(flagged).includes('error-handling'));
  const light = [...Array.from({length: 20}, (_, index) => `const v${index} = ${index};`), 'throw new Error("x");'];
  const clean = analyzeChanges([change('apps/web/src/users.ts', light.length, 0, {addedLines: light})], cleanConfig);
  assert.ok(!signals(clean).includes('error-handling'));
});

test('runtime type-check bloat is flagged', () => {
  const addedLines = ['typeof a === "string"', 'b instanceof Date', 'Array.isArray(c)'];
  const result = analyzeChanges([change('apps/web/src/users.ts', 3, 0, {addedLines})], cleanConfig);
  assert.ok(signals(result).includes('type-checks'));
});

test('speculative abstraction is high severity', () => {
  const result = analyzeChanges([change('apps/web/src/users.ts', 10, 0, {
    addedLines: ['export class UserSyncStrategy {', '}'],
  })], cleanConfig);
  const finding = result.findings.find(item => item.signal === 'speculative-abstraction');
  assert.ok(finding);
  assert.equal(finding.severity, 2);
});

test('TODO and debug leftovers are flagged', () => {
  const result = analyzeChanges([change('apps/web/src/users.ts', 2, 0, {
    addedLines: ['// TODO: remove later', 'console.log("debug")'],
  })], cleanConfig);
  assert.ok(signals(result).includes('todo-comments'));
  assert.ok(signals(result).includes('debug-leftovers'));
});

test('scripts may legitimately log to the console', () => {
  const result = analyzeChanges([change('scripts/tool.mjs', 1, 0, {addedLines: ['console.log("ok")']})], cleanConfig);
  assert.ok(!signals(result).includes('debug-leftovers'));
});

test('newly created code file is reported', () => {
  const result = analyzeChanges([change('apps/web/src/extra.ts', 20, 0, {isNew: true})], cleanConfig);
  assert.ok(signals(result).includes('new-files'));
});

test('ignored paths are excluded', () => {
  const result = analyzeChanges([
    change('package-lock.json', 500, 400),
    change('standard/AGENTS.md', 100, 100),
  ], {ignore: ['package-lock.json', 'standard/**'], allowNewFiles: []});
  assert.equal(result.score, 0);
});

test('only genuinely new package dependencies are reported', () => {
  const before = {dependencies: {react: '^19.0.0', vite: '^7.0.0'}};
  const after = {dependencies: {react: '^19.1.0', vite: '^7.0.0', lodash: '^4.17.21'}};
  assert.deepEqual(addedDependencies(before, after), [
    {section: 'dependencies', name: 'lodash', range: '^4.17.21'},
  ]);
  const result = analyzeChanges(
    [change('apps/web/package.json', 2, 1)],
    cleanConfig,
    [{file: 'apps/web/package.json', packages: [{section: 'dependencies', name: 'lodash', range: '^4.17.21'}]}],
  );
  assert.ok(signals(result).includes('new-dependency'));
});

test('unified diff parser tracks new files and added lines', () => {
  const text = [
    'diff --git a/src/a.ts b/src/a.ts',
    '--- /dev/null',
    '+++ b/src/a.ts',
    '@@ -0,0 +1,2 @@',
    '+first',
    '+second',
    'diff --git a/src/b.ts b/src/b.ts',
    '--- a/src/b.ts',
    '+++ b/src/b.ts',
    '@@ -1 +1 @@',
    '-old',
    '+new',
  ].join('\n');
  const files = parseUnifiedDiff(text);
  assert.equal(files.get('src/a.ts').isNew, true);
  assert.deepEqual(files.get('src/a.ts').addedLines, ['first', 'second']);
  assert.equal(files.get('src/b.ts').isNew, false);
});

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rmdl-minimal-'));
  roots.push(root);
  const git = (...args) => {
    const result = spawnSync('git', ['-C', root, ...args], {encoding: 'utf8'});
    assert.equal(result.status, 0, result.stderr);
  };
  git('init');
  return {root, git};
}

test('CLI enforces the threshold on working-tree rewrites', () => {
  const {root, git} = fixture();
  const file = path.join(root, 'app.ts');
  const original = Array.from({length: 60}, (_, index) => `const line${index} = ${index};`).join('\n');
  fs.writeFileSync(file, original);
  git('add', '.');
  git('-c', 'user.name=RMDL Test', '-c', 'user.email=rmdl-test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture');

  fs.writeFileSync(file, Array.from({length: 60}, (_, index) => `const changed${index} = ${index};`).join('\n'));
  const failed = spawnSync(process.execPath, [guard, '--working', '--enforce', '--threshold', '1'], {cwd: root, encoding: 'utf8'});
  assert.equal(failed.status, 1, failed.stderr);
  assert.match(failed.stdout, /whole-file-rewrite/);

  fs.writeFileSync(file, `${original}\nexport {};`);
  const passed = spawnSync(process.execPath, [guard, '--working', '--enforce', '--threshold', '1'], {cwd: root, encoding: 'utf8'});
  assert.equal(passed.status, 0, passed.stderr);
});

test('CLI emits machine-readable JSON', () => {
  const {root, git} = fixture();
  const file = path.join(root, 'app.ts');
  fs.writeFileSync(file, 'const a = 1;\n');
  git('add', '.');
  git('-c', 'user.name=RMDL Test', '-c', 'user.email=rmdl-test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture');
  fs.writeFileSync(file, 'const a = 1;\n// TODO: cleanup\n');
  fs.writeFileSync(path.join(root, 'extra.ts'), Array.from({length: 20}, (_, index) => `const extra${index} = ${index};`).join('\n'));
  const result = spawnSync(process.execPath, [guard, '--working', '--json'], {cwd: root, encoding: 'utf8'});
  assert.equal(result.status, 0, result.stderr);
  const report = JSON.parse(result.stdout);
  assert.equal(report.mode, 'working');
  assert.ok(report.findings.some(finding => finding.signal === 'todo-comments'));
  assert.ok(report.findings.some(finding => finding.signal === 'new-files'));
});

process.on('exit', () => roots.forEach(root => fs.rmSync(root, {recursive: true, force: true})));
