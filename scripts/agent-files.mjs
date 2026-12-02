/**
 * Agent 入口文件：创建、读取、合并。
 *
 * 已有 AGENTS.md 时绝不覆盖用户内容，只追加/刷新带标记的受管区块；
 * 同一台机器或同一仓库的多个 AGENTS.md 由 Agent 按层级自行加载。
 */
import fs from 'node:fs';
import path from 'node:path';

export const MANAGED_BEGIN = '<!-- rmdl:managed:begin · 由 remdl agent 维护，请勿手改此区块 -->';
export const MANAGED_END = '<!-- rmdl:managed:end -->';

export const ENTRY_FILES = {
  omp: ['AGENTS.md', '.omp/AGENTS.md'],
  opencode: ['AGENTS.md', 'opencode.json'],
  all: ['AGENTS.md', '.omp/AGENTS.md', 'opencode.json'],
  skip: [],
};

const ALTERNATE_OPENCODE = ['opencode.jsonc', '.opencode/opencode.json', '.opencode/opencode.jsonc'];

export function entryFilesFor(agent) {
  return ENTRY_FILES[agent] ?? ENTRY_FILES.all;
}

export function normalizeText(text) {
  return String(text).replace(/\r\n/g, '\n').trim();
}

function withTrailingNewline(text) {
  return `${String(text).replace(/\r\n/g, '\n').replace(/\s*$/, '')}\n`;
}

export function hasManagedBlock(text) {
  const start = String(text).indexOf(MANAGED_BEGIN);
  const end = String(text).indexOf(MANAGED_END);
  return start >= 0 && end > start;
}

function block(incoming) {
  return `${MANAGED_BEGIN}\n${normalizeText(incoming)}\n${MANAGED_END}\n`;
}

function appendManaged(existing, incoming) {
  const text = String(existing).replace(/\r\n/g, '\n').replace(/\s*$/, '');
  return `${text}${text ? '\n\n' : ''}${block(incoming)}`;
}

function replaceManaged(existing, incoming) {
  const text = String(existing).replace(/\r\n/g, '\n');
  const start = text.indexOf(MANAGED_BEGIN);
  const end = text.indexOf(MANAGED_END);
  const rest = text.slice(end + MANAGED_END.length).replace(/^\n+/, '');
  const head = text.slice(0, start).replace(/\s*$/, '');
  return withTrailingNewline(`${head}${head ? '\n\n' : ''}${block(incoming)}${rest ? `\n${rest}` : ''}`);
}

/**
 * existing: 当前文件内容或 null；previousTemplate: 上一版标准模板；
 * incomingTemplate: 新模板。没有标记但已被用户改过时只追加受管区块。
 */
export function mergeManagedEntry(existing, previousTemplate, incomingTemplate) {
  if (existing === null || existing === undefined) return withTrailingNewline(incomingTemplate);
  if (normalizeText(existing) === normalizeText(incomingTemplate)) return withTrailingNewline(existing);
  if (hasManagedBlock(existing)) return replaceManaged(existing, incomingTemplate);
  if (String(existing).includes(MANAGED_BEGIN)) {
    throw new Error('受管区块标记不完整（缺少结束标记）；请先清理残留的 rmdl:managed 区块后重试');
  }
  if (previousTemplate !== null && previousTemplate !== undefined
    && normalizeText(existing) === normalizeText(previousTemplate)) {
    return withTrailingNewline(incomingTemplate);
  }
  return withTrailingNewline(appendManaged(existing, incomingTemplate));
}

export function readTemplate(standardDir, file) {
  const source = path.join(standardDir, 'templates/project', file);
  return fs.existsSync(source) ? fs.readFileSync(source, 'utf8') : null;
}

export function validateEntries(files) {
  if (files['.omp/AGENTS.md']) {
    const omp = files['.omp/AGENTS.md'];
    if (!omp.includes('../AGENTS.md') || !omp.includes('../vendor/rmdl/policy/session-baseline.md')) {
      throw new Error('omp 模板必须导入 ../AGENTS.md 与 ../vendor/rmdl/policy/session-baseline.md');
    }
  }
  if (files['opencode.json']) {
    const config = JSON.parse(files['opencode.json']);
    if (!config.instructions?.includes('vendor/rmdl/policy/session-baseline.md')) {
      throw new Error('OpenCode 模板未绑定 vendor/rmdl/policy/session-baseline.md');
    }
  }
  return files;
}

