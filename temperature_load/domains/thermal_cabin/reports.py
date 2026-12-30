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


def historical_export(result: Row, kind: str, *, project: Row | None = None) -> Download:
    """Preserve the original file names, media types and report generators."""
    if kind not in FORMATS:
        raise InputError(f"Unknown workflow export format {kind!r}")
    name, media, renderer = FORMATS[kind]
    if kind == "docx":
        return name, media, generate_workflow_docx(result, project=project, embed_blueprint=False)
    if kind == "html":
        return name, media, generate_workflow_html(result, project=project)
    return name, media, renderer(result)


def parametric_export(result: Row, kind: str, *, project: Row | None = None) -> Download:
    """Render pure engineering DOCX or offline HTML calculation books for parametric/vNext runs."""
    if kind == "docx":
        name, media, _ = FORMATS["docx"]
        return name, media, generate_workflow_docx(result, project=project, embed_blueprint=False)
    if kind == "html":
        name, media, _ = FORMATS["html"]
        return name, media, generate_workflow_html(result, project=project)
    raise InputError(f"Unsupported parametric report format {kind!r}")
