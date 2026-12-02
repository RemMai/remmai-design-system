#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import readline from 'node:readline';
import os from 'node:os';
import {
  entryFilesFor,
  mergeManagedEntry,
  mergeOpencode,
  mergeableEntry,
  validateEntries,
} from './agent-files.mjs';
import {AGENT_CHOICES, agentLabel, resolveAgent, writeGlobalAgent} from './global-agent.mjs';
import {ask as askTui, canUseTui, error as uiError, intro, ok, select} from './tui.mjs';

const defaultRepository = 'https://github.com/RemMai/remmai-design-system.git';
const defaultBranch = 'main';
const baselineFiles = ['RMDL.md', 'policy/session-baseline.md', 'scripts/rmdl.mjs'];

function options(args) {
  const result = {root: '.', repository: defaultRepository, agent: null};
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--help' || arg === '-h') { result.help = true; continue; }
    if (!['--root', '--repository', '--ref', '--proxy', '--agent', '--action', '--checks', '--standard'].includes(arg)) throw new Error(`未知参数：${arg}`);
    const value = args[++i];
    if (!value || value.startsWith('-')) throw new Error(`${arg} 缺少有效参数`);
    result[arg.slice(2)] = value;
  }
  if (result.proxy && !/^https?:\/\//.test(result.proxy)) throw new Error('--proxy 使用 http:// 或 https:// URL');
  if (result.agent !== null && !['all', 'omp', 'opencode', 'skip'].includes(result.agent)) throw new Error('--agent 只能为 all、omp、opencode 或 skip');
  if (result.action && !['init', 'update', 'check', 'global', 'enable', 'disable'].includes(result.action)) throw new Error('--action 只能为 init、update、check、global、enable 或 disable');
  if (result.checks && !['standard', 'project'].includes(result.checks)) throw new Error('--checks 只能为 standard 或 project');
  return result;
}

/** Keep paths and revisions as arguments, never interpolate them into shell code. */
function git(root, args, proxy) {
  const config = proxy ? ['-c', `http.proxy=${proxy}`] : [];
  const result = spawnSync('git', [...config, '-C', root, ...args], {encoding: 'utf8', windowsHide: true});
  if (result.error) throw new Error(`无法启动 Git：${result.error.message}`);
  if (result.status !== 0) throw new Error(`Git ${args[0]} 失败：\n${result.stderr.trim() || result.stdout.trim()}`);
  return result.stdout.trim();
}

/** Follow the installer's named branch, but record the resolved commit in each product gitlink. */
function sourceRef(repository) {
  if (repository !== defaultRepository) return 'HEAD';
  const source = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  if (!fs.existsSync(path.join(source, 'RMDL.md')) || !fs.existsSync(path.join(source, '.git'))) return 'HEAD';
  const branch = git(source, ['rev-parse', '--abbrev-ref', 'HEAD']);
  return branch === 'HEAD' ? defaultBranch : branch;
}

function projectLauncher(root) {
  const launcher = process.env.RMDL_LAUNCHER_PATH;
  if (!launcher) return null;
  const file = path.resolve(launcher);
  if (path.dirname(file) !== root || path.basename(file).toLowerCase() !== 'rmdl.cmd') return null;
  const stat = fs.lstatSync(file, {throwIfNoEntry: false});
  if (!stat?.isFile() || stat.isSymbolicLink()) return null;
  return file;
}

function assertEmpty(root) {
  const stat = fs.lstatSync(root, {throwIfNoEntry: false});
  if (!stat) return;
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`目标必须是普通空目录：${root}`);
  const launcher = projectLauncher(root);
  const blocking = fs.readdirSync(root)
    .map(name => path.join(root, name))
    .filter(entry => entry !== launcher && !mergeableEntry(root, entry));
  if (blocking.length) {
    throw new Error(`目标目录不是空目录（仅允许 rmdl.cmd 与已有 Agent 入口参与合并），未覆盖任何文件：${root}`);
  }
}

function resolveCommit(source, ref, proxy) {
  // HEAD means remote default, never the detached commit currently pinned by the product.
  const candidates = ref === 'HEAD' ? ['refs/remotes/origin/HEAD'] : ref.startsWith('refs/')
    ? [ref] : [`refs/remotes/origin/${ref}`, ref];
  for (const candidate of candidates) {
    try { return git(source, ['rev-parse', '--verify', '--end-of-options', `${candidate}^{commit}`], proxy); }
    catch { /* Try the explicit remote-tracking branch before reporting a missing revision. */ }
  }
  throw new Error(`标准版本不存在或不是 commit：${ref}。请提供已存在的 Tag、分支或完整 commit。`);
}

