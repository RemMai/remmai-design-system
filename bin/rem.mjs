#!/usr/bin/env node
/**
 * rem / remdl — RMDL 标准命令行入口。
 *
 * 默认走 npm 模式（包内 standard/ 快照，无需 Git 凭据）；
 * 加 --git 或项目使用 submodule 时，转交 scripts/bootstrap.mjs 的 Git 流程。
 *
 * 无参数启动彩色 TUI：↑/↓ 选择，Enter 确认；非 TTY 自动回退为文本帮助。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  initFromStandard,
  updateFromStandard,
  resolveStandardDir,
  readStandardMeta,
  readRecord,
  setEnabled,
} from '../scripts/npm-mode.mjs';
import {
  AGENT_CHOICES,
  agentLabel,
  isAgent,
  readGlobalAgent,
  resolveAgent,
  writeGlobalAgent,
  agentConfigPath,
} from '../scripts/global-agent.mjs';
import { applyAgentEntries } from '../scripts/agent-files.mjs';
import {
  buildProjectConfig,
  optionsFor,
  validateDefinition,
  validateSelection,
} from '../scripts/project-selection.mjs';
import { ask, canUseTui, enterFullscreen, error, info, leaveFullscreen, ok, select, theme } from '../scripts/tui.mjs';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const packageJson = JSON.parse(fs.readFileSync(path.join(packageRoot, 'package.json'), 'utf8'));

const VALUE_FLAGS = new Set(['--agent', '--ref', '--proxy', '--repository', '--standard', '--to', '--root']);
const BOOLEAN_FLAGS = new Set(['--git', '--force', '--project', '--help', '-h', '--version', '-v']);

function parse(argv) {
  const flags = new Map();
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (VALUE_FLAGS.has(arg)) {
      const value = argv[++i];
      if (!value || value.startsWith('-')) fail(`${arg} 缺少有效参数`);
      flags.set(arg, value);
      continue;
    }
    if (BOOLEAN_FLAGS.has(arg)) {
      flags.set(arg, true);
      continue;
    }
    if (arg.startsWith('-')) fail(`未知参数：${arg}`);
    positional.push(arg);
  }
  return { flags, positional };
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function bootstrapScript(projectRoot) {
  const candidates = [
    projectRoot && path.join(projectRoot, 'vendor/rmdl/scripts/bootstrap.mjs'),
    path.join(packageRoot, 'standard/scripts/bootstrap.mjs'),
    path.join(packageRoot, 'scripts/bootstrap.mjs'),
  ].filter(Boolean);
  return candidates.find(file => fs.existsSync(file)) ?? null;
}

function runScript(script, args, cwd) {
  const result = spawnSync(process.execPath, [script, ...args], { stdio: 'inherit', cwd });
  if (result.status !== 0) throw new Error(`子进程失败（退出码 ${result.status ?? '未知'}）`);
}

function resolveRoot(positional, flags) {
  const target = flags.get('--root') ?? flags.get('--standard') ?? positional[0];
  return target ? path.resolve(target) : process.cwd();
}

function isRmdlProject(root) {
  return fs.existsSync(path.join(root, 'rmdl.bootstrap.json'))
    || fs.existsSync(path.join(root, 'vendor/rmdl/RMDL.md'));
}

function projectStandardDir(root) {
  const vendor = path.join(root, 'vendor/rmdl');
  if (fs.existsSync(path.join(vendor, 'templates/project/AGENTS.md'))) return vendor;
  return resolveStandardDir(packageRoot);
}

const HELP = `${theme.brand('RMDL')} 标准脚手架 · ${packageJson.name}@${packageJson.version}

  ${theme.accent('remdl')}                        打开全屏 TUI 菜单（↑/↓ 选择，Enter 确认）
                                 菜单内直接完成：初始化标准 / 更新标准 / 技术选型 / 审批选型 / 检查
  ${theme.accent('remdl agent')} [omp|all|opencode|skip]
                                 设置本机全局 Agent 入口；已有 AGENTS.md 只追加受管区块
  ${theme.accent('remdl agent status')}           查看全局与当前项目的 Agent 入口
  ${theme.accent('remdl agent apply')} [项目目录]  按全局选择合并入口，不装标准

  remdl init [项目目录]          把包内标准装进项目（vendor/rmdl + Agent 入口）
      --agent all|omp|opencode|skip
                                 本次入口组合；省略时使用 remdl agent 的全局选择
      --git                      改用 Git submodule 模式（需要 Git 权限）

  remdl update [项目目录]        更新到项目锁定版本，或 --to 指定版本
      --to <版本>                更新到指定 npm 版本
      --force                    放弃 vendor/rmdl 的本地修改
      --git                      走 Git submodule 更新流程

  remdl check [项目目录]         校验标准门禁
      --project                  追加真实工程检查（typecheck/lint/test/build/.NET）

  remdl enable|disable [项目目录]  启用 / 停用本项目绑定（写 .rmdl 标记）
  remdl version                  显示 CLI、包内标准与项目锁定版本
  remdl doctor                   环境与安装自检

已有 AGENTS.md：不会覆盖你的内容；RMDL 规则写入 <!-- rmdl:managed --> 区块。
多个 AGENTS.md 可同时存在（全局、项目根、子目录），Agent 会按层级加载。

说明：Windows cmd.exe 自带 REM 注释命令，会吞掉 rem 指令；请用 PowerShell 或 Git Bash，
或直接使用 remdl。`;

function commandVersion(root) {
  const bundled = resolveStandardDir(packageRoot);
  const bundledMeta = bundled ? readStandardMeta(bundled) : { version: null, commit: null };
  const record = readRecord(root);
  const global = readGlobalAgent() ?? 'all';
  console.log(`cli              ${packageJson.version}`);
  console.log(`bundled standard ${bundledMeta.version ?? '未打包'}${bundledMeta.commit ? ` (${String(bundledMeta.commit).slice(0, 8)})` : ''}`);
  console.log(`agent default    ${agentLabel(global)}  (${agentConfigPath()})`);
  console.log(`project          ${root}`);
  if (!record) console.log('project lock     未初始化');
  else if (record.source === 'npm') console.log(`project lock     npm ${record.version ?? '-'} (${String(record.commit ?? '').slice(0, 8) || 'no commit'})`);
  else console.log(`project lock     git ${record.requestedRef ?? '-'} (${String(record.commit ?? '').slice(0, 8)})`);
}

function commandDoctor(root) {
  const bundled = resolveStandardDir(packageRoot);
  const record = readRecord(root);
  const git = spawnSync('git', ['--version'], { encoding: 'utf8', windowsHide: true });
  console.log(`node             ${process.versions.node}`);
  console.log(`git              ${git.status === 0 ? git.stdout.trim() : '缺失（npm 模式不需要）'}`);
  console.log(`bundled standard ${bundled ?? '缺失（当前只能走 --git 模式）'}`);
  console.log(`agent default    ${agentLabel(readGlobalAgent() ?? 'all')}`);
  console.log(`agent config     ${agentConfigPath()}`);
  if (record) {
    const vendor = path.join(root, 'vendor/rmdl');
    const vendorMeta = fs.existsSync(vendor) ? readStandardMeta(vendor) : { version: null };
    console.log(`project lock     ${record.source} ${record.version ?? record.requestedRef ?? '-'}`);
    console.log(`vendor standard  ${vendorMeta.version ?? '缺失'}`);
    if (record.version && vendorMeta.version && record.version !== vendorMeta.version) {
      console.log('警告             项目锁定版本与 vendor/rmdl 实际版本不一致');
    }
  } else {
    console.log('project lock     未初始化');
  }
  console.log('提示             cmd.exe 的 REM 是内置注释命令，请在 PowerShell / Git Bash 使用 rem');
}

function runInit(root, agent, useGit, flags = new Map()) {
  const bundled = useGit ? null : resolveStandardDir(packageRoot);
  if (bundled) {
    const record = initFromStandard({
      root,
      standardDir: bundled,
      meta: readStandardMeta(bundled),
      packageName: packageJson.name,
      agent,
    });
    console.log(`\n${theme.good('✓')} RMDL 标准已安装：${root}`);
    console.log(`标准来源：npm ${record.version}`);
    console.log(`Agent 规则：${agentLabel(agent)}`);
    console.log(`锁定记录：${path.join(root, 'rmdl.bootstrap.json')}`);
    if (agent !== 'skip') {
      const host = agent === 'opencode' ? 'OpenCode' : agent === 'omp' ? 'omp' : 'omp 或 OpenCode';
      console.log(`\n下一步：用 ${host} 打开该目录，让它按 RMDL 标准审计并锁定本项目选型。`);
    }
    console.log('项目选型：直接运行 remdl →「技术选型」（TUI 向导），或 node vendor/rmdl/scripts/rmdl.mjs init new --root .');
    console.log('校验安装：remdl check .');
    return;
  }
  const script = bootstrapScript(null);
  if (!script) throw new Error('未找到 bootstrap.mjs，且包内没有 standard/ 快照；请重新安装 rem-ai-design');
  console.log('未发现包内标准快照，转用 Git submodule 模式。');
  runScript(script, ['--action', 'init', '--root', root, '--agent', agent,
    ...(flags.has('--ref') ? ['--ref', flags.get('--ref')] : []),
    ...(flags.has('--proxy') ? ['--proxy', flags.get('--proxy')] : []),
    ...(flags.has('--repository') ? ['--repository', flags.get('--repository')] : []),
  ], process.cwd());
}

async function runUpdate(root, agent, flags) {
  const record = readRecord(root);
  if (record && record.source !== 'npm') {
    const script = bootstrapScript(root);
    if (!script) throw new Error('未找到 bootstrap.mjs，无法执行 Git 更新');
    console.log('该项目使用 Git submodule 模式，转交 Git 更新流程。');
    runScript(script, ['--action', 'update', '--root', root, '--agent', agent,
      ...(flags.has('--ref') ? ['--ref', flags.get('--ref')] : []),
      ...(flags.has('--proxy') ? ['--proxy', flags.get('--proxy')] : []),
    ], process.cwd());
    return;
  }
  if (flags.has('--git')) {
    const script = bootstrapScript(root);
    if (!script) throw new Error('未找到 bootstrap.mjs，无法执行 Git 更新');
    runScript(script, ['--action', 'update', '--root', root, '--agent', agent], process.cwd());
    return;
  }
  const standardDir = resolveStandardDir(packageRoot);
  if (!standardDir) throw new Error('包内没有 standard/ 快照，无法执行 npm 更新');
  const result = await updateFromStandard({
    root,
    standardDir,
    meta: readStandardMeta(standardDir),
    packageName: packageJson.name,
    toVersion: flags.get('--to'),
    force: flags.has('--force'),
    agent,
  });
  const from = result.previous.version ?? '未记录';
  const to = result.next.version ?? '未记录';
  console.log(`\n标准${from === to ? '已是目标版本' : '已更新'}：${from} → ${to}`);
  console.log(`Agent 规则：${agentLabel(agent)}（已有 AGENTS.md 只刷新受管区块）`);
  console.log(`项目：${root}`);
  console.log('请查看 git diff，确认后提交业务仓库。');
}

function runCheck(root, project = false) {
  const script = bootstrapScript(root);
  if (!script) throw new Error('未找到 bootstrap.mjs，无法执行检查');
  const result = spawnSync(process.execPath,
    [script, '--action', 'check', '--root', root, '--checks', project ? 'project' : 'standard'],
    { stdio: 'inherit', cwd: process.cwd() });
  return result.status ?? 1;
}

function runEnable(root, enabled) {
  const result = setEnabled(root, enabled);
  console.log(result.enabled
    ? `已启用 RMDL 绑定：${root}\n标记：${result.marker}`
    : `已停用 RMDL 绑定：${root}\n标记已删除，标准与入口文件未改动。`);
}

async function chooseAgent(current, ui = null) {
  if (!canUseTui()) return null;
  const at = Math.max(0, AGENT_CHOICES.findIndex(choice => choice.value === current));
  const config = {
    title: 'Agent 规则',
    subtitle: '保存为本机默认；已有 AGENTS.md 只追加受管区块',
    options: AGENT_CHOICES,
    initial: at,
  };
  const value = ui ? await ui.select(config) : await select(config);
  if (!value) return null;
  const file = writeGlobalAgent(value);
  ok(`全局 Agent 规则：${agentLabel(value)}`);
  info(`配置：${file}`);
  return value;
}

function applyAgentToProject(root, agent) {
  if (agent === 'skip') {
    info('已选择跳过：不写入或修改任何 Agent 入口文件。');
    return;
  }
  const standardDir = projectStandardDir(root);
  if (!standardDir) throw new Error('未找到可用标准快照；请先 remdl init 或设置 RMDL_STANDARD_DIR');
  const results = applyAgentEntries({ root, standardDir, agent });
  for (const result of results) {
    const message = {
      created: '已创建',
      merged: '已合并受管区块（保留你的内容）',
      updated: '已刷新受管区块',
      unchanged: '无变化',
    }[result.action] ?? result.action;
    console.log(`  ${theme.good('✓')} ${result.file}：${message}`);
  }
}

async function commandAgent(positional, flags, interactive) {
  const [action, target] = positional;
  if (action === 'status') {
    const current = resolveAgent();
    console.log(`全局默认   ${agentLabel(current)}  (${agentConfigPath()})`);
    const projectRoot = flags.get('--root') ?? target ?? process.cwd();
    if (isRmdlProject(projectRoot)) {
      const record = readRecord(projectRoot);
      console.log(`项目       ${projectRoot}`);
      console.log(`入口组合   ${agentLabel(record?.agent ?? current)}`);
    } else {
      console.log(`项目       ${projectRoot}（未初始化 RMDL）`);
    }
    return;
  }
  if (action === 'apply') {
    applyAgentToProject(path.resolve(flags.get('--root') ?? target ?? process.cwd()), resolveAgent());
    return;
  }

  let agent;
  if (action && isAgent(action)) agent = action;
  else if (action) throw new Error(`未知 agent 参数：${action}\n可用：${AGENT_CHOICES.map(choice => choice.value).join(' | ')} | status | apply`);
  else {
    agent = interactive ? await chooseAgent(readGlobalAgent() ?? 'all') : null;
    if (!agent) throw new Error('未指定 Agent 规则。可用：all、omp、opencode、skip');
  }
  const file = writeGlobalAgent(agent);
  ok(`全局 Agent 规则：${agentLabel(agent)}`);
  info(`配置：${file}`);

  const explicitRoot = flags.get('--root') ?? target;
  const projectRoot = explicitRoot ? path.resolve(explicitRoot) : isRmdlProject(process.cwd()) ? process.cwd() : null;
  if (projectRoot) {
    info(`同步入口：${projectRoot}`);
    applyAgentToProject(projectRoot, agent);
  } else {
    info('当前目录不是 RMDL 项目；下次 init/update 会自动使用该全局选择。');
    info(`立即写入某个项目：remdl agent apply <项目目录>`);
  }
}

function createUi(fullscreen) {
  const ui = {
    fullscreen,
    status: process.cwd(),
    select(config) {
      return select({ fullscreen, ...config, status: config.status ?? ui.status });
    },
    ask(question, options = {}) {
      return ask(question, { fullscreen, ...options });
    },
  };
  return ui;
}

async function chooseOption(ui, field, title, { subtitle = '', allow = null, status, initial = 0 } = {}) {
  const options = optionsFor(field, allow);
  if (!options.length) throw new Error(`没有可用的${title}选项`);
  return ui.select({ title, subtitle, options, initial, status });
}

/** 技术选型向导：所有分支组合与 `rmdl.mjs init` 一致，只生成 draft，不审批。 */
async function runSelectionWizard(root, ui) {
  const destination = path.join(root, 'rmdl.project.json');
  if (!isRmdlProject(root)) throw new Error(`目标不是 RMDL 项目：${root}\n先执行「初始化标准」。`);
  if (fs.existsSync(destination)) throw new Error('已有 rmdl.project.json；变更请走审批 / ADR，不能覆盖锁定选型。');

  const operation = await chooseOption(ui, 'operation', '技术选型 · 项目类型', { status: root });
  if (!operation) return null;
  const projectName = (await ui.ask('项目名称（必填）', { defaultValue: path.basename(root) })).trim();
  if (!projectName) throw new Error('缺少项目名称');

  const productType = await chooseOption(ui, 'productType', '技术选型 · 产品类型',
    { subtitle: `${projectName} · ${operation === 'new' ? '新建' : '重构'}`, status: root });
  if (!productType) return null;

  let frontendMode = 'none';
  let frontendFramework = 'none';
  let backendLanguage = 'none';
  let productionDatabase = 'none';
  let auth = 'none';
  if (productType !== 'service') {
    const modes = productType === 'tool' ? ['engineered', 'static-html'] : ['engineered'];
    frontendMode = await chooseOption(ui, 'frontendMode', '技术选型 · 前端实现模式',
      { subtitle: '两种模式都必须遵守 RMDL 视觉契约', allow: modes, status: root });
    if (!frontendMode) return null;
    if (frontendMode === 'engineered') {
      frontendFramework = await chooseOption(ui, 'frontendFramework', '技术选型 · Web 框架', { status: root });
      if (!frontendFramework) return null;
    }
  }

  if (frontendMode !== 'static-html') {
    backendLanguage = await chooseOption(ui, 'backendLanguage', '技术选型 · 后端语言',
      { subtitle: '后端语言由所有者决定；RMDL 只固定层次与工程约束', status: root });
    if (!backendLanguage) return null;
    if (backendLanguage !== 'none') {
      productionDatabase = await chooseOption(ui, 'productionDatabase', '技术选型 · 生产数据库', { status: root });
      if (!productionDatabase) return null;
      auth = await chooseOption(ui, 'auth', '技术选型 · 认证方式',
        { subtitle: backendLanguage === 'dotnet' ? 'RMDL Auth 是 .NET 锁定选型' : '非 .NET 后端暂无 RMDL Auth 实现',
          allow: backendLanguage === 'dotnet' ? ['rmdl-auth', 'none'] : ['none'], status: root });
      if (!auth) return null;
    }
  }

  let deployment;
  if (backendLanguage === 'none') {
    deployment = frontendMode === 'none' ? 'not-applicable'
      : await chooseOption(ui, 'deployment', '技术选型 · 静态托管目标',
        { allow: ['caddy-static', 'nginx-static', 'cloudflare-pages', 'oss-static'], status: root });
  } else {
    deployment = await chooseOption(ui, 'deployment', '技术选型 · 部署形式',
      { allow: ['docker', 'linux', 'windows', 'hybrid'], status: root });
  }
  if (!deployment) return null;

  let migrationStrategy = 'not-applicable';
  if (operation === 'refactor') {
    migrationStrategy = await chooseOption(ui, 'migrationStrategy', '技术选型 · 重构迁移策略', { status: root });
    if (!migrationStrategy) return null;
  }

  const config = buildProjectConfig({
    operation,
    projectName,
    selection: { productType, frontendMode, frontendFramework, backendLanguage, productionDatabase, auth, deployment, migrationStrategy },
  });
  const problems = validateDefinition(config);
  if (problems.length) throw new Error(`选型未通过校验：\n${problems.join('\n')}`);
  fs.writeFileSync(destination, JSON.stringify(config, null, 2) + '\n');
  return { config, destination };
}

