# Track D 实施与验收

范围沿用 OpenSpec 的 D1 至 D4。只在本插件内新增文件。geometry 放实体表与站位计算，views 放总览和标尺，layers 放壁面与地板编辑及剖面，根目录放注册、共享控件、样式与插件验证。源码随插件保留，验证使用内存构建，不落地临时产物。

1. 按后端实体字段、稳定 ID、已有蓝图回调约定实现不可变模型更新和按比例站位轴。
2. 共用站位轴实现可选机身总览与几何编辑器，历史版本直接转交原视图。
3. 按净空、框高、名义厚度和可用间隙解析壁面，并按模型区分地板计算字段与展示字段。保留未绑定层栈和关闭门控的数据。
4. 注册指定插槽。通过 Node 测试、Vite 内存构建、渲染检查与禁用字符和控件扫描验收。

## 冷启动审查回归

按审查清单先补前端回归，再对照求解器核实净空、参考框和绝对站位。剖面单列等效热阻，纵向蓝图按元数据分栏并为同框隔板划分独立热区。两种蓝图都要验证空模型。

共用工作台按实例保存编辑历史，通用文本保留业务标识，策略编辑全程以绑定区分字段。执行七项 JS 测试和 Vite 构建，核对三个发布文件及控件约束。

# Scheme 1 — Track C

Scope follows the approved [workbench design](../../../../openspec/changes/scheme1-unified-fleet-workbench/design.md).
Keep all changes in this domain. The shell owns historical interactive drawings and fleet state.

1. Extend `thermal.test.mjs` with render, solver-data and interaction checks. Verify failures against the old implementation.
2. In `production/`, normalize catalog geometry, render one side elevation for both card modes and build the hover readings. Register the hooks in `index.js` and retain prior exports.
3. Replace only the rail view in `views/DynamicCabinBlueprint.jsx`. Retain the editor ruler, station IDs, entity picks and legacy workflow fallback. Verify compact and enlarged views in Chrome.
4. Render material sections in `layers/StackSection.jsx` from the existing clearance preview. Scope drafting styles in `thermal-domain.css`. Verify compression, blank gaps, fin dimensions and layer focus.

Run `node frontend/src/domains/thermal_cabin/thermal.test.mjs` from the repository root, also with `PLAYWRIGHT_CORE_PATH` and `CHROME_PATH` set for the mounted test. Verify the domain diff and leave unrelated work untouched.
