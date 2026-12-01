# 06 — omp、OpenCode、Claude Code、Codex 统一接入

## 一、架构目标

**一份设计标准（RMDL 主仓库） + 每个业务项目自己的选型锁（rmdl.project.json） + 同一组件包版本（@OWNER/rmdl-ui） + 代码/视觉门禁。**

重要区别：`AGENTS.md` 负责让 Agent 知道规则，**不是**强制访问控制。只有依赖锁、CI、分支策略和实际运行的测试才能形成可验证约束。Agent 可以误读/不读文档，因此必须以结果校验兜底。

## 二、各 Agent 的加载适配

| Agent | 项目根文件 | 说明 |
|---|---|---|
| omp | `AGENTS.md` + `.omp/AGENTS.md` | `.omp/AGENTS.md` 是原生入口（native provider 优先级最高），用 `@` 导入 `../AGENTS.md` 与固定基线；omp 也自动发现独立 `AGENTS.md` |
| OpenCode V2 | `AGENTS.md` + `opencode.json` | `instructions` 显式加载短基线；只识别 AGENTS.md，不使用 CLAUDE.md 兜底 |
| Claude Code | `AGENTS.md` + `CLAUDE.md`（含 `@AGENTS.md`） | 兼容不同版本及已有 Claude 配置，避免只读到与主规范冲突的旧 `CLAUDE.md` |
| Codex | `AGENTS.md` | 使用项目说明；嵌套文件与规则作用范围依产品规则处理 |

**实际做法**：RMDL 主仓库根有 `AGENTS.md`、`.omp/AGENTS.md`（omp 原生入口）、薄 `CLAUDE.md` 和 `opencode.json`；业务项目根复制对应模板。omp 与 OpenCode 都使用 AGENTS.md；`.omp/AGENTS.md` 自动导入基线，`opencode.json` 负责 OpenCode 显式 instructions，CLAUDE.md 为 Claude Code 导入入口。不要在多处分别复制完整标准。

### omp 的加载细节

- 原生入口是 `.omp/AGENTS.md`；omp 从 cwd 向仓库根查找最近的非空 `.omp/`，native provider 优先级最高，会遮蔽同层独立 `AGENTS.md`。入口文件用 `@` 导入把规则和基线展开，所以两者仍然进入上下文。
- `@` 导入按被导入文件所在目录解析；缺失文件保留原 token，不报错。升级 omp 后应确认 `.omp/AGENTS.md` 的导入仍能展开。
- 任务子 Agent 会丢弃名为 `AGENTS.md` 的上下文文件；根 Agent 派发子任务时必须显式传递准入规则、锁定配置和允许修改范围，不能依赖自动加载。
- `opencode.json` 不会被 omp 当作 instructions；omp 模式必须保留 `.omp/AGENTS.md`。只安装 `opencode.json` 不构成 omp 入口。

用户全局配置只能作为提醒，**不能保证每一个子 Agent 自动继承**；根 Agent 派发任务时必须显式传入适用规范、锁定配置、禁止触碰的目录与验收条件。

## 三、业务仓库如何获得主规范

建议起步采用 **Git submodule 固定版本**（便于审计，多个仓库都适用），路径 `vendor/rmdl`：

```bash
git submodule add https://github.com/<OWNER>/remmai-design-system.git vendor/rmdl
cd vendor/rmdl && git checkout <APPROVED_RMDL_TAG_OR_COMMIT>
cd ../..
git add .gitmodules vendor/rmdl
git commit -m "chore: pin RMDL standards"
```

Git submodule 不会自动合并更新；每次升级要审查，再在业务仓库提交新指针。**私有库要求参与者和 CI 都有读取权限**。不要让业务 Agent 自动执行 submodule update --remote。

如果不用 submodule，也可以用锁定版本同步规则文件的脚本；但同步必须可追溯、可比较版本、可防止本地私自篡改。仅使用指向 main 分支的动态 URL 不构成可复现的规范锁。

**规则入口一定要在业务项目根目录真实存在**（参见 `templates/project/AGENTS.md`），因为不能假设编码 Agent 会自动搜索 vendor 目录来读取规范。

## 四、任务开始前统一准入

1. 读取根 `AGENTS.md`，确认 RMDL 版本来源。
2. 读取 `rmdl.project.json`，确认 `governance.state === "locked"`。
3. 若是初始化/整体重构：先给出后端语言、ORM、数据库、部署及前端项目形态的可选项，等待所有者选择；不得先创建业务代码。
4. UI 需求先查当前已安装的组件包的导出项与 `registry/components.json`，已批准且已发布的组件必须复用。
5. 写明工作范围：允许修改、禁止修改、检查与交付物；子 Agent 不能暗改公共包、tokens、工具链。

## 五、禁止绕过规则

