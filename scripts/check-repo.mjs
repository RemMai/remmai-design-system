#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
const root = process.cwd();
const required = [
  'README.md', 'RMDL.md', 'AGENTS.md', 'CLAUDE.md',
  'docs/06-跨Agent统一接入.md', 'docs/07-组件注册晋升.md',
  'docs/08-私有包发布与升级.md', 'docs/09-GitHub私有仓库初始化.md',
  'docs/10-业务项目接入.md', 'docs/11-视觉与工程验收.md',
  'registry/components.json', 'scripts/rmdl.mjs',
  'templates/project/AGENTS.md', 'templates/project/CLAUDE.md',
  'policy/session-baseline.md', 'opencode.json', 'templates/project/opencode.json',
  '.omp/AGENTS.md', 'templates/project/.omp/AGENTS.md',
  'docs/16-产品版本与构建标识.md',
  'docs/17-最小改动与反过度工程.md',
  'docs/18-人性化交互与操作Skills.md',
  'scripts/check-minimal-diff.mjs',
  'tests/rmdl-minimal.test.mjs',
  'scripts/bootstrap.mjs', 'rmdl.cmd', 'tests/rmdl-bootstrap.test.mjs',
  'package.json', 'VERSION', 'bin/rem.mjs', 'scripts/npm-mode.mjs',
  'scripts/prepack.mjs', 'tests/rmdl-npm.test.mjs',
  'scripts/tui.mjs', 'scripts/agent-files.mjs', 'scripts/global-agent.mjs',
  'scripts/project-selection.mjs',
  'tests/rmdl-tui.test.mjs',
];
const problems = [];
for (const file of required) if (!fs.existsSync(path.join(root, file))) problems.push(`Missing file: ${file}`);
let pkg;
try { pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')); }
catch (e) { problems.push(`package.json: ${e.message}`); }
if (pkg) {
  const version = fs.existsSync(path.join(root, 'VERSION')) ? fs.readFileSync(path.join(root, 'VERSION'), 'utf8').trim() : '';
  if (pkg.name !== 'rem-ai-design') problems.push(`package.json name must stay rem-ai-design (got ${pkg.name})`);
  if (pkg.version !== version) problems.push(`package.json version ${pkg.version} != VERSION ${version}`);
  if (!pkg.bin?.remdl || !pkg.bin?.rem) problems.push('package.json: bin must expose both remdl and rem');
  for (const file of ['scripts/npm-mode.mjs', 'scripts/agent-files.mjs', 'scripts/global-agent.mjs', 'scripts/tui.mjs', 'scripts/project-selection.mjs']) {
    if (!Array.isArray(pkg.files) || !pkg.files.includes(file)) problems.push(`package.json: files must ship ${file}`);
  }
  if (!Array.isArray(pkg.files) || !pkg.files.includes('standard/')) problems.push('package.json: files must ship the standard/ snapshot');
  if (!String(pkg.scripts?.['check:diff'] ?? '').includes('check-minimal-diff.mjs')) problems.push('package.json: check:diff must run scripts/check-minimal-diff.mjs');
  if (!String(pkg.scripts?.test ?? '').includes('rmdl-minimal.test.mjs')) problems.push('package.json: test must include tests/rmdl-minimal.test.mjs');
}
for (const [file, needle] of [
  ['AGENTS.md', 'docs/17-最小改动与反过度工程.md'],
  ['AGENTS.md', 'docs/18-人性化交互与操作Skills.md'],
  ['RMDL.md', 'docs/18-人性化交互与操作Skills.md'],
  ['policy/session-baseline.md', 'check-minimal-diff.mjs'],
  ['policy/session-baseline.md', 'docs/18-人性化交互与操作Skills.md'],
  ['templates/project/AGENTS.md', 'check-minimal-diff.mjs'],
  ['templates/project/AGENTS.md', 'docs/18-人性化交互与操作Skills.md'],
  ['docs/17-最小改动与反过度工程.md', 'check-minimal-diff.mjs'],
  ['docs/18-人性化交互与操作Skills.md', 'prefers-reduced-motion'],
]) {
  try {
    if (!fs.readFileSync(path.join(root, file), 'utf8').includes(needle)) problems.push(`${file}: missing policy reference (${needle})`);
  } catch (e) { problems.push(`${file}: ${e.message}`); }
}
try {
  const tokens = fs.readFileSync(path.join(root, 'packages/tokens/rmdl-colors.css'), 'utf8');
  for (const token of ['--rmdl-motion-instant', '--rmdl-motion-fast', '--rmdl-motion-normal', '--rmdl-motion-slow', '--rmdl-ease-standard', '--rmdl-ease-enter', '--rmdl-ease-exit']) {
    if (!tokens.includes(token)) problems.push(`packages/tokens/rmdl-colors.css: missing ${token}`);
  }
  if (!tokens.includes('prefers-reduced-motion')) problems.push('packages/tokens/rmdl-colors.css: missing prefers-reduced-motion fallback');
} catch (e) { problems.push(`packages/tokens/rmdl-colors.css: ${e.message}`); }
for (const [file, baseline] of [['opencode.json', 'policy/session-baseline.md'], ['templates/project/opencode.json', 'vendor/rmdl/policy/session-baseline.md']]) {
  try {
    const config = JSON.parse(fs.readFileSync(path.join(root, file), 'utf8'));
    if (!config.instructions?.includes(baseline)) problems.push(`${file}: missing baseline instructions`);
  } catch (e) { problems.push(`${file}: ${e.message}`); }
}
for (const [file, baseline] of [['.omp/AGENTS.md', '../policy/session-baseline.md'], ['templates/project/.omp/AGENTS.md', '../vendor/rmdl/policy/session-baseline.md']]) {
  try {
    const text = fs.readFileSync(path.join(root, file), 'utf8');
    if (!text.includes('../AGENTS.md')) problems.push(`${file}: missing ../AGENTS.md import`);
    if (!text.includes(baseline)) problems.push(`${file}: missing ${baseline} import`);
  } catch (e) { problems.push(`${file}: ${e.message}`); }
}
let registry;
try { registry = JSON.parse(fs.readFileSync(path.join(root, 'registry/components.json'), 'utf8')); }
catch (e) { problems.push(`Registry invalid JSON: ${e.message}`); }
if (registry) {
  const statuses = new Set(['proposed', 'candidate', 'approved', 'deprecated', 'retired']);
  const ids = new Set();
  if (!Array.isArray(registry.components)) problems.push('registry.components must be an array');
  for (const c of Array.isArray(registry.components) ? registry.components : []) {
    if (!c.id || typeof c.id !== 'string' || ids.has(c.id)) problems.push(`component id missing/duplicate: ${c.id}`);
    ids.add(c.id);
    if (!statuses.has(c.status)) problems.push(`${c.id}: invalid status ${c.status}`);
    if (c.status === 'approved') {
      if (!(typeof c.package === 'string' && typeof c.export === 'string' && typeof c.version === 'string' && typeof c.ownerApproval === 'string' && c.ownerApproval.startsWith('https://'))) {
        problems.push(`${c.id}: approved requires package/export/version/ownerApproval URL`);
      }
    }
    if (c.status === 'proposed' && c.version !== null) problems.push(`${c.id}: proposed must not claim released version`);
  }
}
if (problems.length) {
  console.error('RMDL repository checks FAILED:');
  for (const item of problems) console.error(' - ' + item);
  process.exitCode = 1;
} else console.log('RMDL repository checks PASS: required files and registry invariants verified. This is not a UI build/visual test.');
