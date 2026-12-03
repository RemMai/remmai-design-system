/**
 * 技术选型的单一定义源：选项目录、配置构造与静态校验。
 *
 * `scripts/rmdl.mjs`（文本 CLI）与 `bin/rem.mjs`（TUI 向导）共用，
 * 避免两套选项在审批与生成阶段出现差异。
 */

export const STANDARD_VERSION = '0.3.0';

export const FIXED = Object.freeze({
  webFramework: 'react', language: 'typescript-strict', runtime: 'node', packageManager: 'npm',
  uiLibrary: 'heroui-v3', cssEngine: 'tailwind-v4', iconSet: 'lucide',
  designSystem: 'rmdl-core', sharedUiPackage: '@remmai/rmdl-ui', uiVersion: STANDARD_VERSION,
  dotnetTarget: 'net11.0',
});

export const ORM_DEFAULTS = Object.freeze({
  dotnet: 'freesql', java: 'hibernate', python: 'sqlalchemy', node: 'drizzle', none: 'none',
});

export const ALLOWED = Object.freeze({
  operation: ['new', 'refactor'],
  productType: ['admin', 'data', 'portal', 'game', 'content', 'tool', 'service'],
  frontendMode: ['engineered', 'static-html', 'none'],
  frontendFramework: ['vite', 'next', 'none'],
  backendLanguage: ['dotnet', 'java', 'python', 'node', 'none'],
  productionDatabase: ['postgresql', 'mariadb', 'sqlite', 'none'],
  deployment: ['docker', 'linux', 'windows', 'hybrid', 'caddy-static', 'nginx-static', 'cloudflare-pages', 'oss-static', 'not-applicable'],
  migrationStrategy: ['not-applicable', 'incremental', 'rewrite'],
});

/** TUI 选项。label 保持短句；hint 只说明约束，不写宣讲文案。 */
export const SELECTION_OPTIONS = Object.freeze({
  operation: [
    {value: 'new', label: '新建项目', hint: '全新工程按锁定选型初始化'},
    {value: 'refactor', label: '重构现有项目', hint: '先审计再整体迁移'},
  ],
  productType: [
    {value: 'admin', label: '管理后台', hint: '数据表格 / 表单工作台'},
    {value: 'data', label: '数据平台', hint: '查询与分析'},
    {value: 'portal', label: '用户门户', hint: '公开入口与账号区'},
    {value: 'game', label: '游戏管理 / 门户', hint: '游戏业务后台或门户'},
    {value: 'content', label: '博客 / 内容站', hint: '内容发布与浏览'},
    {value: 'tool', label: '轻量网页 / 单页工具', hint: '可走 static-html'},
    {value: 'service', label: '纯后端服务', hint: '无 Web 前端'},
  ],
  frontendMode: [
    {value: 'engineered', label: 'React 工程化', hint: 'Vite / Next 构建产物'},
    {value: 'static-html', label: '原生 HTML/CSS/JS', hint: '仅 tool，目录直接上传 OSS'},
  ],
  frontendFramework: [
    {value: 'vite', label: 'Vite', hint: '静态构建 / 交互型前端'},
    {value: 'next', label: 'Next.js', hint: '公开内容 / SEO / SSR'},
  ],
  backendLanguage: [
    {value: 'dotnet', label: '.NET', hint: 'C# / ASP.NET Core 11'},
    {value: 'java', label: 'Java', hint: '由所有者决定框架'},
    {value: 'python', label: 'Python', hint: '由所有者决定框架'},
    {value: 'node', label: 'Node.js', hint: 'TypeScript'},
    {value: 'none', label: '无后端', hint: '纯前端或静态站点'},
  ],
  productionDatabase: [
    {value: 'postgresql', label: 'PostgreSQL', hint: '默认推荐'},
    {value: 'mariadb', label: 'MariaDB', hint: '已有运维体系时选用'},
    {value: 'sqlite', label: 'SQLite', hint: '明确轻量单机产品'},
  ],
  auth: [
    {value: 'rmdl-auth', label: 'RMDL Auth', hint: 'RemMai.Rmdl.Auth / Authentik OIDC'},
    {value: 'none', label: '无登录', hint: '公开站点或暂不认证'},
  ],
  deployment: [
    {value: 'docker', label: 'Docker', hint: '容器化'},
    {value: 'linux', label: 'Linux 原生', hint: '直接部署到 Linux'},
    {value: 'windows', label: 'Windows 原生', hint: '直接部署到 Windows'},
    {value: 'hybrid', label: '混合部署', hint: '拆分服务 / 多环境'},
    {value: 'caddy-static', label: 'Caddy 静态', hint: '自托管静态站点'},
    {value: 'nginx-static', label: 'Nginx 静态', hint: '自托管静态站点'},
    {value: 'cloudflare-pages', label: 'Cloudflare Pages', hint: '托管静态站点'},
    {value: 'oss-static', label: 'OSS 静态托管', hint: '对象存储静态站点'},
  ],
  migrationStrategy: [
    {value: 'incremental', label: '渐进迁移', hint: '默认推荐'},
    {value: 'rewrite', label: '完整重写', hint: '需要额外风险评估'},
  ],
});