function templates(source, commit, agent, base = {}) {
  for (const file of baselineFiles) git(source, ['cat-file', '-e', `${commit}:${file}`]);
  if (agent === 'skip') return {};
  const entries = entryFilesFor(agent);
  if (!entries.length) throw new Error(`未知 Agent 组合：${agent}`);
  const files = Object.fromEntries(entries.map(file => [file, git(source, ['show', `${commit}:templates/project/${file}`]) + '\n']));
  validateEntries(files);
  if (!base.root) return files;
  for (const [file, incoming] of Object.entries(files)) {
    if (file === 'opencode.json') continue;
    const target = path.join(base.root, file);
    const stat = fs.lstatSync(target, {throwIfNoEntry: false});
    if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error(`拒绝写入非普通文件：${file}`);
    const existing = stat ? fs.readFileSync(target, 'utf8') : null;
    let previous = null;
    if (base.previous) {
      try { previous = git(source, ['show', `${base.previous}:templates/project/${file}`]); }
      catch { /* 新入口文件：保留已有本地内容，只追加受管区块。 */ }
    }
    files[file] = mergeManagedEntry(existing, previous, incoming);
  }
  return files;
}

/** Prepare the entire checkout next to the destination before exposing any files in it. */
function bootstrap(config) {
  const root = path.resolve(config.root);
  assertEmpty(root);
  const parent = path.dirname(root);
  if (!fs.existsSync(parent)) throw new Error(`父目录不存在，请先创建：${parent}`);
  git(parent, ['--version']);
  const ref = config.ref ?? sourceRef(config.repository);
  const repository = /^(?:https?:\/\/|ssh:\/\/|git@)/.test(config.repository)
    ? config.repository : path.resolve(config.repository);
  const stage = fs.mkdtempSync(path.join(parent, '.rmdl-setup-'));
  const created = [];
  const entryBackups = new Map();
  const existed = fs.existsSync(root);
  const launcher = projectLauncher(root);
  try {
    console.log(`正在拉取 RMDL（${ref}）…`);
    git(stage, ['init', '-b', 'main']);
    git(stage, ['submodule', 'add', '--', repository, 'vendor/rmdl'], config.proxy);
    const source = path.join(stage, 'vendor/rmdl');
    const commit = resolveCommit(source, ref, config.proxy);
    git(source, ['checkout', '--no-overwrite-ignore', '--detach', commit]);
    const files = templates(source, commit, config.agent, {root});
    if (files['opencode.json'] && fs.existsSync(path.join(root, 'opencode.json'))) {
      files['opencode.json'] = mergeOpencode(fs.readFileSync(path.join(root, 'opencode.json'), 'utf8'), files['opencode.json']);
    }
    if (launcher) fs.copyFileSync(launcher, path.join(stage, path.basename(launcher)));
    fs.writeFileSync(path.join(stage, 'rmdl.bootstrap.json'), JSON.stringify({
      repository, requestedRef: ref, commit, agent: config.agent, state: 'awaiting-project-selection',
    }, null, 2) + '\n');
    fs.writeFileSync(path.join(stage, '.gitignore'), 'node_modules/\n**/bin/\n**/obj/\nbuild/\ndist/\n.env\n.env.*\n!.env.example\n');
    // Refresh the gitlink after selecting a non-default branch/tag.
    git(stage, ['add', '--', '.gitmodules', 'vendor/rmdl', 'rmdl.bootstrap.json', '.gitignore', ...(launcher ? [path.basename(launcher)] : [])]);
    assertEmpty(root);
    if (!existed) fs.mkdirSync(root);
    for (const name of fs.readdirSync(stage)) {
      const destination = path.join(root, name);
      if (destination === launcher) continue;
      if (fs.existsSync(destination)) throw new Error(`目标在安装过程中新增了文件，停止覆盖：${name}`);
      fs.renameSync(path.join(stage, name), destination);
      created.push(destination);
    }
    for (const file of Object.keys(files)) {
      const destination = path.join(root, file);
      const stat = fs.lstatSync(destination, {throwIfNoEntry: false});
      if (stat && (!stat.isFile() || stat.isSymbolicLink())) throw new Error(`拒绝写入非普通文件：${file}`);
      entryBackups.set(destination, stat ? fs.readFileSync(destination) : null);
      fs.mkdirSync(path.dirname(destination), {recursive: true});
      fs.writeFileSync(destination, files[file]);
    }
    if (Object.keys(files).length) git(root, ['add', '--', ...Object.keys(files)]);
    if (entryBackups.size) {
      // 用户已有内容在受管区块外保留；记录本次真实写入结果。
      for (const [file, previous] of entryBackups) if (previous !== null) console.log(`保留并合并已有入口：${path.relative(root, file)}`);
    }
    // Verify the submodule's relative Git paths still work after moving the checkout.
    if (git(path.join(root, 'vendor/rmdl'), ['rev-parse', 'HEAD']) !== commit) throw new Error('安装后的标准 commit 校验失败');
    const link = git(root, ['ls-files', '--stage', '--', 'vendor/rmdl']);
    if (!link.startsWith(`160000 ${commit} `)) throw new Error('标准 submodule gitlink 与实际 commit 不一致');
    console.log(`\nRMDL 接入完成：${root}\n标准 commit：${commit}`);
    console.log(`Agent 规则：${agentLabel(config.agent)}。文件已暂存，尚未创建提交或业务工程。`);
    if (config.agent !== 'skip') {
      const host = config.agent === 'opencode' ? 'OpenCode' : config.agent === 'omp' ? 'omp' : 'omp 或 OpenCode';
      console.log(`\n在此目录打开 ${host}，输入：请按 RMDL 标准引导我完成新项目选型。`);
    }
    console.log('也可以手动运行：node vendor/rmdl/scripts/rmdl.mjs init new --root .');
  } catch (error) {
    for (const [file, previous] of entryBackups) {
      if (previous === null) fs.rmSync(file, {force: true});
      else fs.writeFileSync(file, previous);
    }
    for (const file of created.reverse()) fs.rmSync(file, {recursive: true, force: true});
    for (const file of [...entryBackups.keys()].reverse()) {
      const parent = path.dirname(file);
      if (fs.existsSync(parent) && fs.readdirSync(parent).length === 0) fs.rmdirSync(parent);
    }
    if (!existed && fs.existsSync(root) && !fs.readdirSync(root).length) fs.rmdirSync(root);
    throw error;
  } finally {
    fs.rmSync(stage, {recursive: true, force: true});
  }
}

