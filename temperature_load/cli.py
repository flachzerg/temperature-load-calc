"""Run the local thermal-load workbench and its agent-facing CLI."""

import argparse
import sys
import traceback
from pathlib import Path
from typing import Any

from temperature_load.application import (
    attach_scenarios, attach_solar_profile, calculate_batch, json_text, write_export,
)
from temperature_load.project_io import DEMO_PATH, PROJECT_SCHEMA, InputError, load_project
from temperature_load.validation import verify_history


def build_parser() -> argparse.ArgumentParser:
    """Declare stable commands and options for batch and interactive use."""
    parser = argparse.ArgumentParser(description="公务机座舱稳态热载荷工作台")
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("schema", help="输出工程参数 JSON Schema")
    commands.add_parser("example", help="输出六工况演示工程 JSON")
    validate = commands.add_parser("validate", help="校验工程并列出可用工况版本")
    validate.add_argument("--project", required=True, help="工程 JSON，- 从标准输入读取")
    run = commands.add_parser("run", help="计算一个工况版本，JSON 输出到标准输出")
    run.add_argument("--project", default=str(DEMO_PATH), help="工程 JSON，- 从标准输入读取")
    run.add_argument("--scenario-set", help="工况版本 ID，多版本输入时必填")
    run.add_argument("--out", type=Path, help="新建导出目录，生成 Word、CSV 和 JSON")
    run.add_argument("--json", action="store_true", help="显式请求 JSON，与默认输出相同")
    formula_document = commands.add_parser("formula-docx", help="从结构化推导生成可编辑的 Word 公式文档")
    formula_source = formula_document.add_mutually_exclusive_group(required=True)
    formula_source.add_argument("--input", help="推导 JSON，- 从标准输入读取")
    formula_source.add_argument("--schema", action="store_true", help="输出推导 JSON Schema")
    formula_document.add_argument("--out", type=Path, help="新建的 .docx 文件")
    batch = commands.add_parser("import-csv", help="把 CSV 导入为新的工况版本，输出工程 JSON")
    batch.add_argument("--project", required=True, help="工程 JSON，- 从标准输入读取")
    batch.add_argument("--csv", required=True, type=Path, help="UTF-8 工况表")
    batch.add_argument("--id", required=True, help="新工况版本 ID")
    batch.add_argument("--name", required=True, help="新工况版本名称")
    batch.add_argument("--source", default="", help="工况数据来源")
    batch.add_argument("--base-scenario-set", help="复制现有版本的飞机参数与太阳辐照廓线")
    batch.add_argument("--out", type=Path, help="将新版工程另存至一个新文件")
    solar = commands.add_parser("import-solar-csv", help="把太阳辐照 CSV 加入指定工况版本")
    solar.add_argument("--project", required=True, help="工程 JSON，- 从标准输入读取")
    solar.add_argument("--csv", required=True, type=Path, help="altitude_m,solar_w_m2 两列")
    solar.add_argument("--id", required=True, help="新廓线 ID")
    solar.add_argument("--altitude-basis", choices=("msl", "agl"), required=True)
    solar.add_argument("--source", required=True, help="辐照数据来源及日照条件")
    solar.add_argument("--scenario-set", help="目标工况版本 ID")
    solar.add_argument("--out", type=Path, help="将工程另存至一个新文件")
    verify = commands.add_parser("verify-reference", help="运行教材例 3-1 和历史原表回归")
    verify.add_argument("--kind", choices=("both", "history", "textbook"),
                        help="默认校核教材，提供 --history 后同时核对历史原表")
    verify.add_argument("--history", type=Path, help="本地历史报告 DOCX")
    verify.add_argument("--summary", action="store_true", help="仅输出汇总及教材复算分项")
    serve = commands.add_parser("serve", help="启动本地网页")
    serve.add_argument("--port", type=int, default=8765, help="IPv4 回环端口，0 自动分配")
    serve.add_argument("--no-browser", action="store_true", help="仅启动服务器")
    return parser


