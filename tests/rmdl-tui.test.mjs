import test from 'node:test';
import assert from 'node:assert/strict';
import {PassThrough} from 'node:stream';
import {
  MANAGED_BEGIN,
  MANAGED_END,
  mergeManagedEntry,
  mergeOpencode,
} from '../scripts/agent-files.mjs';
import {nextIndex, select} from '../scripts/tui.mjs';

function fakeInput() {
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => input;
  input.resume = () => input;
  input.pause = () => input;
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
  assert.match(text(), /❯/);
  assert.match(text(), /仅 omp/);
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
