# Component Registry and Theme Engine Specification

## ADDED Requirements

### Requirement: Unified Five-Layer Component Registry
前端工作台 MUST 通过 `frontend/src/design-system/index.ts` 统一注册并导出全部 L1–L5 基础与工程控件；业务页面 SHALL NOT 绕过组件库直接编写裸 `<button>`、`<input>`、`<select>`、`<textarea>` 或 `<table>`。

#### Scenario: Static design-system ratchet gate passes
- **WHEN** 执行 `node frontend/scripts/check-design-system.mjs`
- **THEN** 脚本校验注册表完整性、阻断新增原始 HTML 控件绕过、拦截跨文件重复 CSS 变量声明，并确保全部内置主题 JSON 通过 Schema 与 WCAG AA (`>= 4.5:1`) 对比度检查。

### Requirement: VS Code-Style Runtime Theme Engine with Geometry Tokens
系统 MUST 提供基于 JSON `ThemeManifest` 的运行时 `ThemeEngine`，将颜色槽（`colors`）与几何/质感槽（`geometry`：圆角、1px 细线、阴影、渐变、控件与表格密度）同步注入 `:root` 级 `<style id="wb-active-theme">`，覆盖全部 Radix Portal，并同步通知 `@xyflow/react`、`Envelope3D` 与蓝图 SVG。

#### Scenario: Default Bauhaus Flat Light startup without FOUC
- **WHEN** 用户首次打开工作台（无 `localStorage` 主题偏好）
- **THEN** 首屏在挂载前通过内联脚本激活 `bauhaus-light` 主题（纯白/浅灰平铺表面、`1px` 细线分割、零面板圆角与阴影、石板黑主按钮），零闪屏。

#### Scenario: Live theme switching and JSON import/export
- **WHEN** 用户通过 `ThemeSwitcher` 在 `bauhaus-light`、`teal-precision`、`bauhaus-dark` 之间切换或导入合法 `.theme.json`
- **THEN** 全部窗格、按钮、表格、弹窗、画布与 3D 包线即时无刷新换肤，并持久化至 `localStorage`。