function readOptional(file) {
  const stat = fs.lstatSync(file, {throwIfNoEntry: false});
  if (!stat) return null;
  if (!stat.isFile() || stat.isSymbolicLink()) throw new Error(`拒绝覆盖非普通文件：${file}`);
  return fs.readFileSync(file);
}

function planRules(root, source, previous, next, agent) {
  if (agent === 'skip') return {};
  const alternate = ['opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc']
    .find(file => fs.existsSync(path.join(root, file)));
  if (alternate) {
    throw new Error(`发现其他 OpenCode 配置入口 ${alternate}；请先人工合并，或选择跳过 Agent 规则以仅更新标准。`);
  }
  const files = templates(source, next, agent, {root, previous});
  if (files['opencode.json']) {
    const existing = readOptional(path.join(root, 'opencode.json'));
    files['opencode.json'] = mergeOpencode(existing?.toString('utf8') ?? null, files['opencode.json']);
  }
  return files;
}

/** Fetch before modifying the working tree; restore prior bytes and checkout if application fails. */
function update(config) {
  const root = path.resolve(config.root);
  const source = path.join(root, 'vendor/rmdl');
  const recordPath = path.join(root, 'rmdl.bootstrap.json');
  const recordBytes = readOptional(recordPath);
  const record = recordBytes ? JSON.parse(recordBytes) : {};
  if (path.resolve(git(root, ['rev-parse', '--show-toplevel'])) !== root) throw new Error('请从业务仓库根目录更新标准');
  const link = git(root, ['ls-files', '--stage', '--', 'vendor/rmdl']);
  if (!/^160000 [a-f0-9]+ 0\t/.test(link)) throw new Error('vendor/rmdl 不是已登记的 Git submodule；请先初始化标准');
  if (!fs.existsSync(path.join(source, '.git'))) throw new Error('标准子模块尚未检出，请先运行 git submodule update --init --recursive');
  if (git(source, ['status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none'])) throw new Error('vendor/rmdl 有本地修改；请先保存，未切换标准版本');
  const previous = git(source, ['rev-parse', 'HEAD']);
  const branch = git(source, ['rev-parse', '--abbrev-ref', 'HEAD']);
  if (record.commit && record.commit !== previous) throw new Error('实际标准 commit 与 rmdl.bootstrap.json 不一致，请先核对手动变更');
  const repository = git(source, ['remote', 'get-url', 'origin']);
  const ref = config.ref ?? record.requestedRef ?? sourceRef(config.repository);
  console.log(`正在获取标准更新（${ref}）…`);
  git(source, ['fetch', 'origin', '--tags'], config.proxy);
  if (ref === 'HEAD') git(source, ['remote', 'set-head', 'origin', '--auto'], config.proxy);
  const next = resolveCommit(source, ref, config.proxy);
  const files = planRules(root, source, previous, next, config.agent);
  files['rmdl.bootstrap.json'] = JSON.stringify({
    ...record, repository, requestedRef: ref, commit: next, previousCommit: previous, agent: config.agent,
    state: fs.existsSync(path.join(root, 'rmdl.project.json')) ? 'project-selection-preserved' : 'awaiting-project-selection',
  }, null, 2) + '\n';
  const backups = Object.fromEntries(Object.keys(files).map(file => [file, readOptional(path.join(root, file))]));
  let switched = false;
  try {
    git(source, ['checkout', '--no-overwrite-ignore', '--detach', next]);
    switched = true;
    for (const [file, contents] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(root, file)), {recursive: true});
      fs.writeFileSync(path.join(root, file), contents);
    }
    if (git(source, ['rev-parse', 'HEAD']) !== next) throw new Error('更新后的 commit 校验失败');
  } catch (error) {
    for (const [file, contents] of Object.entries(backups)) {
      if (contents === null) fs.rmSync(path.join(root, file), {force: true});
      else fs.writeFileSync(path.join(root, file), contents);
    }
    if (switched) git(source, ['checkout', '--no-overwrite-ignore', ...(branch === 'HEAD' ? ['--detach', previous] : [branch])]);
    throw error;
  }
  console.log(`\n标准${previous === next ? '已是所选版本' : '已更新'}：${previous} → ${next}`);
  console.log(`Agent 规则：${config.agent === 'skip' ? '跳过（现有规则文件保留）' : `${agentLabel(config.agent)}（保留其他配置）`}。`);
  console.log('业务选型与产品版本保持原值；变更尚未暂存或提交。');
  console.log('请审查 git diff；可在菜单中选择「检查项目」或「更新并检查」验证，无需手敲命令。');
  console.log('新增标准要求可能需要迁移项目配置；静态检查与真实工程测试通过后再提交。');
}

