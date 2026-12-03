# RMDL UI 黄金示例

`admin-list-page.tsx` 是业务列表页的结构基线，基于 HeroUI v3.2 的真实组件契约。

使用方式：

1. 复制到 `apps/web/src/features/<domain>/<Name>Page.tsx`。
2. 只替换数据源、列定义和事件处理；保留 `AppPage` / `AppPageHeader` / `AppToolbar` / `AppSection` 外壳。
3. 所有控件使用 HeroUI 原语（Button、Input、Table、Modal），不要手写原生交互标签。
4. 删除等破坏性操作放在确认弹窗内；页面不添加功能宣讲卡或操作说明。
5. 提交前运行 `node vendor/rmdl/scripts/rmdl.mjs check --root .`，原生控件的改动会被静态门禁拦截。

特殊第三方集成确实需要保留原生节点时，在该文件内写 `rmdl-native-ok` 注释并说明原因。