/** 读取标准快照中的入口模板；skip 返回空对象。 */
export function entryTemplates(standardDir, agent) {
  if (agent === 'skip') return {};
  const files = {};
  for (const file of entryFilesFor(agent)) {
    const contents = readTemplate(standardDir, file);
    if (contents === null) throw new Error(`标准快照缺少模板：templates/project/${file}`);
    files[file] = contents.replace(/\r\n/g, '\n').replace(/\n?$/, '\n');
  }
  return validateEntries(files);
}

export function alternateOpencodeConfig(root) {
  return ALTERNATE_OPENCODE.find(file => fs.existsSync(path.join(root, file))) ?? null;
}

/** 保留用户 opencode.json 的其他键，只合并 RMDL 的 instructions。 */
export function mergeOpencode(existingText, templateText) {
  if (existingText === null || existingText === undefined) return withTrailingNewline(templateText);
  let config;
  try {
    config = JSON.parse(existingText);
  } catch {
    throw new Error('opencode.json 不是有效 JSON，无法安全合并 Agent 入口');
  }
  if (!config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('opencode.json 顶层必须是 JSON 对象');
  }
  if (config.instructions !== undefined && (!Array.isArray(config.instructions) || config.instructions.some(value => typeof value !== 'string'))) {
    throw new Error('opencode.json instructions 必须是字符串数组，未自动改写');
  }
  const incoming = JSON.parse(templateText);
  config.$schema ??= incoming.$schema;
  config.instructions = [...new Set([...(config.instructions ?? []), ...incoming.instructions])];
  return `${JSON.stringify(config, null, 2)}\n`;
}

/** 允许 init 在仅有 Agent 入口文件的目录中继续；其他内容仍视为非空项目。 */
export function mergeableEntry(root, fullPath) {
  const stat = fs.lstatSync(fullPath, { throwIfNoEntry: false });
  if (!stat || stat.isSymbolicLink()) return false;
  const relative = path.relative(root, fullPath).replaceAll('\\', '/');
  if (relative === 'AGENTS.md' || relative === 'opencode.json') return stat.isFile();
  if (relative === '.omp') {
    if (!stat.isDirectory()) return false;
    const children = fs.readdirSync(fullPath);
    if (!children.length) return true;
    if (children.length !== 1 || children[0] !== 'AGENTS.md') return false;
    const entry = fs.lstatSync(path.join(fullPath, 'AGENTS.md'));
    return entry.isFile() && !entry.isSymbolicLink();
  }
  return false;
}

/**
 * 把标准中的 Agent 入口同步到项目。
 * 返回每个文件的结果：created / merged / updated / unchanged。
 */
export function applyAgentEntries({ root, standardDir, previousStandardDir = null, agent }) {
  if (agent === 'skip') return [];
  const alternate = alternateOpencodeConfig(root);
  if (entryFilesFor(agent).includes('opencode.json') && alternate) {
    throw new Error(`发现其他 OpenCode 配置入口 ${alternate}；请先人工合并，或选择 skip 仅保留标准。`);
  }
  const templates = entryTemplates(standardDir, agent);
  const planned = [];
  for (const [file, incoming] of Object.entries(templates)) {
    const target = path.join(root, file);
    const stat = fs.lstatSync(target, { throwIfNoEntry: false });
    if (stat && (!stat.isFile() || stat.isSymbolicLink())) {
      throw new Error(`拒绝写入非普通文件：${file}`);
    }
    const existing = stat ? fs.readFileSync(target, 'utf8') : null;
    const previous = previousStandardDir ? readTemplate(previousStandardDir, file) : null;
    const next = file === 'opencode.json'
      ? mergeOpencode(existing, incoming)
      : mergeManagedEntry(existing, previous, incoming);
    planned.push({
      file,
      target,
      existing,
      next,
      action: existing === null ? 'created'
        : next === existing ? 'unchanged'
        : hasManagedBlock(existing) ? 'updated'
        : 'merged',
    });
  }
  for (const item of planned) {
    if (item.next === item.existing) continue;
    fs.mkdirSync(path.dirname(item.target), { recursive: true });
    fs.writeFileSync(item.target, item.next);
  }
  return planned.map(({ file, action }) => ({ file, action }));
}