/** Run a local tool with arguments; never build a shell string from project data. */
function runTool(executable, args, cwd) {
  // Windows npm is a .cmd shim; Node requires a shell for it. Arguments here are fixed script names.
  const result = spawnSync(executable, args, {cwd, encoding: 'utf8', windowsHide: true, shell: /\.cmd$/i.test(executable)});
  if (result.error) return {ok: false, output: result.error.message};
  return {ok: result.status === 0, output: `${result.stdout}${result.stderr}`.trim()};
}

function firstLines(text, count = 6) {
  return text.split(/\r?\n/).filter(Boolean).slice(0, count).join(' | ');
}

function standardCheck(root) {
  const script = path.join(root, 'vendor/rmdl/scripts/rmdl.mjs');
  if (!fs.existsSync(script)) return {name: '标准门禁', status: 'FAIL', detail: '缺少 vendor/rmdl/scripts/rmdl.mjs，请先初始化或更新标准'};
  const result = runTool(process.execPath, [script, 'check', '--root', root], root);
  return {name: '标准门禁', status: result.ok ? 'PASS' : 'FAIL', detail: result.ok ? '静态策略通过（不代表视觉与真实构建通过）' : firstLines(result.output)};
}

/** Discover real project commands instead of assuming a layout that may not exist. */
function findFiles(dir, predicate, maxDepth, depth = 0) {
  if (depth > maxDepth || !fs.existsSync(dir)) return [];
  const found = [];
  for (const entry of fs.readdirSync(dir, {withFileTypes: true})) {
    if (['node_modules', '.git', 'bin', 'obj', 'dist', 'build', 'vendor', 'artifacts'].includes(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...findFiles(full, predicate, maxDepth, depth + 1));
    else if (entry.isFile() && predicate(full)) found.push(full);
  }
  return found;
}

function projectChecks(root) {
  const results = [];
  const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const packages = [root, path.join(root, 'apps/web')].filter(dir => fs.existsSync(path.join(dir, 'package.json')));
  if (!packages.length) results.push({name: '前端工程检查', status: 'NOT RUN', detail: '未找到 package.json'});
  for (const dir of packages) {
    const label = path.relative(root, dir) || '.';
    let scripts = {};
    try { scripts = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).scripts ?? {}; }
    catch (error) { results.push({name: `${label} package.json`, status: 'FAIL', detail: error.message}); continue; }
    for (const script of ['typecheck', 'lint', 'test', 'build']) {
      const name = `${label} npm run ${script}`;
      if (!scripts[script]) { results.push({name, status: 'NOT RUN', detail: 'package.json 未定义该脚本'}); continue; }
      const result = runTool(npm, ['run', script, '--silent'], dir);
      results.push({name, status: result.ok ? 'PASS' : 'FAIL', detail: result.ok ? '' : firstLines(result.output)});
    }
  }
  const solutions = findFiles(root, file => /\.(slnx|sln)$/i.test(file), 3);
  if (!solutions.length) results.push({name: '.NET 构建', status: 'NOT RUN', detail: '未找到 .sln/.slnx'});
  else if (!runTool('dotnet', ['--version'], root).ok) results.push({name: '.NET 构建', status: 'NOT RUN', detail: '未找到 dotnet CLI'});
  else {
    const result = runTool('dotnet', ['build', path.relative(root, solutions[0]), '-c', 'Release', '--nologo'], root);
    results.push({name: '.NET 构建', status: result.ok ? 'PASS' : 'FAIL', detail: result.ok ? '' : firstLines(result.output)});
  }
  results.push({name: '视觉回归', status: 'NOT RUN', detail: '需项目 Playwright 配置与人工审查'});
  return results;
}

