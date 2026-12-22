"""Bounded arithmetic, editor contracts and signed zone deltas for custom nodes."""

from __future__ import annotations

import ast
import keyword
import math
import operator
import re
from copy import deepcopy
from functools import lru_cache
from typing import Any, Callable, Mapping

from .project_io import InputError


class NodeInputError(InputError):
    """Report a canvas error with an addressable node and optional failing case."""

    def __init__(self, node_id: str, message: str, scenario_id: str | None = None, *, port: str | None = None) -> None:
        """Preserve the input coordinates for HTTP, CLI and editor diagnostics."""
        self.node_id = node_id
        self.port = port
        self.scenario_id = scenario_id
        location = f"节点 {node_id}" + (f" 工况 {scenario_id}" if scenario_id else "")
        super().__init__(f"{location}，{message}")


CONTEXT = {
    "t_skin_c": ("蒙皮温度", "°C"), "t_cabin_c": ("舱温", "°C"), "delta_t_k": ("蒙皮与舱内温差", "K"),
    "q_solar_w_m2": ("太阳辐照度", "W/m²"), "altitude_m": ("高度", "m"),
    "structural_w": ("结构热流", "W"), "solar_w": ("透射太阳热流", "W"),
    "personnel_w": ("人员显热", "W"), "floor_w": ("地板热流", "W"), "glazing_w": ("透明面导热", "W"),
    "skin_band_w": ("净蒙皮热流", "W"), "frame_stringer_w": ("框桁热流", "W"),
    "end_partition_w": ("端隔板热流", "W"), "cockpit_w": ("驾驶舱净载荷", "W"),
    "cabin_w": ("客舱净载荷", "W"), "total_w": ("当前总载荷", "W"),
}
CUSTOM = {
    "custom.formula": ("自定义公式", "sigma", "按工况变量、常量和上游输出求值，按指定舱分配热流。",
                       {"label": "自定义附加热流", "expression": "0.10 * abs(structural_w) + 80",
                        "unit": "W", "target_zone": "cabin", "apply_to_total": True,
                        "variables": [{"name": "k", "value": 0.1, "unit": "-"}]}),
    "custom.heat_source": ("自定义热源", "flame", "按两舱功率及冷天系数计入附加热流。",
                           {"label": "自定义机载设备", "cockpit_w": 250.0, "cabin_w": 150.0,
                            "cold_factor": 1.0, "apply_to_total": True}),
    "custom.scale_factor": ("工程裕度修正", "percent", "按当前两舱载荷分别缩放，固定偏置均分，只计入增量。",
                            {"label": "热载荷安全裕度", "factor": 1.1, "offset_w": 0.0,
                             "apply_to_total": True}),
}
TRANSFORM = {
    "transform.temperature_bias": ("温度偏置", "thermometer", "在蒙皮温度上叠加温差。",
                                   {"label": "温度偏置", "offset_k": 0.0}),
    "transform.heat_scale": ("支路热流倍率", "scale", "按同一倍率缩放支路及两舱有符号热流。",
                             {"label": "支路热流倍率", "factor": 1.0}),
}
NAME = re.compile(r"[A-Za-z][A-Za-z0-9_]{0,63}")
OPERATORS = {ast.Add: operator.add, ast.Sub: operator.sub, ast.Mult: operator.mul, ast.Div: operator.truediv,
             ast.FloorDiv: operator.floordiv, ast.Mod: operator.mod, ast.Pow: math.pow}
FUNCTIONS: dict[str, Callable[..., float]] = {
    "abs": abs, "min": min, "max": max, "round": round, "sqrt": math.sqrt, "exp": math.exp,
    "log": math.log, "log10": math.log10, "sin": math.sin, "cos": math.cos, "tan": math.tan,
    "tanh": math.tanh, "radians": math.radians, "degrees": math.degrees, "pow": math.pow,
}