- 不得自行引入另一套 UI 基础库。
- 不得在业务项目通过深层 CSS 选择器、复制公共组件内部源码、`!important` 等手段“改回自己喜欢的风格”。
- 不得在未批准情况下更新视觉黄金样本。
- 不得绕过 `rmdl.project.json` 锁定配置，私自改变 ORM、包管理器、框架。
- UI 包升级只能提出变更 PR，消费者需明确升级，不准漂移到 latest。

## 六、新 session 与上下文恢复持续遵守

新会话不应依赖昨天聊天的记忆。把规则与项目状态提交到仓库：

- 根 `AGENTS.md`：任务准入、规则索引、禁止改动范围、真实验证命令。
- 根 `.omp/AGENTS.md` 与 `opencode.json`：omp 用原生入口导入 `AGENTS.md` 和短基线；OpenCode 用 `instructions` 加载主库 `policy/session-baseline.md` 或业务库 `vendor/rmdl/policy/session-baseline.md`。模板已有此配置。已有配置时合并 instructions，保留其他设置。
- 根 `rmdl.project.json`、VERSION、CHANGELOG.md：保存已决定的选型和产品版本。长任务把剩余事项/已执行验证写入项目任务记录，新会话结合 Git diff 继续，不将任务记录当作新审批。
- CI：固定标准 commit，执行静态检查及真实 build/test/visual，配置必需检查与审查者。提示词用于引导，CI 用于拒绝违规结果。

在业务项目目录内打开会话，确认 submodule 已初始化且基线文件存在。OpenCode 官方文档说明：缺失 instructions 文件会被跳过；`OPENCODE_DISABLE_PROJECT_CONFIG=1` 会禁用项目发现，所以必须检查环境配置。可让首轮简短报告读取的标准路径、产品版本、允许修改范围和验证命令，便于发现漏读。

全局 `~/.config/opencode/AGENTS.md` 会与项目规则共同加载，OpenCode **不会自动消解冲突**。全局文件应只放简短通用偏好；角色扮演、其他领域的长流程、要求忽略工程规则的文字应移到明确调用的独立技能。仅增加更多“必须遵守”不能解决互相冲突的指令。修改全局文件前先备份并明确保留需要的偏好。

omp 侧在业务目录打开会话时，项目 `.omp/AGENTS.md` 于会话启动读取；修改后需 `/clear`、`/new` 或新会话生效。omp 用户级配置（`~/.omp/agent/AGENTS.md`）与项目入口同时加载，冲突同样不会自动消解，只应放简短通用偏好。`PI_CODING_AGENT_DIR` 只改用户级 agent 目录，不改变仓库内 `.omp/` 的发现。

### 全局标准 + 项目标记（本机只装一次）

不想每个项目都复制规则时，使用：

```bash
node <标准仓库>/scripts/bootstrap.mjs --action global    # 装一次：标准 + 全局门禁 + 登记 instructions
node <标准仓库>/scripts/bootstrap.mjs --action enable --root .   # 项目启用
node <标准仓库>/scripts/bootstrap.mjs --action disable --root .  # 项目停用
```

全局门禁 `rmdl-gate.md` 只在工作区根存在 `.rmdl`、`rmdl.project.json` 或 `vendor/rmdl/` 时要求读取标准基线，否则不应用 RMDL。OpenCode 项目因此不需要 `AGENTS.md`/`opencode.json` 副本，开关就是一个标记文件；omp 项目仍需仓库内 `.omp/AGENTS.md`（或独立 `AGENTS.md`）。已有 `rmdl.project.json` 的项目自动视为启用。

边界：门禁是提示词级开关，不是强制；`check`、CI 与分支保护仍需独立配置。全局标准更新后所有启用项目立即换规则，版本固定与可复现构建仍应使用 submodule。全局配置为 JSONC 或含注释时脚本不改写，需手动登记。全局 `AGENTS.md` 与门禁会同时加载，冲突不会自动解决。该全局门禁只登记到 OpenCode；omp 没有等价的按目录条件加载机制，omp 项目使用仓库内 `.omp/AGENTS.md`。

项目配置保存后自动重载，需要时使用 `/reload`；不要为了应用配置反复重启服务。已加载的嵌套 AGENTS.md 修改不会自动重新发现，需要立即应用时开启新会话。根/上层规则与显式 instructions 支持更新；本仓库优先将关键短基线放在这条加载路径。

## 七、官方参考（在版本升级时再检查）

- Codex AGENTS.md: https://developers.openai.com/cookbook/examples/codex/iterating-development-workflows-with-codex
- OpenCode V2 Instructions: https://opencode.ai/docs/instructions
- OpenCode V2 Config: https://opencode.ai/docs/config
- Claude Code Memory: https://code.claude.com/docs/en/memory
- omp context files / settings：以本机 `omp` 版本内文档为准（`omp://context-files.md`、`omp://settings.md`）；升级后复核 `.omp/AGENTS.md` 的导入与子 Agent 行为。

这些文档描述“如何读取”，不是防止模型违反规范的安全边界。运行中的 Agent 版本和配置应由你验证。