function runChecks(root, mode) {
  if (!fs.existsSync(root)) { console.error(`项目目录不存在：${root}`); return false; }
  console.log(`\n正在检查：${root}`);
  const results = [standardCheck(root)];
  if (mode === 'project') results.push(...projectChecks(root));
  console.log('\n检查结果：');
  for (const item of results) console.log(`  [${item.status}] ${item.name}${item.detail ? ` — ${item.detail}` : ''}`);
  const count = status => results.filter(item => item.status === status).length;
  console.log(`\n汇总：PASS ${count('PASS')} / FAIL ${count('FAIL')} / NOT RUN ${count('NOT RUN')}`);
  if (count('FAIL')) console.log('存在失败项；修复后重新检查，不要跳过或关闭门禁。');
  else if (count('NOT RUN')) console.log('NOT RUN 项未验证，不能当作通过。');
  return count('FAIL') === 0;
}

/** One machine-wide standard plus a per-project marker: no rule copies inside projects. */
function globalDir() {
  if (process.env.RMDL_GLOBAL_DIR) return path.resolve(process.env.RMDL_GLOBAL_DIR);
  if (process.env.XDG_CONFIG_HOME) return path.join(process.env.XDG_CONFIG_HOME, 'opencode');
  return path.join(os.homedir(), '.config', 'opencode');
}

function gateText(standard, commit) {
  const root = standard.replaceAll('\\', '/');
  return `# RMDL 全局门禁

本机 RMDL 标准：\`${root}\`（commit \`${commit}\`）

仅当当前工作区根目录存在下列任一标记时，才应用 RMDL：
- \`rmdl.project.json\`
- \`.rmdl\`（本项目启用标记）
- \`vendor/rmdl/\`

命中时：
1. 先读取 \`${root}/policy/session-baseline.md\`，按其中的基线执行。
2. 需要细节时按基线指向的文档按需读取，不要一次性加载全部标准。
3. 项目自己的 \`rmdl.project.json\`、\`VERSION\`、\`CHANGELOG.md\` 优先；但不得放宽标准红线。

未命中时：不要应用 RMDL，也不要读取或引用标准文件，按该项目自身约定工作。

启用或停用：在项目根运行 \`node ${root}/scripts/bootstrap.mjs --action enable --root .\` 或 \`--action disable --root .\`。
`;
}

/** Merge the gate into global OpenCode instructions without touching unrelated settings. */
function registerGate(dir, gateFile) {
  const jsonc = path.join(dir, 'opencode.jsonc');
  if (fs.existsSync(jsonc)) return {ok: false, reason: '存在 opencode.jsonc，未自动改写；请手动把 rmdl-gate.md 加入 instructions'};
  const json = path.join(dir, 'opencode.json');
  let config = {};
  if (fs.existsSync(json)) {
    try { config = JSON.parse(fs.readFileSync(json, 'utf8')); }
    catch { return {ok: false, reason: 'opencode.json 不是纯 JSON（可能含注释），未自动改写；请手动加入 rmdl-gate.md'}; }
    if (!config || typeof config !== 'object' || Array.isArray(config)) return {ok: false, reason: 'opencode.json 顶层必须是对象，未自动改写'};
  }
  if (config.instructions !== undefined && (!Array.isArray(config.instructions) || config.instructions.some(v => typeof v !== 'string'))) {
    return {ok: false, reason: 'instructions 不是字符串数组，未自动改写'};
  }
  const entry = path.relative(dir, gateFile).replaceAll('\\', '/');
  config.$schema ??= 'https://opencode.ai/config.json';
  config.instructions = [...new Set([...(config.instructions ?? []), entry])];
  fs.writeFileSync(json, JSON.stringify(config, null, 2) + '\n');
  return {ok: true, entry};
}