/** 审批向导：审核人 / 可追溯记录 / 明确确认后锁定，不替用户自动批准。 */
async function runApprovalWizard(root, ui) {
  const file = path.join(root, 'rmdl.project.json');
  if (!fs.existsSync(file)) throw new Error('缺少 rmdl.project.json；先执行「技术选型」。');
  const config = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (config.governance?.state === 'locked') throw new Error('选型已锁定；变更必须走审批 / ADR，不能重新自行批准。');
  const problems = validateDefinition(config);
  if (problems.length) throw new Error(`选型不完整：\n${problems.join('\n')}`);
  const approver = (await ui.ask('实际审核人（不能由 AI 代填）')).trim();
  if (!approver) throw new Error('缺少实际审核人');
  const reference = (await ui.ask('可追溯审批记录（PR / 工单 / 会议编号；EF Core 需 ADR- 前缀）')).trim();
  if (!reference) throw new Error('缺少可追溯审批记录');
  const confirmed = await ui.select({
    title: '确认锁定选型',
    subtitle: `${config.projectName} · ${config.selection.productType} · ${config.selection.backendLanguage} · ${config.selection.deployment}`,
    status: root,
    options: [
      { value: 'cancel', label: '取消', hint: '保留 draft' },
      { value: 'lock', label: '确认锁定', hint: '写入 approvedBy / approvalReference / approvedAt' },
    ],
    initial: 0,
  });
  if (confirmed !== 'lock') return null;
  config.governance = { state: 'locked', approvedBy: approver, approvalReference: reference, approvedAt: new Date().toISOString() };
  const errors = validateSelection(config);
  if (errors.length) throw new Error(`审批未通过：\n${errors.join('\n')}`);
  fs.writeFileSync(file, JSON.stringify(config, null, 2) + '\n');
  return config;
}

