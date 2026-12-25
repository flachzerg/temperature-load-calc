"""Run the local thermal-load workbench and its agent-facing CLI."""

import argparse
import json
import sys
import traceback
from copy import deepcopy
from pathlib import Path
from typing import Any

from temperature_load.application import (
    attach_scenarios, attach_solar_profile, calculate_batch, json_text, write_export,
)
from temperature_load.compat import migrate_project
from temperature_load.project_io import DEMO_PATH, PROJECT_SCHEMA, InputError, load_project, parse_json
from temperature_load.validation import verify_history
from temperature_load.workflow import WorkflowError, builtin_node_registry, builtin_strategy_registry, load_plugin_module
from temperature_load.workflow_io import PROJECT_V2_SCHEMA, PROJECT_V3_SCHEMA, effective_workflow, workflow_catalog
from temperature_load.workbench.application import WorkflowApplication
from temperature_load.workbench.exports import write_exports
from temperature_load.workbench.registry import WorkflowRegistry, builtin_workflow_registry


def build_parser() -> argparse.ArgumentParser:
    """Declare stable commands and options for batch and interactive use."""
    parser = argparse.ArgumentParser(description="公务机座舱稳态热载荷工作台")
    commands = parser.add_subparsers(dest="command", required=True)
    schema = commands.add_parser("schema", help="输出工程参数 JSON Schema")
    schema.add_argument("--version", choices=(1, 2, 3), type=int, default=1, help="Schema 版本")
    commands.add_parser("example", help="输出六工况演示工程 JSON")
    validate = commands.add_parser("validate", help="校验工程并列出可用工况版本")
    validate.add_argument("--project", required=True, help="工程 JSON，- 从标准输入读取")
    validate.add_argument("--plugin-module", action="append", default=[], help="显式加载本地受信插件模块")
    run = commands.add_parser("run", help="计算一个工况版本，JSON 输出到标准输出")
    run.add_argument("--project", help="工程 JSON，- 从标准输入读取")
    run.add_argument("--scenario-set", help="工况版本 ID，多版本输入时必填")
    run.add_argument("--out", type=Path, help="新建导出目录，生成 Word、CSV 和 JSON")
    run.add_argument("--json", action="store_true", help="显式请求 JSON，与默认输出相同")
    run.add_argument("--plugin-module", action="append", default=[], help="显式加载本地受信插件模块")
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
    serve.add_argument("--plugin-module", action="append", default=[], help="显式加载本地受信插件模块")
    workflow = commands.add_parser("workflow", help="运行可插拔计算工作流")
    workflow_commands = workflow.add_subparsers(dest="workflow_command", required=True)
    workflow_list = workflow_commands.add_parser("list", help="列出内置工作流、节点和策略")
    workflow_list.add_argument("--plugin-module", action="append", default=[])
    workflow_show = workflow_commands.add_parser("show", help="显示项目工作流定义")
    workflow_show.add_argument("--project")
    workflow_show.add_argument("--plugin-module", action="append", default=[])
    workflow_validate = workflow_commands.add_parser("validate", help="校验工作流拓扑和端口契约")
    workflow_validate.add_argument("--project", required=True)
    workflow_validate.add_argument("--plugin-module", action="append", default=[])
    workflow_run = workflow_commands.add_parser("run", help="运行工作流并按领域导出结果")
    workflow_run.add_argument("--project")
    workflow_run.add_argument("--workflow")
    workflow_run.add_argument("--scenario-set")
    workflow_run.add_argument("--scenario")
    workflow_run.add_argument("--scope", choices=("case", "envelope"))
    workflow_run.add_argument("--representative-scenario-id", help="报告代表工况，默认选用 air-ISA-6000")
    workflow_run.add_argument("--out", type=Path)
    workflow_run.add_argument("--solar-strategy", choices=("max_projection_scan_1deg", "side_independent", "direct_projection"))
    workflow_run.add_argument("--plugin-module", action="append", default=[])
    workflow_trace_command = workflow_commands.add_parser("trace", help="查询 WorkflowResult 节点 trace")
    workflow_trace_command.add_argument("--result", required=True, type=Path)
    workflow_trace_command.add_argument("--node", required=True)
    workflow_trace_command.add_argument("--scenario")
    workflow_trace_command.add_argument("--plugin-module", action="append", default=[])
    migrate = commands.add_parser("migrate", help="保守迁移 v1 工程到 v2")
    migrate.add_argument("--project", required=True)
    migrate.add_argument("--to", required=True, type=int, choices=(2,))
    migrate.add_argument("--out", required=True, type=Path)
    migrate.add_argument("--area-basis", required=True)
    migrate.add_argument("--profile", required=True, dest="migration_profile")
    migrate.add_argument("--plugin-module", action="append", default=[])
    workflow_list.add_argument("--api-version", choices=(4, 5), type=int, default=4)
    for command in (validate, run, workflow_list, workflow_show, workflow_validate, workflow_run, workflow_trace_command):
        command.add_argument("--domain", help="工作流领域 ID")
    return parser


def read_project_argument(argument: str, node_registry: Any | None = None,
                          workflow_registry: WorkflowRegistry | None = None) -> dict[str, Any]:
    """Load a path or a UTF-8 project piped through standard input."""
    return load_project(sys.stdin.read() if argument == "-" else Path(argument), node_registry=node_registry,
                        workflow_registry=workflow_registry)