def read_project_argument(argument: str) -> dict[str, Any]:
    """Load a path or a UTF-8 project piped through standard input."""
    return load_project(sys.stdin.read() if argument == "-" else Path(argument))


def execute(args: argparse.Namespace) -> int:
    """Run the parsed operation and write only JSON or the local URL to stdout."""
    if args.command == "serve":
        from temperature_load.server import serve

        if not 0 <= args.port <= 65535:
            raise InputError(f"Port must be in [0, 65535]; received {args.port!r}")
        serve(args.port, browser=not args.no_browser)
        return 0
    if args.command == "schema":
        result = PROJECT_SCHEMA
    elif args.command == "example":
        result = load_project(DEMO_PATH)
    elif args.command == "validate":
        project = read_project_argument(args.project)
        result = {
            "valid": True, "schema_version": project["schema_version"],
            "scenario_sets": [
                {"id": item["id"], "name": item["name"], "count": len(item["scenarios"])}
                for item in project["scenario_sets"]
            ],
        }
    elif args.command in ("import-csv", "import-solar-csv"):
        project = read_project_argument(args.project)
        csv_text = args.csv.read_text(encoding="utf-8-sig")
        if args.command == "import-csv":
            result = attach_scenarios(project, csv_text, args.id, args.name, args.source, args.base_scenario_set)
        else:
            result = attach_solar_profile(
                project, csv_text, args.id, args.source, args.altitude_basis, args.scenario_set,
            )
        if args.out:
            with args.out.open("x", encoding="utf-8") as output:
                output.write(json_text(result))
    elif args.command == "run":
        project = read_project_argument(args.project)
        result = calculate_batch(project, args.scenario_set)
        if args.out:
            write_export(project, result, args.out)
    elif args.command == "formula-docx":
        from temperature_load.derivation import DERIVATION_SCHEMA, load_derivation

        if args.schema:
            if args.out is not None:
                raise InputError("formula-docx --schema writes to stdout; omit --out")
            result = DERIVATION_SCHEMA
        else:
            from temperature_load.report import generate_formula_document

            if args.out is None or args.out.suffix.lower() != ".docx":
                raise InputError(f"formula-docx --input requires --out with a .docx filename; received {args.out!r}")
            content = load_derivation(sys.stdin.read() if args.input == "-" else Path(args.input))
            document = generate_formula_document(content)
            with args.out.open("xb") as output:
                output.write(document)
            result = {"schema_version": 1, "format": "docx", "out": str(args.out), "derivations": len(content["derivations"])}
    else:
        result = {"schema_version": 1, "passed": True}
        kind = args.kind or ("both" if args.history is not None else "textbook")
        if kind in ("both", "history"):
            if args.history is None:
                raise InputError("Historical verification requires --history <local DOCX>.")
            history = verify_history(args.history)
            if args.summary:
                history["tables"] = [
                    {key: value for key, value in table.items() if key != "rows"}
                    for table in history["tables"]
                ]
            result["history"] = history
            result["passed"] = history["passed"]
        if kind in ("both", "textbook"):
            from temperature_load.example_3_1 import verify_example

            example = verify_example()
            if args.summary:
                for name in ("textbook_recalculation", "si_recalculation"):
                    example[name].pop("floor_iterations", None)
            result["example_3_1"] = example
            result["passed"] = result["passed"] and abs(example["printed"]["sum_residual_w"]) < 1e-9
        sys.stdout.write(json_text(result))
        return 0 if result["passed"] else 1
    sys.stdout.write(json_text(result))
    return 0


def main() -> int:
    """Use UTF-8 standard streams and conventional command exit codes."""
    sys.stdin.reconfigure(encoding="utf-8")
    sys.stdout.reconfigure(encoding="utf-8")
    sys.stderr.reconfigure(encoding="utf-8")
    args = build_parser().parse_args()
    try:
        return execute(args)
    except (InputError, OSError) as error:
        traceback.print_exception(error)
        return 2
