/**
 * 本机全局 Agent 入口选择。
 *
 * `remdl agent omp` 把选择写到全局配置，之后 init/update 直接沿用；
 * 位置与 Git 模式的全局标准一致：RMDL_GLOBAL_DIR 或 ~/.config/opencode。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

export const AGENT_CHOICES = [
  { value: 'all', label: 'omp + OpenCode', hint: 'AGENTS.md + .omp/AGENTS.md + opencode.json' },
  { value: 'omp', label: '仅 omp', hint: 'AGENTS.md + .omp/AGENTS.md' },
  { value: 'opencode', label: '仅 OpenCode', hint: 'AGENTS.md + opencode.json' },
  { value: 'skip', label: '跳过', hint: '不写 Agent 入口，只装标准' },
];

export const AGENT_VALUES = AGENT_CHOICES.map(choice => choice.value);

export function isAgent(value) {
  return AGENT_VALUES.includes(value);
}

export function agentLabel(value) {
  return AGENT_CHOICES.find(choice => choice.value === value)?.label ?? String(value);
}

export function globalConfigDir() {
  if (process.env.RMDL_GLOBAL_DIR) return path.resolve(process.env.RMDL_GLOBAL_DIR);
  if (process.env.XDG_CONFIG_HOME) return path.join(process.env.XDG_CONFIG_HOME, 'opencode');
  return path.join(os.homedir(), '.config', 'opencode');
}

export function agentConfigPath() {
  return path.join(globalConfigDir(), 'rmdl.config.json');
}

export function readGlobalConfig() {
  try {
    const config = JSON.parse(fs.readFileSync(agentConfigPath(), 'utf8'));
    return config && typeof config === 'object' && !Array.isArray(config) ? config : {};
  } catch {
    return {};
  }
}

export function readGlobalAgent() {
  const agent = readGlobalConfig().agent;
  return isAgent(agent) ? agent : null;
}

/** 显式参数 > RMDL_AGENT 环境变量 > 全局配置 > all。 */
export function resolveAgent(explicit) {
  const fromEnv = (process.env.RMDL_AGENT ?? '').trim();
  const value = explicit ?? (fromEnv || readGlobalAgent() || 'all');
  if (!isAgent(value)) throw new Error(`Agent 规则只能是 ${AGENT_VALUES.join('、')}，收到：${value}`);
  return value;
}

export function writeGlobalAgent(agent) {
  if (!isAgent(agent)) throw new Error(`Agent 规则只能是 ${AGENT_VALUES.join('、')}，收到：${agent}`);
  const file = agentConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify({
    agent,
    updatedAt: new Date().toISOString(),
  }, null, 2) + '\n');
  return file;
}