def selected_project(args: argparse.Namespace, nodes: Any, registry: WorkflowRegistry) -> dict[str, Any]:
    """Select a domain preset only when no explicit project was supplied."""
    if args.project is None and args.domain:
        presets = registry.list_presets(args.domain)
        workflow_id = getattr(args, "workflow", None)
        for preset in presets:
            if workflow_id is None or preset["workflow_id"] == workflow_id:
                return preset["default_project"]
        raise InputError(f"No preset for {args.domain!r}/{workflow_id!r}")
    default = (DEMO_PATH.with_name("handoff_cabin_20261220.json")
               if getattr(args, "workflow_command", None) == "run" else DEMO_PATH)
    project = read_project_argument(args.project or str(default), nodes, registry)
    if args.domain and registry.resolve_project(project).identity.domain_id != args.domain:
        raise InputError(f"Project does not belong to domain {args.domain!r}")
    return project


def execute(args: argparse.Namespace) -> int:
    """Run the parsed operation and write only JSON or the local URL to stdout."""
    if args.command == "serve":
        from temperature_load.server import serve

        if not 0 <= args.port <= 65535:
            raise InputError(f"Port must be in [0, 65535]; received {args.port!r}")
        serve(args.port, browser=not args.no_browser, plugin_modules=args.plugin_module)
        return 0
    if args.command == "schema":
        result = {1: PROJECT_SCHEMA, 2: PROJECT_V2_SCHEMA, 3: PROJECT_V3_SCHEMA}[args.version]
    elif args.command == "example":
        result = load_project(DEMO_PATH)
    elif args.command == "validate":
        _, node_registry, _, registry = _load_plugin_registries(args.plugin_module)
        project = selected_project(args, node_registry, registry)
        result = {
            "valid": True, "schema_version": project["schema_version"],
            "scenario_sets": [
                {"id": item["id"], "name": item.get("name", item["id"]), "count": len(item["scenarios"])}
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
        _, node_registry, _, registry = _load_plugin_registries(args.plugin_module)
        project = selected_project(args, node_registry, registry)
        if project["schema_version"] == 1:
            result = calculate_batch(project, args.scenario_set)
            if args.out:
                write_export(project, result, args.out)
        else:
            result = WorkflowApplication(registry).calculate({"project": project, "scenario_set_id": args.scenario_set})
            if args.out:
                write_exports(registry.resolve_project(project), project, result, args.out)
    elif args.command == "workflow":
        plugin_records, node_registry, strategy_registry, registry = _load_plugin_registries(args.plugin_module)
        app = WorkflowApplication(registry)
        if args.workflow_command == "list":
            result = (registry.catalog(args.domain) if args.domain or args.api_version == 5
                      else workflow_catalog(node_registry, strategy_registry))
        elif args.workflow_command == "trace":
            content = parse_json(args.result.read_text(encoding="utf-8"))
            if args.domain and registry.resolve_result(content).identity.domain_id != args.domain:
                raise InputError(f"Result does not belong to domain {args.domain!r}")
            result = app.trace({"result": content, "node_id": args.node, "scenario_id": args.scenario})
        else:
            project = selected_project(args, node_registry, registry)
            pack = registry.resolve_project(project)
            if args.workflow_command == "show":
                result = {"workflow": effective_workflow(project, node_registry, registry)}
            elif args.workflow_command == "validate":
                result = app.plan({"project": project}, validate_only=True)
                if not result["valid"]:
                    return _write_json_result({**result, "plugins": plugin_records}, 1)
            else:
                workflow = deepcopy(project.get("workflow") or effective_workflow(project, node_registry, registry))
                if args.workflow is not None and args.workflow != workflow.get("id"):
                    raise InputError(f"workflow: project workflow is {workflow.get('id')!r}, requested {args.workflow!r}")
                if args.solar_strategy is not None:
                    if "solar.effective_area" not in workflow.get("strategies", {}):
                        raise InputError("The selected workflow has no solar projection strategy")
                    workflow["strategies"]["solar.effective_area"] = args.solar_strategy
                focus = args.scenario if args.scope != "envelope" else None
                result = app.calculate({"project": project, "workflow": workflow, "scenario_set_id": args.scenario_set,
                                        "scenario_id": focus, "single_case_only": focus is not None})
                result = pack.select(result, args.scope, args.scenario, args.representative_scenario_id)
                if args.out:
                    write_exports(pack, project, {**result, "plugins": plugin_records}, args.out)
        result["plugins"] = plugin_records
    elif args.command == "migrate":
        project = read_project_argument(args.project)
        result = migrate_project(project, area_basis=args.area_basis, migration_profile=args.migration_profile)
        with args.out.open("x", encoding="utf-8") as output:
            output.write(json_text(result))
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
    except (InputError, OSError, WorkflowError) as error:
        traceback.print_exception(error)
        return 2


def _load_plugin_registries(module_names: list[str]) -> tuple[list[dict[str, Any]], Any, Any, WorkflowRegistry]:
    """Load explicitly named plugins into fresh registries and return records with registries."""
    nodes = builtin_node_registry()
    strategies = builtin_strategy_registry()
    registry = builtin_workflow_registry(nodes, strategies)
    records = [load_plugin_module(name, nodes, strategies, registry) for name in module_names]
    return records, nodes, strategies, registry


def _load_plugins(module_names: list[str]) -> list[dict[str, Any]]:
    """Load explicitly named plugins and return file-hash records."""
    return _load_plugin_registries(module_names)[0]


def _write_json_result(result: dict[str, Any], status: int = 0) -> int:
    """Write one JSON command result and return its requested exit status."""
    sys.stdout.write(json_text(result))
    return status
