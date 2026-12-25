"""Route historical downloads to the unchanged delivery renderers."""

from ...project_io import InputError
from ...workbench.contracts import Download, Row
from ...workbench.exports import MEDIA
from ...workflow_report import (
    generate_workflow_csv, generate_workflow_docx, generate_workflow_html, generate_workflow_json,
)

FORMATS = {
    "docx": ("thermal-load-report.docx", "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
             generate_workflow_docx),
    "html": ("thermal-load-calculation.html", "text/html; charset=utf-8", generate_workflow_html),
    "csv": ("thermal-load-results.csv", MEDIA["csv"], generate_workflow_csv),
    "json": ("workflow-result.json", MEDIA["json"], generate_workflow_json),
}


def historical_export(result: Row, kind: str) -> Download:
    """Preserve the original file names, media types and report generators."""
    if kind not in FORMATS:
        raise InputError(f"Unknown workflow export format {kind!r}")
    name, media, renderer = FORMATS[kind]
    return name, media, renderer(result)
