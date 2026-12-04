#!/usr/bin/env node
/**
 * RMDL minimal-diff guard. 默认只报告，--enforce 才按阈值失败。
 * 规则见 docs/17-最小改动与反过度工程.md。零依赖，Node 20+。
 *
 * node scripts/check-minimal-diff.mjs [--working|--staged|--base <ref>] [--enforce] [--json]
 */
import fs from 'node:fs';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';

export const DEFAULT_CONFIG = {
  maxFiles: 8,
  maxChangedLines: 400,
  threshold: 6,
  ignore: [
    'package-lock.json',
    '**/package-lock.json',
    '**/*.lock',
    '**/node_modules/**',
    '**/dist/**',
    '**/build/**',
    '**/bin/**',
    '**/obj/**',
    'standard/**',
    '.git/**',
  ],
  allowNewFiles: [],
};

const CODE_EXT = /\.(?:ts|tsx|js|jsx|mjs|cjs|cs|css|scss|html|vue|svelte)$/i;
const TEST_PATH = /(?:^|\/)(?:tests?|__tests__)\/|\.(?:test|spec)\.[^/]+$/i;
const DOC_PATH = /\.(?:md|txt|rst)$/i;
const PACKAGE_JSON = /(?:^|\/)package\.json$/;
const COMMENT_LINE = /^\s*(?:\/\/|\/\*|\*|<!--)/;
const ERROR_LINE = /(?:^|[^\w])(?:try|catch|finally|throw|raise)(?:[^\w]|$)|\.catch\s*\(/;
const TYPE_CHECK_LINE = /\btypeof\b|\binstanceof\b|Array\.isArray|Number\.isInteger|Object\.hasOwn/;
const SPECULATIVE_DECL = /\b(?:class|interface|type)\s+[A-Za-z_$][\w$]*(?:Factory|Strategy|Builder|Adapter|Wrapper|Facade|Mediator|Manager)\b/;
const DEBUG_LINE = /\bconsole\.(?:log|debug)\s*\(|\bdebugger\b/;
const TODO_LINE = /^\s*(?:\/\/|\/\*|\*|#|<!--).*\b(?:TODO|FIXME|XXX)\b/;

/** 极简 glob：支持 **、*、?；路径统一为 /。 */
export function globMatch(glob, file) {
  const normalized = String(file).replace(/\\/g, '/');
  let source = '^';
  for (let index = 0; index < glob.length; index += 1) {
    const char = glob[index];
    if (char === '*') {
      if (glob[index + 1] === '*') {
        index += 1;
        if (glob[index + 1] === '/') {
          index += 1;
          source += '(?:.*/)?';
        } else {
          source += '.*';
        }
      } else {
        source += '[^/]*';
      }
    } else if (char === '?') {
      source += '[^/]';
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  return new RegExp(`${source}$`).test(normalized);
}

export function normalizeConfig(input = {}) {
  const config = {...DEFAULT_CONFIG, ...(input ?? {})};
  if (!Array.isArray(config.ignore) || !Array.isArray(config.allowNewFiles)) {
    throw new Error('.rmdl-minimal.json: ignore / allowNewFiles 必须是数组');
  }
  for (const key of ['maxFiles', 'maxChangedLines', 'threshold']) {
    if (!Number.isFinite(config[key]) || config[key] < 0) {
      throw new Error(`.rmdl-minimal.json: ${key} 必须是非负数字`);
    }
  }
  return config;
}

function normalizePath(file) {
  return String(file).replace(/\\/g, '/').replace(/^[ab]\//, '');
}

function isIgnored(file, config) {
  return config.ignore.some(glob => globMatch(glob, file));
}

function isCode(file) {
  return CODE_EXT.test(file) || PACKAGE_JSON.test(file);
}

function isTest(file) {
  return TEST_PATH.test(file);
}

function isDoc(file) {
  return DOC_PATH.test(file);
}

function isAllowedNewFile(file, config) {
  return config.allowNewFiles.some(glob => globMatch(glob, file));
}

function commentBlockLength(lines) {
  let longest = 0;
  let current = 0;
  for (const line of lines) {
    if (COMMENT_LINE.test(line)) {
      current += 1;
      longest = Math.max(longest, current);
    } else {
      current = 0;
    }
  }
  return longest;
}

/** 比较两个 package.json，只返回真正新增的依赖项。 */
export function addedDependencies(oldPkg, newPkg) {
  const sections = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'];
  const added = [];
  for (const section of sections) {
    const before = oldPkg?.[section] && typeof oldPkg[section] === 'object' ? oldPkg[section] : {};
    const after = newPkg?.[section] && typeof newPkg[section] === 'object' ? newPkg[section] : {};
    for (const name of Object.keys(after)) {
      if (!Object.hasOwn(before, name)) added.push({section, name, range: after[name]});
    }
  }
  return added;
}

/**
 * 纯函数：分析结构化变更。
 * @param {Array<{path:string, added:number, deleted:number, isNew?:boolean, isRename?:boolean, addedLines?:string[]}>} changes
 * @param {object} configInput
 * @param {Array<{file:string, packages:Array<{section:string,name:string,range:string}>}>} dependencyChanges
 */
export function analyzeChanges(changes, configInput = {}, dependencyChanges = []) {
  const config = normalizeConfig(configInput);
  const findings = [];
  const visible = changes.filter(change => !isIgnored(normalizePath(change.path), config));
  const nonDoc = visible.filter(change => !isDoc(change.path));
  const code = visible.filter(change => isCode(change.path) && !isTest(change.path));

  if (nonDoc.length > config.maxFiles) {
    findings.push({
      signal: 'scope-creep',
      severity: 2,
      detail: `改动 ${nonDoc.length} 个非文档文件，超过 maxFiles=${config.maxFiles}`,
      files: nonDoc.slice(0, 8).map(change => normalizePath(change.path)),
    });
  }
  const changedLines = nonDoc.reduce((sum, change) => sum + change.added + change.deleted, 0);
  if (changedLines > config.maxChangedLines) {
    findings.push({
      signal: 'scope-creep',
      severity: 1,
      detail: `改动 ${changedLines} 行非文档代码，超过 maxChangedLines=${config.maxChangedLines}`,
    });
  }

  for (const change of code) {
    const file = normalizePath(change.path);
    const addedLines = Array.isArray(change.addedLines) ? change.addedLines : [];

    if (!change.isRename && change.added >= 35 && change.deleted >= 35) {
      const ratio = Math.min(change.added, change.deleted) / Math.max(change.added, change.deleted);
      if (ratio >= 0.6) {
        findings.push({
          signal: 'whole-file-rewrite',
          severity: 2,
          file,
          detail: `整文件重写：+${change.added} / -${change.deleted}`,
        });
      }
    }

    if (change.isNew && change.added > 15 && !isAllowedNewFile(file, config)) {
      findings.push({
        signal: 'new-files',
        severity: 1,
        file,
        detail: `新增代码文件 ${change.added} 行；确认是任务明确要求`,
      });
    }

    const block = commentBlockLength(addedLines);
    if (block >= 10) {
      findings.push({
        signal: 'bloated-comments',
        severity: 1,
        file,
        detail: `新增 ${block} 行连续注释；代码应自解释，注释只写“为什么”`,
      });
    }

    const logicalLines = addedLines.filter(line => line.trim() && !COMMENT_LINE.test(line));
    const errorLines = logicalLines.filter(line => ERROR_LINE.test(line));
    if (errorLines.length >= 3 && errorLines.length / Math.max(logicalLines.length, 1) >= 0.25) {
      findings.push({
        signal: 'error-handling',
        severity: 1,
        file,
        detail: `${errorLines.length}/${logicalLines.length} 行新增代码是错误处理；只为可发生的失败写分支`,
      });
    }

    const typeChecks = addedLines.filter(line => TYPE_CHECK_LINE.test(line));
    if (typeChecks.length >= 3 && !/^(?:scripts|bin)\//.test(file)) {
      findings.push({
        signal: 'type-checks',
        severity: 1,
        file,
        detail: `新增 ${typeChecks.length} 处运行时类型校验；静态类型已覆盖的不要重复`,
      });
    }

    const speculative = addedLines.filter(line => SPECULATIVE_DECL.test(line));
    if (speculative.length) {
      findings.push({
        signal: 'speculative-abstraction',
        severity: 2,
        file,
        detail: `新增投机抽象 ${speculative.length} 处；没有第二个调用方就不要建抽象层`,
      });
    }

    const todos = addedLines.filter(line => TODO_LINE.test(line));
    if (todos.length) {
      findings.push({
        signal: 'todo-comments',
        severity: 1,
        file,
        detail: `新增 ${todos.length} 处 TODO/FIXME；要么现在完成，要么关联 Issue`,
      });
    }

    if (!/^(?:scripts|bin|tests|templates)\//.test(file)) {
      const debugLines = addedLines.filter(line => DEBUG_LINE.test(line));
      if (debugLines.length) {
        findings.push({
          signal: 'debug-leftovers',
          severity: 1,
          file,
          detail: `新增 ${debugLines.length} 处 console.log/debugger；交付前删除`,
        });
      }
    }
  }

  for (const dependency of dependencyChanges) {
    if (!dependency.packages?.length) continue;
    const names = dependency.packages
      .map(item => `${item.section}:${item.name}@${item.range}`)
      .join(', ');
    findings.push({
      signal: 'new-dependency',
      severity: 2,
      file: normalizePath(dependency.file),
      detail: `新增依赖 ${names}；必须由任务明确要求并经所有者同意`,
    });
  }

  findings.sort((a, b) => b.severity - a.severity || a.signal.localeCompare(b.signal));
  return {
    score: findings.reduce((sum, finding) => sum + finding.severity, 0),
    threshold: config.threshold,
    files: visible.length,
    findings,
  };
}

export function parseUnifiedDiff(text) {
  const files = new Map();
  let current = null;
  let oldIsNull = false;
  for (const line of String(text).split('\n')) {
    if (line.startsWith('diff --git ')) {
      current = null;
      oldIsNull = false;
      continue;
    }
    if (line.startsWith('--- ')) {
      oldIsNull = line.slice(4).trim() === '/dev/null';
      continue;
    }
    if (line.startsWith('+++ ')) {
      const target = line.slice(4).trim();
      if (target === '/dev/null') {
        current = null;
        continue;
      }
      current = {path: normalizePath(target), addedLines: [], isNew: oldIsNull};
      files.set(current.path, current);
      continue;
    }
    if (current && line.startsWith('+') && !line.startsWith('+++')) {
      current.addedLines.push(line.slice(1));
    }
  }
  return files;
}

function parseNumstat(text) {
  const changes = [];
  for (const line of String(text).split('\n')) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const [added, deleted, ...rest] = parts;
    const rawPath = rest.join('\t');
    const isRename = rawPath.includes('=>') || rawPath.includes('{');
    const file = rawPath
      .replace(/\{([^{}]*) => ([^{}]*)\}/g, '$2')
      .replace(/.* => /, '');
    changes.push({
      path: normalizePath(file),
      added: added === '-' ? 0 : Number(added),
      deleted: deleted === '-' ? 0 : Number(deleted),
      isRename,
    });
  }
  return changes;
}

function runGit(args, cwd, allowFailure = false) {
  const result = spawnSync('git', ['-c', 'core.quotepath=false', ...args], {cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, windowsHide: true});
  if (result.status !== 0 && !allowFailure) {
    throw new Error(`git ${args.join(' ')} 失败：${result.stderr.trim()}`);
  }
  return result;
}

function findRepoRoot(cwd) {
  const result = runGit(['rev-parse', '--show-toplevel'], cwd, true);
  if (result.status !== 0) throw new Error('当前目录不在 Git 仓库中');
  return result.stdout.trim();
}

function readJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

export function collectChanges({mode = 'working', base = null, cwd = process.cwd()} = {}) {
  const root = findRepoRoot(cwd);
  const head = runGit(['rev-parse', '--verify', 'HEAD'], root, true);
  const hasHead = head.status === 0;

  let common;
  let oldRef = null;
  if (mode === 'staged') {
    common = ['--cached'];
    oldRef = hasHead ? 'HEAD' : null;
  } else if (mode === 'base') {
    if (!base) throw new Error('--base 需要 Git ref');
    const verify = runGit(['rev-parse', '--verify', base], root, true);
    if (verify.status !== 0) throw new Error(`找不到 base ref：${base}`);
    common = [`${base}...HEAD`];
    oldRef = base;
  } else if (mode === 'working') {
    common = hasHead ? ['HEAD'] : [];
    oldRef = hasHead ? 'HEAD' : null;
  } else {
    throw new Error(`未知模式：${mode}`);
  }

  const diffArgs = ['diff', ...common, '--no-color', '--find-renames'];
  const parsedDiff = parseUnifiedDiff(runGit([...diffArgs, '-U3'], root).stdout);
  const numstat = parseNumstat(runGit([...diffArgs, '--numstat'], root).stdout);

  const changes = numstat.map(change => {
    const parsed = parsedDiff.get(change.path);
    return {
      ...change,
      addedLines: parsed?.addedLines ?? [],
      isNew: parsed?.isNew ?? (change.deleted === 0 && change.added > 0),
      isRename: change.isRename || Boolean(parsed && parsed.path !== change.path),
    };
  });

  if (mode === 'working') {
    const untracked = runGit(['ls-files', '--others', '--exclude-standard'], root).stdout
      .split('\n')
      .filter(Boolean);
    for (const file of untracked) {
      const full = path.join(root, file);
      let stat;
      try {
        stat = fs.statSync(full);
      } catch {
        continue;
      }
      if (!stat.isFile() || stat.size > 1024 * 1024) continue;
      let text;
      try {
        text = fs.readFileSync(full, 'utf8');
      } catch {
        continue;
      }
      if (text.includes('\0')) continue;
      const addedLines = text.split(/\r?\n/);
      if (addedLines.at(-1) === '') addedLines.pop();
      changes.push({
        path: normalizePath(file),
        added: addedLines.length,
        deleted: 0,
        isNew: true,
        isRename: false,
        addedLines,
      });
    }
  }

  const dependencyChanges = [];
  for (const change of changes) {
    if (!PACKAGE_JSON.test(change.path) || change.isRename || change.added === 0) continue;
    const oldText = oldRef
      ? runGit(['show', `${oldRef}:${change.path}`], root, true)
      : null;
    let newText = null;
    if (mode === 'staged') {
      const result = runGit(['show', `:${change.path}`], root, true);
      newText = result.status === 0 ? result.stdout : null;
    } else {
      try {
        newText = fs.readFileSync(path.join(root, change.path), 'utf8');
      } catch {
        newText = null;
      }
    }
    if (!newText) continue;
    const oldPkg = oldText?.status === 0 ? readJson(oldText.stdout) : null;
    const newPkg = readJson(newText);
    if (!newPkg) continue;
    const packages = addedDependencies(oldPkg, newPkg);
    if (packages.length) dependencyChanges.push({file: change.path, packages});
  }

  return {root, mode, changes, dependencyChanges};
}

function loadConfig(root, explicitPath) {
  const file = explicitPath ?? path.join(root, '.rmdl-minimal.json');
  if (!fs.existsSync(file)) return {};
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    throw new Error(`${path.basename(file)} 不是有效 JSON：${error.message}`);
  }
}

function usage() {
  return [
    '用法: node scripts/check-minimal-diff.mjs [--working|--staged|--base <ref>]',
    '       [--enforce] [--threshold <n>] [--config <file>] [--json]',
    '',
    '默认 --working：检查相对 HEAD 的全部未提交改动。',
    '默认只报告；--enforce 时 score >= threshold 退出码为 1。',
  ].join('\n');
}

function parseArgs(argv) {
  const options = {mode: 'working', base: null, enforce: false, threshold: null, config: null, json: false};
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--working') options.mode = 'working';
    else if (arg === '--staged') options.mode = 'staged';
    else if (arg === '--base') {
      options.mode = 'base';
      options.base = argv[index + 1];
      index += 1;
    } else if (arg === '--enforce') options.enforce = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--threshold') {
      options.threshold = Number(argv[index + 1]);
      index += 1;
    } else if (arg === '--config') {
      options.config = argv[index + 1];
      index += 1;
    } else if (arg === '--help' || arg === '-h') {
      console.log(usage());
      process.exit(0);
    } else {
      throw new Error(`未知参数：${arg}\n${usage()}`);
    }
  }
  return options;
}

export function main(argv = process.argv.slice(2)) {
  const options = parseArgs(argv);
  let collected;
  try {
    collected = collectChanges({mode: options.mode, base: options.base});
  } catch (error) {
    console.error(`RMDL minimal-diff guard: ${error.message}`);
    return 2;
  }
  const config = loadConfig(collected.root, options.config ? path.resolve(options.config) : null);
  if (options.threshold !== null) {
    if (!Number.isFinite(options.threshold) || options.threshold < 0) {
      console.error('RMDL minimal-diff guard: --threshold 必须是非负数字');
      return 2;
    }
    config.threshold = options.threshold;
  }
  let report;
  try {
    report = analyzeChanges(collected.changes, config, collected.dependencyChanges);
  } catch (error) {
    console.error(`RMDL minimal-diff guard: ${error.message}`);
    return 2;
  }

  const failed = options.enforce && report.score >= report.threshold;
  if (options.json) {
    console.log(JSON.stringify({mode: collected.mode, enforce: options.enforce, ...report}, null, 2));
    return failed ? 1 : 0;
  }

  const summary = report.findings.length
    ? `${report.findings.length} signal(s), score ${report.score}/${report.threshold}`
    : 'PASS (no over-engineering signals)';
  console.log(`RMDL minimal-diff guard [${collected.mode}]: ${summary}`);
  for (const finding of report.findings) {
    const location = finding.file ? ` (${finding.file})` : '';
    console.log(` - [${finding.signal}] ${finding.detail}${location}`);
  }
  if (report.score > 0 && !options.enforce) {
    console.log('Advisory only. 复核后删除无关改动；需要硬门禁时加 --enforce。');
  }
  if (failed) {
    console.error(`RMDL minimal-diff guard FAILED: score ${report.score} >= threshold ${report.threshold}`);
    return 1;
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