def editor_metadata(kind: str, group: str, title: str) -> dict:
    """Describe defaults and editable parameters without sharing mutable catalog state."""
    custom = kind in CUSTOM
    category = "structure"
    if kind in TRANSFORM:
        category = "transform"
    elif custom:
        category = "custom"
    elif group in {"geometry", "boundary", "scenario", "environment", "branch"} or kind.endswith("inventory"):
        category = "input"
    elif kind in {"loads.equipment", "loads.personnel"}:
        category = "heat_source"
    elif group in {"loads", "compat"}:
        category = "summary"
    description, defaults = CUSTOM[kind][2:] if custom else (title, {})
    if kind in TRANSFORM:
        description, defaults = TRANSFORM[kind][2:]
    if kind == "loads.equipment":
        defaults = {"equipment_w": 0.0}
    props = {}
    for name, value in defaults.items():
        typ = {bool: "boolean", list: "array", str: "string", float: "number"}[type(value)]
        props[name] = {"type": typ, "default": deepcopy(value)}
    if kind == "loads.equipment":
        props.update({key: {"type": "number"} for key in ("power_w", "cockpit_w", "cabin_w")})
    if kind == "transform.temperature_bias":
        props["offset_k"].update(minimum=-150, maximum=150)
    if kind == "custom.formula":
        props["target_zone"]["enum"] = ["cockpit", "cabin", "split", "inherit"]
        props["expression"].update(minLength=1, maxLength=1024)
        props["variables"].update(maxItems=64, items={"type": "object", "required": ["name", "value"],
            "properties": {"name": {"type": "string", "pattern": "^" + NAME.pattern + "$"},
                           "value": {"type": "number"}, "unit": {"type": "string"}}})
    return {"category": category, "custom": custom, "singleton": not custom and kind not in TRANSFORM and kind != "loads.equipment",
            "description": description,
            "default_config": deepcopy(defaults), "config_schema": {"type": "object", "properties": props},
            "available_variables": [{"name": key, "label": label, "unit": unit}
                                    for key, (label, unit) in CONTEXT.items()] if kind == "custom.formula" else []}


def _number(value: Any) -> float:
    """Limit every intermediate to the finite range of a float, including powers."""
    if type(value) not in (float, int) or not math.isfinite(value):
        raise ValueError("仅支持有限实数")
    return float(value)


def _check_name(name: str) -> None:
    """Allow ordinary identifiers and internal separators used by the heat context."""
    if not isinstance(name, str) or not NAME.fullmatch(name) or "__" in name or keyword.iskeyword(name):
        raise ValueError(f"不允许的变量名 {name!r}")


def _notation(expr: ast.expr, rename: Callable[[str], str] | None = None) -> str:
    """Translate an allowed arithmetic tree into the shared structured math notation."""
    if isinstance(expr, ast.Constant):
        _number(expr.value)
        return str(expr.value)
    if isinstance(expr, ast.Name):
        # Only an explicitly connected port can supply an alias containing this separator.
        parts = expr.id.split("__")
        if len(parts) > 2:
            raise ValueError(f"不允许的端口变量名 {expr.id!r}")
        for name in parts:
            _check_name(name)
        rendered_id = rename(expr.id) if rename is not None else expr.id
        base, _, sub = rendered_id.partition("_")
        return base + ("_{" + sub.replace("_", ",") + "}" if sub else "")
    if isinstance(expr, ast.UnaryOp) and isinstance(expr.op, (ast.UAdd, ast.USub)):
        return ("+" if isinstance(expr.op, ast.UAdd) else "−") + "(" + _notation(expr.operand, rename) + ")"
    if isinstance(expr, ast.BinOp) and type(expr.op) in OPERATORS:
        left, right = _notation(expr.left, rename), _notation(expr.right, rename)
        if isinstance(expr.op, (ast.Div, ast.FloorDiv)):
            fraction = rf"\frac{{{left}}}{{{right}}}"
            return "⌊" + fraction + "⌋" if isinstance(expr.op, ast.FloorDiv) else fraction
        if isinstance(expr.op, ast.Pow):
            return f"({left})^{{{right}}}"
        op = {ast.Add: "+", ast.Sub: "−", ast.Mult: "×", ast.Mod: " mod "}[type(expr.op)]
        return f"({left}{op}{right})"
    if isinstance(expr, ast.Call) and isinstance(expr.func, ast.Name) and not expr.keywords:
        name = expr.func.id
        if name not in FUNCTIONS:
            raise ValueError(f"不允许调用函数 {name}")
        count = len(expr.args)
        valid = count >= 2 if name in ("min", "max") else (
            count in (1, 2) if name in ("round", "log") else count == (2 if name == "pow" else 1))
        if not valid:
            raise ValueError(f"函数 {name} 的参数数量有误")
        args = [_notation(arg, rename) for arg in expr.args]
        if name == "sqrt":
            return rf"\sqrt{{{args[0]}}}"
        if name == "pow":
            return f"({args[0]})^{{{args[1]}}}"
        return f"{name}({','.join(args)})"
    raise ValueError("只允许数字、变量、算术运算和白名单数学函数")