function globalSetup(config) {
  const dir = globalDir();
  const standard = path.resolve(config.standard ?? path.join(dir, 'rmdl'));
  fs.mkdirSync(dir, {recursive: true});
  const repository = /^(?:https?:\/\/|ssh:\/\/|git@)/.test(config.repository) ? config.repository : path.resolve(config.repository);
  const ref = config.ref ?? process.env.RMDL_BOOTSTRAP_REF ?? sourceRef(repository);
  const existing = fs.existsSync(standard) ? fs.readdirSync(standard) : [];
  if (existing.length && !fs.existsSync(path.join(standard, '.git'))) throw new Error(`全局标准目录非空且不是 Git 仓库：${standard}`);
  if (existing.length) {
    console.log(`正在更新全局标准（${ref}）…`);
    git(standard, ['fetch', 'origin', '--tags'], config.proxy);
  } else {
    console.log(`正在安装全局标准（${ref}）…`);
    fs.mkdirSync(path.dirname(standard), {recursive: true});
    git(path.dirname(standard), ['clone', '--', repository, standard], config.proxy);
  }
  if (ref === 'HEAD') git(standard, ['remote', 'set-head', 'origin', '--auto'], config.proxy);
  const commit = resolveCommit(standard, ref, config.proxy);
  git(standard, ['checkout', '--no-overwrite-ignore', '--detach', commit]);
  const gateFile = path.join(dir, 'rmdl-gate.md');
  fs.writeFileSync(gateFile, gateText(standard, commit));
  const registration = registerGate(dir, gateFile);
  console.log(`\n全局标准：${standard}\ncommit：${commit}\n门禁文件：${gateFile}`);
  if (registration.ok) console.log(`已登记到全局 OpenCode instructions：${registration.entry}`);
  else console.log(`需要手动处理：${registration.reason}`);
  console.log('\n项目启用：在项目根运行本脚本 --action enable --root .，或放入 rmdl.project.json。');
  console.log('项目停用：--action disable --root .（删除 .rmdl 标记，不删除标准副本）。');
  if (fs.existsSync(path.join(dir, 'AGENTS.md'))) {
    console.log('\n提醒：检测到全局 AGENTS.md。它与项目规则会同时加载且不会自动消解冲突；建议只保留简短通用偏好。');
  }
}

function markerFile(root) {
  return path.join(root, '.rmdl');
}

function setProjectEnabled(config, enabled) {
  const root = path.resolve(config.root);
  if (!fs.existsSync(root)) throw new Error(`项目目录不存在：${root}`);
  const marker = markerFile(root);
  if (!enabled) {
    if (fs.existsSync(marker)) fs.rmSync(marker);
    console.log(`已停用 RMDL：${root}\n删除 .rmdl 标记；标准副本与其他文件未改动。`);
    return;
  }
  const dir = globalDir();
  const standard = path.resolve(config.standard ?? path.join(dir, 'rmdl'));
  if (!fs.existsSync(path.join(standard, 'scripts/rmdl.mjs'))) {
    throw new Error(`全局标准未安装：${standard}\n请先运行本脚本 --action global，或指定 --standard 路径。`);
  }
  const commit = git(standard, ['rev-parse', 'HEAD']);
  fs.writeFileSync(marker, JSON.stringify({standard, commit, enabledAt: new Date().toISOString()}, null, 2) + '\n');
  console.log(`已启用 RMDL：${root}\n标记：.rmdl\n标准：${standard}\ncommit：${commit}`);
  console.log('新会话将按全局门禁加载标准；当前会话需重新读取或开启新会话。');
}

async function menu(config) {
  if (canUseTui()) return tuiMenu(config);
  return legacyMenu(config);
}

async function chooseAgentTui(defaultAgent) {
  const initial = Math.max(0, AGENT_CHOICES.findIndex(choice => choice.value === defaultAgent));
  const agent = await select({
    title: 'Agent 规则',
    subtitle: '保存为本机默认；已有 AGENTS.md 只追加受管区块',
    options: AGENT_CHOICES,
    initial,
  });
  if (!agent) return null;
  writeGlobalAgent(agent);
  ok(`全局 Agent 规则：${agentLabel(agent)}`);
  return agent;
}

async function chooseChecksTui(defaultMode) {
  return select({
    title: '检查范围',
    options: [
      {value: 'standard', label: '仅标准门禁', hint: '结构与策略校验'},
      {value: 'project', label: '标准 + 工程检查', hint: 'typecheck / lint / test / build / .NET'},
      {value: 'skip', label: '暂不检查', hint: ''},
    ],
    initial: defaultMode === 'project' ? 1 : 0,
  });
}