async function interactiveMain() {
  const fullscreen = enterFullscreen();
  const ui = createUi(fullscreen);
  const onSignal = () => {
    leaveFullscreen();
    process.exit(130);
  };
  if (fullscreen) process.on('SIGINT', onSignal);
  const pause = async (title) => {
    if (!fullscreen) return;
    await select({ title, options: [{ value: 'back', label: '返回主菜单' }], footer: 'Enter 继续' });
  };
  try {
    for (;;) {
      const current = resolveAgent();
      ui.status = process.cwd();
      const action = await ui.select({
        title: 'RMDL 标准管理',
        subtitle: `Agent 规则：${agentLabel(current)}`,
        options: [
          { value: 'init', label: '初始化标准', hint: '写入 vendor/rmdl + Agent 入口' },
          { value: 'update', label: '更新标准', hint: '按项目锁定版本刷新' },
          { value: 'select', label: '技术选型', hint: 'TUI 向导生成 rmdl.project.json 草稿' },
          { value: 'approve', label: '审批选型', hint: '人工确认并锁定选型' },
          { value: 'check', label: '检查项目', hint: '标准门禁 / 标准 + 工程检查' },
          { value: 'agent', label: 'Agent 规则', hint: `全局选择，当前 ${agentLabel(current)}` },
          { value: 'toggle', label: '启用 / 停用本项目', hint: '写或删除 .rmdl 标记' },
          { value: 'version', label: '版本信息', hint: 'CLI / 标准 / 项目锁定' },
          { value: 'doctor', label: '环境自检', hint: 'Node、Git、标准快照' },
          { value: 'quit', label: '退出', hint: '' },
        ],
      });
      if (!action || action === 'quit') return;

      let leftScreen = false;
      let failure = null;
      const leaveForOutput = () => {
        if (fullscreen && !leftScreen) {
          leaveFullscreen();
          leftScreen = true;
        }
      };
      const withOutput = async (task) => {
        leaveForOutput();
        let failed = false;
        try {
          await task();
        } catch (cause) {
          failed = true;
          error(cause.message);
        }
        if (fullscreen) {
          await pause(failed ? '操作未完成' : '操作完成');
          enterFullscreen();
          leftScreen = false;
        }
        return !failed;
      };

      try {
        if (action === 'init') {
          const dir = await ui.ask('项目目录', { defaultValue: process.cwd() });
          const agent = await chooseAgent(current, ui);
          if (!agent) continue;
          const target = path.resolve(dir);
          const installed = await withOutput(() => runInit(target, agent, false));
          if (installed && fullscreen) {
            const next = await ui.select({
              title: '标准已安装',
              subtitle: target,
              status: target,
              options: [
                { value: 'selection', label: '继续技术选型', hint: 'TUI 向导生成 rmdl.project.json' },
                { value: 'back', label: '返回主菜单' },
              ],
            });
            if (next === 'selection') {
              const result = await runSelectionWizard(target, ui);
              if (result) {
                await ui.select({
                  title: '选型草稿已生成',
                  subtitle: `${result.destination} · 下一步：审批选型`,
                  status: target,
                  options: [{ value: 'back', label: '返回主菜单' }],
                });
              }
            }
          }
        } else if (action === 'update') {
          const dir = await ui.ask('项目目录', { defaultValue: process.cwd() });
          const agent = await chooseAgent(current, ui);
          if (!agent) continue;
          await withOutput(() => runUpdate(path.resolve(dir), agent, new Map()));
        } else if (action === 'select') {
          const dir = await ui.ask('项目目录', { defaultValue: process.cwd() });
          const target = path.resolve(dir);
          const result = await runSelectionWizard(target, ui);
          if (result) {
            await ui.select({
              title: '选型草稿已生成',
              subtitle: `${result.destination} · 下一步：审批选型`,
              status: target,
              options: [{ value: 'back', label: '返回主菜单' }],
            });
          }
        } else if (action === 'approve') {
          const dir = await ui.ask('项目目录', { defaultValue: process.cwd() });
          const target = path.resolve(dir);
          const config = await runApprovalWizard(target, ui);
          if (config) {
            await ui.select({
              title: '选型已锁定',
              subtitle: `${target} · ${config.projectName}`,
              status: target,
              options: [{ value: 'back', label: '返回主菜单' }],
            });
          }
        } else if (action === 'check') {
          const dir = await ui.ask('项目目录', { defaultValue: process.cwd() });
          const mode = await ui.select({
            title: '检查范围',
            status: path.resolve(dir),
            options: [
              { value: 'standard', label: '仅标准门禁', hint: '结构与策略校验' },
              { value: 'project', label: '标准 + 工程检查', hint: 'typecheck / lint / test / build / .NET' },
            ],
          });
          if (!mode) continue;
          const target = path.resolve(dir);
          await withOutput(() => {
            const status = runCheck(target, mode === 'project');
            if (status !== 0) error('检查存在失败项；修复后重试，不要关闭门禁。');
          });
        } else if (action === 'agent') {
          const agent = await chooseAgent(current, ui);
          if (!agent) continue;
          await withOutput(() => applyAgentToProject(process.cwd(), agent));
        } else if (action === 'toggle') {
          const enabled = await ui.select({
            title: '项目绑定',
            options: [
              { value: true, label: '启用本项目', hint: '写入 .rmdl 标记' },
              { value: false, label: '停用本项目', hint: '仅删除 .rmdl 标记' },
            ],
          });
          if (enabled === null) continue;
          const dir = await ui.ask('项目目录', { defaultValue: process.cwd() });
          const target = path.resolve(dir);
          await withOutput(() => runEnable(target, enabled));
        } else if (action === 'version') {
          await withOutput(() => commandVersion(process.cwd()));
        } else if (action === 'doctor') {
          await withOutput(() => commandDoctor(process.cwd()));
        }
      } catch (cause) {
        failure = cause.message;
      }
      if (failure) {
        if (fullscreen) {
          leaveForOutput();
          error(failure);
          await pause('操作未完成');
          enterFullscreen();
        } else {
          error(failure);
        }
      }
    }
  } finally {
    if (fullscreen) process.off('SIGINT', onSignal);
    leaveFullscreen();
  }
}