export function optionsFor(field, allowedValues = null) {
  const options = SELECTION_OPTIONS[field] ?? [];
  if (!allowedValues) return options;
  return options.filter(option => allowedValues.includes(option.value));
}

function err(result, text) { result.push(text); }

/** 选型字段与固定栈校验（不含治理锁定状态，供草稿生成阶段自检）。 */
export function validateDefinition(config) {
  const errors = [];
  if (config.standardVersion !== STANDARD_VERSION) err(errors, `standardVersion 必须是 ${STANDARD_VERSION}`);
  if (!config.projectName || typeof config.projectName !== 'string') err(errors, '缺少 projectName');
  const s = config.selection ?? {};
  for (const [field, values] of Object.entries(ALLOWED)) {
    if (!values.includes(s[field])) err(errors, `selection.${field} 不合法: ${String(s[field])}`);
  }
  for (const [key, value] of Object.entries(FIXED)) {
    if (config.fixed?.[key] !== value) err(errors, `fixed.${key} 必须为 ${value}`);
  }
  const v = config.versioning;
  if (v?.source !== 'VERSION' || v?.buildId !== 'git-commit') err(errors, 'versioning 必须绑定 source=VERSION 与 buildId=git-commit');
  const placements = s.frontendMode === 'none' ? ['none'] : ['footer', 'menu', 'header', 'changelog-page'];
  if (!placements.includes(v?.frontendPlacement)) err(errors, 'versioning.frontendPlacement 必须按 footer > menu > header > changelog-page 选择；无前端为 none');
  if (s.productType === 'service') {
    if (s.frontendMode !== 'none' || s.frontendFramework !== 'none') err(errors, 'service 类型必须 frontendMode=none 且 frontendFramework=none');
  } else if (s.frontendMode === 'none') {
    err(errors, '非 service 类型必须选择前端实现模式');
  } else if (s.frontendMode === 'static-html') {
    if (s.productType !== 'tool') err(errors, 'static-html 模式仅适用于 tool 类型轻量网页');
    if (s.frontendFramework !== 'none') err(errors, 'static-html 模式必须 frontendFramework=none');
    if (s.backendLanguage !== 'none' || s.productionDatabase !== 'none') err(errors, 'static-html 模式必须选择无后端和无生产数据库');
  } else if (s.frontendFramework === 'none') {
    err(errors, 'engineered 模式必须选择 vite 或 next');
  }
  if (s.operation === 'new' ? s.migrationStrategy !== 'not-applicable' : s.migrationStrategy === 'not-applicable') {
    err(errors, '新建项目 migrationStrategy=not-applicable；重构必须选 incremental/rewrite');
  }
  if (s.orm !== ORM_DEFAULTS[s.backendLanguage]) {
    if (!(s.backendLanguage === 'dotnet' && s.orm === 'efcore')) {
      err(errors, `backendLanguage=${s.backendLanguage} 默认 ORM 必须是 ${ORM_DEFAULTS[s.backendLanguage]}`);
    } else {
      // 例外不能由机器自行批准，需经受保护的审批记录。
      const ref = String(config.governance?.approvalReference || '');
      if (!ref.startsWith('ADR-')) err(errors, 'EF Core 例外需要先有 ADR 编号并在 approvalReference 以 ADR- 开头记录');
    }
  }
  if (s.backendLanguage === 'none' && s.productionDatabase !== 'none') err(errors, '无后端项目应将生产数据库选为 none');
  if (s.backendLanguage !== 'none' && s.productionDatabase === 'none') err(errors, '有后端项目必须明确选择生产数据库');
  if (!['rmdl-auth', 'none'].includes(s.auth)) err(errors, 'selection.auth 必须明确 rmdl-auth（RemMai.Rmdl.Auth）或 none；认证方式不能留空');
  if (s.auth === 'rmdl-auth' && s.backendLanguage !== 'dotnet') err(errors, 'RMDL Auth 目前仅提供 .NET 实现；非 .NET 后端使用 rmdl-auth 需所有者 ADR 例外');
  if (s.auth === 'rmdl-auth' && s.backendLanguage === 'none') err(errors, '无后端项目不能选择 rmdl-auth');
  const backendDeployments = ['docker', 'linux', 'windows', 'hybrid'];
  const staticDeployments = ['caddy-static', 'nginx-static', 'cloudflare-pages', 'oss-static'];
  if (s.backendLanguage === 'none' && s.frontendMode === 'none' && s.deployment !== 'not-applicable') {
    err(errors, '无前端、无后端项目应将 deployment 设为 not-applicable');
  } else if (s.backendLanguage === 'none' && s.frontendMode !== 'none' && !staticDeployments.includes(s.deployment)) {
    err(errors, '无后端 Web 项目必须选择静态托管目标：Caddy、Nginx、Cloudflare Pages 或 OSS');
  } else if (s.backendLanguage !== 'none' && !backendDeployments.includes(s.deployment)) {
    err(errors, '有后端项目必须选择 Docker、Linux、Windows 或混合部署');
  }
  return errors;
}