async function tuiMenu(config) {
  intro('RMDL 标准管理');
  for (;;) {
    const currentAgent = resolveAgent(config.agent);
    const action = await select({
      title: 'RMDL 标准管理',
      subtitle: `Agent 规则：${agentLabel(currentAgent)}  ·  ${config.repository}`,
      options: [
        {value: 'init', label: '初始化标准', hint: '写入 vendor/rmdl + Agent 入口'},
        {value: 'update', label: '更新标准', hint: '按项目锁定版本刷新'},
        {value: 'check', label: '检查项目', hint: '标准门禁 / 标准 + 工程检查'},
        {value: 'update-check', label: '更新并检查', hint: '更新后立即跑工程检查'},
        {value: 'global', label: '全局标准', hint: '本机安装 / 更新并写入门禁'},
        {value: 'toggle', label: '启用 / 停用本项目', hint: '写或删除 .rmdl 标记'},
        {value: 'quit', label: '退出', hint: ''},
      ],
    });
    if (!action || action === 'quit') return;
    try {
      if (action === 'global') {
        const dir = globalDir();
        const standard = await askTui('全局标准目录', {defaultValue: path.join(dir, 'rmdl')});
        const suggested = config.ref ?? process.env.RMDL_BOOTSTRAP_REF ?? sourceRef(config.repository);
        const ref = await askTui('标准版本（分支 / Tag / commit，HEAD=远端默认分支）', {defaultValue: suggested});
        const proxy = await askTui('HTTP 代理（留空使用当前 Git 设置）', {defaultValue: config.proxy ?? ''});
        globalSetup(options(['--action', 'global', '--standard', standard, '--repository', config.repository,
          '--ref', ref, ...(proxy ? ['--proxy', proxy] : [])]));
        continue;
      }
      if (action === 'toggle') {
        const mode = await select({
          title: '项目绑定',
          options: [
            {value: true, label: '启用本项目', hint: '写入 .rmdl 标记'},
            {value: false, label: '停用本项目', hint: '仅删除 .rmdl 标记'},
          ],
        });
        if (mode === null) continue;
        const root = await askTui('项目目录', {defaultValue: path.resolve(config.root)});
        setProjectEnabled(options(['--action', mode ? 'enable' : 'disable', '--root', root]), mode);
        continue;
      }
      const root = await askTui('项目目录', {defaultValue: path.resolve(config.root)});
      if (action === 'check') {
        const mode = await chooseChecksTui('project');
        if (!mode || mode === 'skip') continue;
        runChecks(path.resolve(root), mode);
        continue;
      }
      const agent = await chooseAgentTui(currentAgent);
      if (!agent) continue;
      let suggested = config.ref ?? sourceRef(config.repository);
      if (action !== 'init' && !config.ref) {
        const record = readOptional(path.join(path.resolve(root), 'rmdl.bootstrap.json'));
        suggested = record ? JSON.parse(record).requestedRef ?? suggested : suggested;
      }
      const ref = await askTui('标准版本（分支 / Tag / commit，HEAD=远端默认分支）', {defaultValue: suggested});
      const proxy = await askTui('HTTP 代理（留空使用当前 Git 设置）', {defaultValue: config.proxy ?? ''});
      const selected = options(['--action', action === 'init' ? 'init' : 'update', '--root', root, '--agent', agent,
        '--repository', config.repository, '--ref', ref, ...(proxy ? ['--proxy', proxy] : [])]);
      (selected.action === 'init' ? bootstrap : update)(selected);
      const mode = await chooseChecksTui(action === 'init' ? 'standard' : 'project');
      if (mode && mode !== 'skip') runChecks(path.resolve(root), mode);
    } catch (cause) {
      uiError(`RMDL 操作失败：${cause.message}`);
    }
  }
}