const [rawCommand = '', ...rest] = process.argv.slice(2);
const command = rawCommand === '--version' || rawCommand === '-v' ? 'version'
  : rawCommand === '--help' || rawCommand === '-h' ? 'help'
  : rawCommand;
const { flags, positional } = parse(rest);

if (flags.has('--help') || flags.has('-h')) {
  console.log(HELP);
  process.exit(0);
}
if (flags.has('--version') || flags.has('-v') || command === 'version') {
  commandVersion(resolveRoot(positional, flags));
  process.exit(0);
}

const root = resolveRoot(positional, flags);
const useGit = flags.has('--git');

async function main() {
  switch (command) {
  case '':
  case 'menu':
    if (canUseTui()) await interactiveMain();
    else console.log(HELP);
    break;

  case 'help':
    console.log(HELP);
    break;

  case 'doctor':
    commandDoctor(root);
    break;

  case 'agent':
    await commandAgent(positional, flags, canUseTui());
    break;

  case 'init': {
    const agent = resolveAgent(flags.get('--agent'));
    runInit(root, agent, useGit, flags);
    break;
  }

  case 'update': {
    const agent = resolveAgent(flags.get('--agent'));
    await runUpdate(root, agent, flags);
    break;
  }

  case 'check': {
    process.exitCode = runCheck(root, flags.has('--project'));
    break;
  }

  case 'enable':
  case 'disable':
    runEnable(root, command === 'enable');
    break;

  default:
    fail(`未知命令：${command}\n可用：menu | agent | init | update | check | enable | disable | version | doctor | help`);
  }
}

main().catch(cause => {
  console.error(`RMDL 执行失败：${cause.message}`);
  process.exitCode = 1;
});
