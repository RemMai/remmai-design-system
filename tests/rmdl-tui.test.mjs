import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {
  MANAGED_BEGIN,
  MANAGED_END,
  mergeManagedEntry,
  mergeOpencode,
} from '../scripts/agent-files.mjs';
import {ask, nextIndex, select} from '../scripts/tui.mjs';
import {buildProjectConfig, validateDefinition, validateSelection} from '../scripts/project-selection.mjs';

function fakeInput() {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => input;
  input.resume = () => input;
  input.pause = () => input;
  return input;
}

function ttyInput() {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => input;
  return input;
}

function fakeOutput() {
  const output = new PassThrough();
  output.isTTY = true;
  let text = '';
  output.on('data', chunk => { text += chunk.toString(); });
  return {output, text: () => text};
}

test('nextIndex wraps with arrows and supports home/end', () => {
  assert.equal(nextIndex(0, 3, 'down'), 1);
  assert.equal(nextIndex(2, 3, 'down'), 0);
  assert.equal(nextIndex(0, 3, 'up'), 2);
  assert.equal(nextIndex(1, 3, 'home'), 0);
  assert.equal(nextIndex(1, 3, 'end'), 2);
  assert.equal(nextIndex(1, 3, 'x'), 1);
});

test('select moves with arrow keys and returns the chosen value', async () => {
  const input = fakeInput();
  const {output, text} = fakeOutput();
  const pending = select({
    title: 'Agent 规则',
    options: [
      {value: 'all', label: 'omp + OpenCode', hint: '全部'},
      {value: 'omp', label: '仅 omp', hint: '精简'},
    ],
    input,
    output,
  });
  input.emit('keypress', '\x1b[B', {name: 'down'});
  input.emit('keypress', '\r', {name: 'return'});
  assert.equal(await pending, 'omp');
  assert.match(text(), /Agent 规则/);
  assert.doesNotMatch(text(), /❯/);
  assert.match(text(), /仅 omp/);
  const plain = text().replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  const optionLines = plain.split('\n').filter(line => /^\s*\d+\s/.test(line));
  const selected = optionLines.filter(line => line.includes('仅 omp')).at(-1);
  const other = optionLines.filter(line => line.includes('omp + OpenCode')).at(-1);
  assert.equal(selected.indexOf('仅 omp'), other.indexOf('omp + OpenCode'));
});

test('select supports number shortcuts and Escape cancellation', async () => {
  const input = fakeInput();
  const first = fakeOutput();
  const pending = select({
    title: '检查范围',
    options: [
      {value: 'standard', label: '仅标准门禁'},
      {value: 'project', label: '标准 + 工程检查'},
    ],
    input,
    output: first.output,
  });
  input.emit('keypress', '2', {name: '2'});
  assert.equal(await pending, 'project');

  const secondInput = fakeInput();
  const second = fakeOutput();
  const cancelled = select({
    title: '检查范围',
    options: [{value: 'standard', label: '仅标准门禁'}],
    input: secondInput,
    output: second.output,
  });
  secondInput.emit('keypress', '\x1b', {name: 'escape'});
  assert.equal(await cancelled, null);
});

test('ask resolves typed input and falls back to the default', async () => {
  const input = ttyInput();
  const {output} = fakeOutput();
  const pending = ask('项目目录', {defaultValue: 'D:/work', input, output});
  input.write('\n');
  assert.equal(await pending, 'D:/work');

  const typedInput = ttyInput();
  const typed = ask('项目目录', {defaultValue: 'D:/work', input: typedInput, output: fakeOutput().output});
  typedInput.write('  E:/repo  \n');
  assert.equal(await typed, 'E:/repo');
});

test('selection builder keeps the governance contract', () => {
  const config = buildProjectConfig({
    operation: 'new',
    projectName: 'Blog',
    selection: {
      productType: 'content', frontendMode: 'engineered', frontendFramework: 'vite',
      backendLanguage: 'dotnet', productionDatabase: 'postgresql', auth: 'rmdl-auth',
      deployment: 'docker', migrationStrategy: 'not-applicable',
    },
  });
  assert.equal(config.standardVersion, '0.3.0');
  assert.equal(config.selection.orm, 'freesql');
  assert.equal(config.versioning.frontendPlacement, 'changelog-page');
  assert.deepEqual(validateDefinition(config), []);
  assert.match(validateSelection(config).join('\n'), /未锁定/);

  const service = buildProjectConfig({
    operation: 'refactor',
    projectName: 'Svc',
    selection: {
      productType: 'service', frontendMode: 'none', frontendFramework: 'none',
      backendLanguage: 'node', productionDatabase: 'postgresql', auth: 'none',
      deployment: 'linux', migrationStrategy: 'incremental',
    },
  });
  assert.equal(service.versioning.frontendPlacement, 'none');
  assert.deepEqual(validateDefinition(service), []);
});

test('fullscreen select renders the working directory footer', async () => {
  const input = fakeInput();
  const {output, text} = fakeOutput();
  output.rows = 20;
  output.columns = 80;
  const pending = select({
    title: '技术选型',
    options: [
      {value: 'new', label: '新建项目', hint: '全新工程'},
      {value: 'refactor', label: '重构现有项目', hint: '先审计'},
    ],
    fullscreen: true,
    status: 'D:/RemMaiCodes/RemMai_Blog_V2',
    content: ['  环境  Node.js v26'],
    input,
    output,
  });
  input.emit('keypress', '1', {name: '1'});
  assert.equal(await pending, 'new');
  assert.match(text(), /技术选型/);
  assert.match(text(), /新建项目/);
  assert.match(text(), /D:\/RemMaiCodes\/RemMai_Blog_V2/);
  assert.ok(text().indexOf('Node.js v26') < text().indexOf('新建项目'));
});

test('managed merge preserves user content and stays idempotent', () => {
  const incoming = '# RMDL policy\n\nRead the baseline.\n';
  const custom = '# My rules\n\nKeep me.\n';
  const merged = mergeManagedEntry(custom, null, incoming);
  assert.match(merged, /# My rules/);
  assert.match(merged, /Keep me\./);
  assert.ok(merged.includes(MANAGED_BEGIN));
  assert.ok(merged.includes(MANAGED_END));

  const refreshed = mergeManagedEntry(merged, null, '# RMDL policy v2\n');
  assert.equal(refreshed.split(MANAGED_BEGIN).length - 1, 1);
  assert.match(refreshed, /# My rules/);
  assert.match(refreshed, /v2/);
  assert.doesNotMatch(refreshed, /Read the baseline/);
});

test('managed merge replaces an untouched previous template wholesale', () => {
  const previous = '# Template v1\n';
  const next = '# Template v2\n';
  assert.equal(mergeManagedEntry(previous, previous, next), next);
  assert.equal(mergeManagedEntry(null, previous, next), next);
});

test('opencode merge keeps unrelated settings and deduplicates instructions', () => {
  const existing = JSON.stringify({model: 'custom/model', instructions: ['custom.md', 'vendor/rmdl/policy/session-baseline.md']});
  const template = JSON.stringify({$schema: 'https://opencode.ai/config.json', instructions: ['vendor/rmdl/policy/session-baseline.md']});
  const merged = JSON.parse(mergeOpencode(existing, template));
  assert.equal(merged.model, 'custom/model');
  assert.equal(merged.$schema, 'https://opencode.ai/config.json');
  assert.deepEqual(merged.instructions, ['custom.md', 'vendor/rmdl/policy/session-baseline.md']);
  assert.throws(() => mergeOpencode('{ not json', template), /不是有效 JSON/);
});