def render_masked_notation(expression: str, rename: Callable[[str], str]) -> str:
    """Render structured math notation by renaming variables directly on the validated AST."""
    tree, _, _ = parse_expression(expression)
    return "Φ_{custom}=" + _notation(tree, rename)


@lru_cache(maxsize=256)
def parse_expression(expression: str) -> tuple[ast.expr, tuple[str, ...], str]:
    """Parse once, bound work before recursion and collect referenced variables."""
    if not expression.strip() or len(expression) > 1024 or not expression.isascii() or "#" in expression:
        raise ValueError("请使用 1 至 1024 个英文字符输入算术表达式")
    try:
        tree = ast.parse(expression.strip(), mode="eval").body
    except (SyntaxError, RecursionError) as error:
        raise ValueError(f"公式语法错误，位置 {getattr(error, 'offset', None) or 1}") from error
    nodes = list(ast.walk(tree))
    if len(nodes) > 160:
        raise ValueError("公式过于复杂，请拆分为多个节点")
    notation = _notation(tree)
    functions = {part.func for part in nodes if isinstance(part, ast.Call)}
    names = tuple(dict.fromkeys(part.id for part in nodes if isinstance(part, ast.Name) and part not in functions))
    return tree, names, "Φ_{custom}=" + notation


def _arithmetic(expr: ast.expr, values: Mapping[str, float]) -> float:
    """Interpret validated nodes directly with scalar operations only."""
    if isinstance(expr, ast.Constant):
        return _number(expr.value)
    if isinstance(expr, ast.Name):
        if expr.id not in values:
            raise ValueError(f"变量 {expr.id} 未定义，请检查上游连线或变量表")
        return _number(values[expr.id])
    if isinstance(expr, ast.UnaryOp):
        value = _arithmetic(expr.operand, values)
        return -value if isinstance(expr.op, ast.USub) else value
    if isinstance(expr, ast.BinOp):
        a, b = _arithmetic(expr.left, values), _arithmetic(expr.right, values)
        return _number(OPERATORS[type(expr.op)](a, b))
    if isinstance(expr, ast.Call) and isinstance(expr.func, ast.Name):
        args = [_arithmetic(arg, values) for arg in expr.args]
        if expr.func.id == "round" and len(args) == 2:
            if not args[1].is_integer() or abs(args[1]) > 308:
                raise ValueError("round 的位数须为 -308 至 308 的整数")
            return _number(round(args[0], int(args[1])))
        return _number(FUNCTIONS[expr.func.id](*args))
    raise ValueError("不支持的运算")


def custom_config(node: Mapping[str, Any]) -> dict:
    """Validate a draft against the same defaults presented by the creator."""
    kind = node["type"]
    defaults = (TRANSFORM if kind in TRANSFORM else CUSTOM)[kind][3]
    supplied = node.get("config", {})
    if not isinstance(supplied, dict):
        raise NodeInputError(node["id"], "节点参数必须为对象")
    config = {**defaults, **supplied}
    try:
        for name, default in defaults.items():
            if type(default) is float:
                config[name] = _number(config[name])
            elif type(config[name]) is not type(default) or isinstance(default, str) and not config[name].strip():
                raise ValueError(f"参数 {name} 的类型或内容无效")
        if len(config["label"]) > 128:
            raise ValueError("节点名称过长")
        if kind == "transform.temperature_bias" and not -150 <= config["offset_k"] <= 150:
            raise ValueError("温度偏置 offset_k 必须在 -150 至 150 K 之间")
        if kind == "custom.formula":
            if config["target_zone"] not in ("cabin", "cockpit", "split", "inherit"):
                raise ValueError("目标舱必须为 cabin、cockpit、split 或 inherit")
            if config["apply_to_total"] and config["unit"] != "W":
                raise ValueError("计入总热载荷的公式必须以 W 为单位")
            if len(config["variables"]) > 64:
                raise ValueError("变量数量超过 64")
            reserved = set(CONTEXT) | set(FUNCTIONS)
            for variable in config["variables"]:
                if not isinstance(variable, dict) or not isinstance(variable.get("unit", "-"), str):
                    raise ValueError("变量需包含名称、数值和单位")
                name = variable.get("name")
                _check_name(name)
                if name in reserved:
                    raise ValueError(f"变量 {name} 重复或与内置名称冲突")
                reserved.add(name)
                _number(variable.get("value"))
            parse_expression(config["expression"])
    except (ValueError, OverflowError) as error:
        raise NodeInputError(node["id"], str(error)) from error
    return config


