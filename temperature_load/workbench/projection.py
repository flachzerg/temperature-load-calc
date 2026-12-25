"""Create public manifests from domain-supplied presentation metadata."""

from .contracts import Row, ViewProjection


def projection(stages: list[str], modules: list[tuple[int, str, str, list[str]]],
               metrics: list[tuple[str, str, str]], columns: list[tuple[str, str, str]],
               extremes: list[tuple[str, str, str, str]], formats: list[str],
               slots: dict[str, str] | None = None) -> Row:
    """Expand ordered stage, node, column and extrema declarations into a manifest."""
    def column(key: str, label: str, unit: str) -> Row:
        """Use a single field identifier in summaries and data tables."""
        return {"key": key, "label": label, "unit": unit}

    return ViewProjection(
        stages=[{"id": i, "title": title} for i, title in enumerate(stages, 1)],
        modules=[{"stage": stage, "id": key, "title": title, "node_types": types, "primary": types[-1]}
                 for stage, key, title, types in modules],
        metrics=[column(*item) for item in metrics],
        case_columns=[column(*item) for item in columns],
        extremes=[{"id": key, "label": label, "key": metric, "op": op} for key, label, metric, op in extremes],
        export_formats=formats, ui_slots=slots or {},
    ).to_dict()
