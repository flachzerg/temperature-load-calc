# 热载荷计算项目约定

## 依赖配置

- Python 使用 `.python-version` 的 3.11，从仓库根目录执行 `uv sync --locked`。CLI 和计算内核使用标准库，锁文件为 `uv.lock`。
- 网页使用 Node.js 和 `frontend/package.json` 指定的 pnpm 版本。已验证 Node.js 24.19 和 pnpm 11.22。执行 `pnpm --dir frontend install --frozen-lockfile --ignore-scripts`，再执行 `pnpm --dir frontend run build`。使用已有同卷 pnpm 仓库时可加 `--config.package-import-method=hardlink`。安装新依赖前按全局 AGENTS.md 获取授权。
- 浏览器验收使用本机 Chrome 或 Edge。执行 `node scripts/check_web.mjs`，可用 `CHROME_PATH` 指定已安装的浏览器。浏览器验收无需再安装 npm 包。

## 目录与验收

- `temperature_load/` 保存计算、输入和输出、命令行及本地接口。`templates/` 保存 Word 模板，`web/dist/` 是 Vite 产物。兼容入口 `main.py` 调用同一包入口。
- `frontend/` 保存 React 和 shadcn/ui 源码及锁文件，组件位于 `src/components/ui/`。生成物和依赖目录通过 Git 忽略。
- `examples/` 保存可公开的参数、CSV 和推导示例。`tests/` 保存验收测试，执行 `uv run --no-sync python -m unittest discover -s tests -v`。用 `uv run --no-sync python -m temperature_load verify-reference --summary` 核对教材。
- `scripts/` 保存可复用的手工验收命令。临时提取、探针和运行数据写入已忽略的 `tmp/`，文件使用英文名，清理按全局 AGENTS.md 执行。
- `docs/` 保存公式、需求追踪和模板说明。原始 Word、教材 PDF 和详细历史回算为本地资料，保持 Git 忽略。公开检出无需这些文件。
- 公式以教材式号和印刷页码为索引。额外模型、示例假设与历史口径记录来源。Word 保留代表演算，完整计算书及结果 JSON 保留所有工况的公式、代入和迭代。