def _short_hash(text: str) -> str:
    """Return a deterministic 8-hex FNV-1a digest matching frontend/src/workflow/graph.js."""
    digest = 0x811C9DC5
    for byte in text.encode("utf-8"):
        digest = ((digest ^ byte) * 0x01000193) & 0xFFFFFFFF
    return f"{digest:08x}"


def output_name(node_id: str) -> str:
    """Provide a deterministic <=40-char expression identifier for arbitrary Unicode or long canvas IDs."""
    name = re.sub(r"[^A-Za-z0-9]+", "_", node_id).strip("_")
    if not name:
        return f"node_{_short_hash(node_id)}"
    if not name[0].isalpha() or name in CONTEXT or name in FUNCTIONS or keyword.iskeyword(name):
        name = "node_" + name
    if len(name) > 40:
        name = f"{name[:31].rstrip('_')}_{_short_hash(node_id)}"
    return name


def allocate_load(value: float, zone: str, pair: tuple[float, float] | None) -> dict[str, float]:
    """Allocate signed formula or fallback power, preserving opposing zero-net streams."""
    if zone == "inherit" and pair is not None:
        left, right = pair
        net = left + right
        if abs(net) > 1e-12:
            scale = value / net
            left, right = left * scale, right * scale
        elif abs(value) > 1e-12:
            left, right = 0.0, value
    else:
        fraction = {"cockpit": 1.0, "split": 0.5, "cabin": 0.0, "inherit": 0.0}[zone]
        left, right = value * fraction, value * (1.0 - fraction)
    return {"value": value, "total_w": value, "cockpit_w": _number(left), "cabin_w": _number(right)}


def calculate_transform(kind: str, inputs: Mapping[str, float], config: dict, context: dict) -> dict[str, float]:
    """Apply a single physical operation without consulting a load snapshot."""
    try:
        value = _number(inputs["input"])
        if kind == "transform.temperature_bias":
            result = value + config.get("offset_k", 0.0)
        else:
            result = value * config.get("factor", 1.0)
        return {"output": _number(result)}
    except (ValueError, OverflowError) as error:
        raise NodeInputError(context["node_id"], f"变换数值无效，{error}", port="input") from error


def calculate_custom(kind: str, inputs: Mapping[str, float], config: dict, context: dict) -> dict:
    """Return scalar output and prospective zone deltas for one registered node."""
    case_id = context.get("scenario_id")
    try:
        if kind == "custom.formula":
            variables = {item["name"]: item["value"] for item in config["variables"]}
            root, used, _ = parse_expression(config["expression"])
            duplicates = variables.keys() & inputs.keys() & set(used)
            if duplicates:
                raise ValueError(f"变量与上游输出重名 {sorted(duplicates)}")
            value = _arithmetic(root, {**inputs, **variables})
            return allocate_load(value, config["target_zone"], context.get("inherit_split"))
        elif kind == "custom.heat_source":
            factor = config["cold_factor"] if context.get("cold") else 1.0
            left, right = config["cockpit_w"] * factor, config["cabin_w"] * factor
            value = left + right
        else:
            multiplier = config["factor"] - 1.0
            half = config["offset_w"] / 2
            left = multiplier * inputs["cockpit_w"] + half
            right = multiplier * inputs["cabin_w"] + half
            value = multiplier * inputs["total_w"] + config["offset_w"]
        return {"value": _number(value), "total_w": _number(value), "cockpit_w": _number(left), "cabin_w": _number(right)}
    except ZeroDivisionError as error:
        raise NodeInputError(context["node_id"], "公式除数为零，请检查分母", case_id) from error
    except (ValueError, OverflowError) as error:
        raise NodeInputError(context["node_id"], f"公式数值或定义域错误，{error}", case_id) from error
