"""Load an agent-authored formula document against its versioned JSON contract."""

import json
from pathlib import Path
from typing import Any

from .project_io import input_error, parse_json, validate_value


DERIVATION_SCHEMA_PATH = Path(__file__).with_name("derivation.schema.json")
DERIVATION_SCHEMA = json.loads(DERIVATION_SCHEMA_PATH.read_text(encoding="utf-8"))


def load_derivation(source: Path | str) -> dict[str, Any]:
    """Load a JSON file or string and report invalid formula fields by path."""
    content = parse_json(source.read_text(encoding="utf-8-sig") if isinstance(source, Path) else source)
    validate_value(content, DERIVATION_SCHEMA, "formula")
    for block_index, block in enumerate(content["derivations"]):
        for step_index, step in enumerate(block.get("steps", [])):
            location = f"formula.derivations[{block_index}].steps[{step_index}]"
            if "text" not in step and "equation" not in step:
                raise input_error(location, "expected text or equation", step)
            if "number" in step and "equation" not in step:
                raise input_error(location + ".equation", "required when an equation number is provided", None)
    return content