/** 完整校验：定义 + 治理锁定。 */
export function validateSelection(config) {
  const errors = validateDefinition(config);
  if (config.governance?.state !== 'locked') err(errors, '项目未锁定：必须先完成用户审批（draft 不可交付）');
  if (!String(config.governance?.approvedBy || '').trim()) err(errors, '缺少治理审批者 approvedBy');
  if (!String(config.governance?.approvalReference || '').trim()) err(errors, '缺少可追溯审批记录 approvalReference');
  if (!String(config.governance?.approvedAt || '').trim()) err(errors, '缺少 approvedAt');
  return errors;
}

/** 从向导答案构造与 `rmdl.mjs init` 完全一致的草稿配置。 */
export function buildProjectConfig({operation, projectName, selection}) {
  const backendLanguage = selection.backendLanguage ?? 'none';
  return {
    $schema: './policy/rmdl-project.schema.json',
    standardVersion: STANDARD_VERSION,
    projectName,
    selection: {
      operation,
      productType: selection.productType,
      frontendMode: selection.frontendMode ?? 'none',
      frontendFramework: selection.frontendFramework ?? 'none',
      backendLanguage,
      orm: ORM_DEFAULTS[backendLanguage],
      productionDatabase: selection.productionDatabase ?? 'none',
      auth: selection.auth ?? 'none',
      deployment: selection.deployment,
      migrationStrategy: selection.migrationStrategy ?? 'not-applicable',
    },
    fixed: {...FIXED},
    versioning: {
      source: 'VERSION',
      buildId: 'git-commit',
      frontendPlacement: (selection.frontendMode ?? 'none') === 'none' ? 'none' : 'changelog-page',
    },
    governance: {state: 'draft', approvedBy: null, approvalReference: null, approvedAt: null},
  };
}
