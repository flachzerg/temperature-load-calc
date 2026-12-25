# Tasks: Data-Model-First Ch.3 Physics, Visual Switches & Bezier Orchestration

## Review Gate
- [x] R1. 由 Limix Astra 审核 `proposal.md` / `design.md` / `spec.md` 与现行代码契约，已吸纳全部 Blocking (B1–B4) 与 Important (I1–I3) 修订并冻结实施方案

## Track 1 · 数据模型与第三章物理/瞬态内核
- [x] T1. 新增 `physics_options.py`（三层模型 `workflow.options` 规范化、3 档口径预设、前端 Schema 描述与校验）
- [x] T2. 新增 `ch3_physics.py`（静止气隙腔高/倾角、通风夹层、多层透明面、隔板双侧膜阻与边缘肋片、内表面辐射 $\Phi_R$、人员活动/潜热、设备净功率 $\Phi_E$、防冰射流 $\Phi_D$、空气泄漏 $\Phi_L$、外流 $h_o$/Eckert $T^*$、蒙皮热平衡 3-67/3-68、舱内密度修正 $h_c$）
- [x] T3. 新增 `ch3_transient.py`（§3.2.1 集总热容、§3.2.2 绝热级数与恒冷温升、§3.2.2-3 隐式有限差分追赶法）
- [x] T4. 向后兼容扩展 `vnext/schema.py`、`vnext/resolver.py`、`vnext/adapter.py`（保留 `vnext-1` 零破坏）

## Track 2 · 求解器集成、Sankey/Trace 闭环与后端测试
- [x] T5. 升级 `parametric_run.py`、`partitions.py`、`pack.py` 与 `workflow_application.py`（消费 `workflow.options`、暴露 `physics_options_schema`、支持 v2/v3 透传开关、输出新分项 Sankey/MathML Trace 与瞬态曲线）
- [x] T6. 新增 `tests/test_ch3_kernels.py` 与 `tests/test_ch3_integration.py`（逐公式单测、教材例 3-1/3-2 复核、瞬态三类求解器、164 交接包与 78 座客机精确回归）

## Track 3 · 画布贝塞尔曲线回归与可视化物理开关 UI
- [x] T7. 恢复 `Elements.jsx`、`Canvas.jsx`、`edgeRouting.js` 与样式的平滑三次贝塞尔连线（工程/编排/依赖边全部回归 Bezier）
- [x] T8. 实现数据模型驱动的 `PhysicsOptionsBar.jsx`（口径预设 + 12 项 Switch + 7 项公式口径 + 瞬态曲线 SVG 预览），接入 `workflow.jsx` 并联动模块关闭态与 Undo/Redo

## Track 4 · 编辑器与参数面板第三章高级参数扩展
- [x] T9. 在 5 步飞机本体编辑器与参数面板中折叠式暴露第三章可选本体扩展参数（材料 $\rho/c/\varepsilon/\alpha_{sw}$、气隙腔高/倾角、隔板周长 $u$、附加实体清单），严守 `--ds-*` 与零原生控件约束

## Track F · 主线集成与全量实机验收
- [x] F1. 联调构建（`npm --prefix frontend run build`，严格 3 文件、0 新依赖），同步测试与 `scripts/check_web.mjs`（贝塞尔断言 + 开关切换 E2E + 第三章口径计算）
- [x] F2. 全量通过 JS 测试、Python `unittest`、`verify-reference --summary`、Chrome E2E 与实机截图核查
