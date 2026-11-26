# 公务机座舱稳态热载荷

用本地工作台或 CLI 批量计算十座级公务机的驾驶舱和客舱稳态热载荷。支持地面和飞行工况、静止空气夹层、长桁与隔框、隔板、地板、透明面、太阳辐射、舱内长波、人员和设备。网页和命令行共用参数 Schema、计算内核和导出。

## 安装与启动

需要 uv 和 Python 3.11。仅使用 CLI 时执行第一条命令。构建网页还需要 Node.js 和 pnpm，已在 Node.js 24.19、pnpm 11.22 上验证。

```sh
uv sync --locked
pnpm --dir frontend install --frozen-lockfile --ignore-scripts
pnpm --dir frontend run build
uv run --no-sync python -m temperature_load serve
```

默认打开[本地工作台](http://127.0.0.1:8765/)，并计算内置的 Challenger 3500 示例。用 `--port` 可指定端口，`--no-browser` 只启动服务。前端构建后可离线使用。依赖复用和验收配置见 [AGENTS.md](AGENTS.md)。

## 网页操作

- 在「本批工况」和「计算分块」选择要编辑的项目。工况、蒙皮边界、速度和太阳数据根据方法显示适用字段，互斥输入通过选项切换。
- 选择舱段，编辑材料、框桁、透明面、邻舱、辐射源及热源。隔框、长桁可分别启用。舱温、人员和设备可按工况覆盖基准。
- 另存后各版本分别保留飞机参数、辐照数据及工况。可独立校验和下载当前版本，也可保存整个工程。
- 计算后按工况查看汇总、按舱段追踪公式和代入。迭代记录按需展开。结果页可导出 Word、完整计算书、CSV 和 JSON。

界面组件取自 shadcn/ui New York v4，网页和完整计算书使用原生 MathML。 [shadcn/ui 组件](https://ui.shadcn.com/docs/components) · [前端组件许可](frontend/LICENSE.shadcn.md) · [MathML](https://developer.mozilla.org/en-US/docs/Web/MathML)

## 批量计算和导出

```sh
uv run --no-sync python -m temperature_load schema
uv run --no-sync python -m temperature_load validate --project examples/challenger_3500.json
uv run --no-sync python -m temperature_load run --project examples/challenger_3500.json --scenario-set design-envelope --out tmp/cabin-report
```

`run` 默认在标准输出写 UTF-8 JSON。`--project -` 从标准输入读取工程。多版本工程使用 `--scenario-set` 指定工况集。`--out` 创建一个新目录，输出以下文件。

| 文件 | 内容 |
| --- | --- |
| `thermal-load-report.docx` | 全批结果、末次残差及代表工况推导 |
| `thermal-load-calculation.html` | 所有工况的公式、代入、结果、逐轮迭代和输入，可离线查看和打印 |
| `thermal-load-results.csv` | 每行一个工况和舱段，含高度、温度和各分项 |
| `thermal-load-results.json` | 机读全量演算，以工况 ID、舱段 ID 和步骤 ID 定位 |
| `project-input.json` | 当前工况集的完整输入快照，可直接复算 |

结果字段的单位见 `_w`、`_m`、`_c` 等后缀。Word 主表和网页总览以 kW 展示。净入舱为正，净出舱为负。制冷和加热需求分开汇总。命令成功返回 0，错误使用标准错误输出。

### 独立公式推导 Word

```sh
uv run --no-sync python -m temperature_load formula-docx --schema
uv run --no-sync python -m temperature_load formula-docx --input examples/formula-derivation.json --out tmp/derivation.docx
```

参照 [推导 JSON 示例](examples/formula-derivation.json)提供原式、式号、符号释义、逐行代入和结果。`--input -` 也接受 UTF-8 JSON。Word 使用可编辑的 OMML。 [推导输入 Schema](temperature_load/derivation.schema.json) · [报告模板](docs/报告模板.md)

### 工况和辐照导入

```powershell
New-Item -ItemType Directory -Path tmp -Force
uv run --no-sync python -m temperature_load import-csv --project examples/challenger_3500.json --csv examples/scenarios.csv --id trial --name "试算工况" --base-scenario-set design-envelope --out tmp/trial.json
uv run --no-sync python -m temperature_load import-solar-csv --project tmp/trial.json --scenario-set trial --csv examples/solar-profile.csv --id trial-sun --altitude-basis msl --source "假设晴空演示数据" --out tmp/trial-sun.json
```

工况 CSV 的必填字段为 `scenario_id`（或 `id`）、`label`、`mode`、`altitude_m`、`ambient_c` 和 `cabin_c`。分舱覆盖使用 `zone.<舱段 ID>.<字段>`。辐照 CSV 包含高度严格递增的两列 `altitude_m,solar_w_m2`。在工况中用 `solar_profile_id` 选用廓线，或用 `solar_w_m2` 直接指定辐照度。输入按入射方向的辐照度填写，程序再乘受光投影。离地廓线另填 `ground_elevation_m`。 [工程参数 Schema](temperature_load/project.schema.json)

## 验证与适用范围

```sh
uv run --no-sync python -m unittest discover -s tests -v
uv run --no-sync python -m temperature_load verify-reference --summary
node scripts/check_web.mjs
```

浏览器验收在构建后运行，使用已安装的 Chrome 或 Edge。可用 `CHROME_PATH` 覆盖默认浏览器。`verify-reference` 默认核对教材例 3-1。若持有原始历史 Word，可用 `verify-reference --history <报告.docx> --summary` 另外校核历史 78 行。原始附件保留在本地。

示例采用 Challenger 3500 的公开规格和明确标注的工程假设。实际机型需替换换热面积、材料及厚度、透射率和投影、邻舱边界、设备散热、冷热包线和太阳辐照。当前版本计算稳态热载荷。 [需求与验收](docs/需求与发布验收.md) · [稳态公式](docs/稳态热载荷公式.md) · [例 3-1 复核](docs/教材例3-1复核.md)