async function legacyMenu(config) {
  const rl = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
  const lines = rl[Symbol.asyncIterator]();
  const ask = async text => {
    process.stdout.write(text);
    const answer = await lines.next();
    if (answer.done) throw new Error('输入已结束，操作取消');
    return answer.value.trim();
  };
  const chooseChecks = async (defaultMode) => {
    for (;;) {
      const choice = await ask(`检查范围：1. 仅标准门禁  2. 标准 + 工程检查（typecheck/lint/test/build/.NET）  0. 跳过 [${defaultMode === 'project' ? 2 : 1}]：`);
      if (!choice) return defaultMode;
      if (choice === '1') return 'standard';
      if (choice === '2') return 'project';
      if (choice === '0') return null;
      console.log('请输入 0、1 或 2。');
    }
  };
  try {
    for (;;) {
      console.log('\nRMDL 标准管理\n  1. 初始化标准\n  2. 更新标准\n  3. 检查项目\n  4. 更新并检查\n  5. 全局标准（安装 / 更新）\n  6. 启用 / 停用本项目\n  0. 退出');
      const action = await ask('请选择：');
      if (action === '0') return;
      if (!['1', '2', '3', '4', '5', '6'].includes(action)) { console.log('请输入 1–6 或 0。'); continue; }
      if (action === '5') {
        const dir = globalDir();
        const standard = (await ask(`全局标准目录 [${path.join(dir, 'rmdl')}]：`)) || path.join(dir, 'rmdl');
        const suggested = config.ref ?? process.env.RMDL_BOOTSTRAP_REF ?? sourceRef(config.repository);
        const ref = (await ask(`标准版本（分支 / Tag / commit，HEAD=远端默认分支）[${suggested}]：`)) || suggested;
        const proxy = (await ask(`HTTP 代理（空白使用当前 Git 设置）[${config.proxy ?? ''}]：`)) || config.proxy;
        const selected = options(['--action', 'global', '--standard', standard, '--repository', config.repository,
          '--ref', ref, ...(proxy ? ['--proxy', proxy] : [])]);
        try { globalSetup(selected); } catch (error) { console.error(`RMDL 操作失败：${error.message}`); }
        continue;
      }
      if (action === '6') {
        const root = (await ask(`项目目录 [${path.resolve(config.root)}]：`)) || config.root;
        let mode = null;
        while (mode === null) {
          const choice = await ask('1. 启用本项目  2. 停用本项目  0. 返回 [1]：');
          if (!choice || choice === '1') mode = true;
          else if (choice === '2') mode = false;
          else if (choice === '0') break;
          else console.log('请输入 0、1 或 2。');
        }
        if (mode === undefined) continue;
        const selected = options(['--action', mode ? 'enable' : 'disable', '--root', root]);
        try { setProjectEnabled(selected, mode); } catch (error) { console.error(`RMDL 操作失败：${error.message}`); }
        continue;
      }
      if (action === '3') {
        const root = (await ask(`项目目录 [${path.resolve(config.root)}]：`)) || config.root;
        const mode = await chooseChecks('project');
        if (mode) runChecks(path.resolve(root), mode);
        continue;
      }
      const root = (await ask(`项目目录 [${path.resolve(config.root)}]：`)) || config.root;
      let agent;
      while (!agent) {
        const choice = await ask('Agent 规则：1. omp + OpenCode（默认）  2. 仅 omp  3. 仅 OpenCode  4. 跳过 [1]：');
        if (!choice || choice === '1') agent = 'all';
        else if (choice === '2') agent = 'omp';
        else if (choice === '3') agent = 'opencode';
        else if (choice === '4') agent = 'skip';
        else console.log('请输入 1–4。');
      }
      writeGlobalAgent(agent);
      console.log(`Agent 规则已保存为本机默认：${agentLabel(agent)}`);
      let suggested = config.ref ?? sourceRef(config.repository);
      if (action !== '1' && !config.ref) {
        const record = readOptional(path.join(path.resolve(root), 'rmdl.bootstrap.json'));
        suggested = record ? JSON.parse(record).requestedRef ?? suggested : suggested;
      }
      const ref = (await ask(`标准版本（分支 / Tag / commit，HEAD=远端默认分支）[${suggested}]：`)) || suggested;
      const proxy = (await ask(`HTTP 代理（空白使用当前 Git 设置）[${config.proxy ?? ''}]：`)) || config.proxy;
      const selected = options(['--action', action === '1' ? 'init' : 'update', '--root', root, '--agent', agent,
        '--repository', config.repository, '--ref', ref, ...(proxy ? ['--proxy', proxy] : [])]);
      try {
        (selected.action === 'init' ? bootstrap : update)(selected);
        const mode = await chooseChecks(selected.action === 'update' || action === '4' ? 'project' : 'standard');
        if (mode) runChecks(path.resolve(root), mode);
      } catch (error) { console.error(`RMDL 操作失败：${error.message}`); }
    }
  } finally { rl.close(); }
}

try {
  const config = options(process.argv.slice(2));
  if (config.help) {
    console.log(`RMDL 标准管理（需要 Node.js 和 Git）
启动菜单：node bootstrap.mjs（TTY 下为 ↑/↓ 彩色菜单）
直接执行：node bootstrap.mjs --action init|update|check|global|enable|disable [--checks standard|project] [--root path] [--agent all|omp|opencode|skip] [--ref tag|branch|commit] [--proxy http://host:port] [--repository URL] [--standard path]
菜单提供：初始化标准 / 更新标准 / 检查项目 / 更新并检查 / 全局标准 / 启用或停用本项目。
全局标准：本机只装一份，写入全局门禁；项目用 .rmdl 或 rmdl.project.json 标记启用，无需复制规则。
检查会运行标准门禁，并按项目实际存在的 package.json 脚本与 .NET 解决方案执行工程检查；缺失项报告 NOT RUN。
Agent 规则默认读取本机 remdl agent 选择（未设置时为 omp + OpenCode），也可用 --agent 临时覆盖；初始化目标只允许空目录或已有 Agent 入口（AGENTS.md / .omp/AGENTS.md / opencode.json），已有内容按受管区块合并，不覆盖。
默认仓库：${defaultRepository}
从标准仓库运行时默认选择其分支（detached 时选择 ${defaultBranch}）；单独下载脚本默认远端 HEAD。
更新默认保持原标准引用；固定 commit/Tag 不会自动追新，换版本时显式选择新引用。
仅接入/更新/检查规则，不自动选择技术栈、不审批、不提交或推送业务仓库。`);
  } else if (config.action === 'check') {
    if (!runChecks(path.resolve(config.root), config.checks ?? 'project')) process.exitCode = 1;
  } else if (config.action === 'global') globalSetup(config);
  else if (config.action === 'enable' || config.action === 'disable') setProjectEnabled(config, config.action === 'enable');
  else if (config.action) {
    config.agent ??= resolveAgent();
    (config.action === 'init' ? bootstrap : update)(config);
  } else {
    config.agent ??= resolveAgent();
    await menu(config);
  }
} catch (error) {
  console.error(`RMDL 接入失败：${error.message}`);
  process.exitCode = 1;
}
