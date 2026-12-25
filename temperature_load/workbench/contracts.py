"""Serializable editor metadata and the in-process domain extension points."""

from __future__ import annotations

from dataclasses import asdict, dataclass, field
from typing import Any, Literal, Protocol, runtime_checkable

from ..project_io import InputError

Row = dict[str, Any]
ValidationMode = Literal["static", "observed"]
Download = tuple[str, str, bytes]


@dataclass(frozen=True)
class DomainIdentity:
    """Identify one immutable workflow revision within a domain."""

    domain_id: str
    workflow_id: str
    version: int

    def __post_init__(self) -> None:
        """Reject malformed identities before indexing or lookup."""
        if not all(isinstance(key, str) and key.strip() for key in (self.domain_id, self.workflow_id)):
            raise InputError("domain_id and workflow_id must be nonempty strings")
        if type(self.version) is not int or self.version < 1:
            raise InputError(f"workflow.version must be a positive integer, received {self.version!r}")


@dataclass(frozen=True)
class FieldBinding:
    """Reference a single named property on a known owner."""

    scope: str
    field: str
    owner_type: str | None = None

    def __post_init__(self) -> None:
        """Apply the same restrictions to programmatic and imported metadata."""
        from .bindings import check_binding

        check_binding(self)

    def to_dict(self) -> Row:
        """Omit unused optional owner names."""
        return {k: v for k, v in asdict(self).items() if v is not None}


@dataclass(frozen=True)
class FieldSchema:
    """Describe a typed editor and its optional bounds in displayed units."""

    name: str
    label: str
    binding: FieldBinding
    unit: str = ""
    type: str = "number"
    min: float | None = None
    max: float | None = None
    default: Any = None
    required: bool = True
    choices: tuple[str, ...] = ()

    def to_dict(self) -> Row:
        """Produce the JSON shape consumed by both forms and strategy slots."""
        values = {k: v for k, v in asdict(self).items() if v is not None}
        values["binding"] = self.binding.to_dict()
        values["choices"] = list(self.choices)
        return values


@dataclass(frozen=True)
class EntitySchema:
    """Define the columns of one editable collection with stable row IDs."""

    id: str
    label: str
    fields: tuple[FieldSchema, ...]
    scope: str = "entity"

    def to_dict(self) -> Row:
        """Serialize column definitions without duplicating entity data."""
        return {"id": self.id, "label": self.label, "scope": self.scope, "key": "id",
                "fields": [column.to_dict() for column in self.fields]}


@dataclass(frozen=True)
class ViewProjection:
    """Supply presentation order, displayed measures and optional UI extensions."""

    stages: list[Row]
    modules: list[Row]
    metrics: list[Row]
    case_columns: list[Row]
    extremes: list[Row]
    export_formats: list[str]
    ui_slots: dict[str, str] = field(default_factory=dict)

    def to_dict(self) -> Row:
        """Return an independent manifest for each consumer."""
        return asdict(self)


@runtime_checkable
class CompiledRun(Protocol):
    """Run one validated model repeatedly with independent operating points."""

    def plan(self, **options: Any) -> Row:
        """Return a static or observed execution plan."""
        ...

    def execute_case(self, scenario: Row) -> Row:
        """Compute an operating point including its trace."""
        ...

    def compare_case(self, scenario: Row, request: Row | None, active: Row) -> Row | None:
        """Compare alternate implementations at the active operating point."""
        ...

    def summarize(self, cases: list[Row]) -> Row:
        """Aggregate unrounded results."""
        ...

    def build_snapshot(self, cases: list[Row], representative: str) -> Row:
        """Freeze the evidence used by reports."""
        ...


@runtime_checkable
class DomainPack(Protocol):
    """Implement one workflow revision, including its editor and export contract."""

    identity: DomainIdentity
    title: str

    def describe(self) -> Row:
        """Return editor metadata and available presets."""
        ...

    def compile(self, project: Row, workflow: Row) -> CompiledRun:
        """Bind a model to a graph and validate its inputs."""
        ...

    def resolve(self, project: Row, workflow: Row) -> Row:
        """Resolve effective parameters without running a batch."""
        ...

    def select(self, result: Row, scope: str | None, scenario_id: str | None, representative: str | None) -> Row:
        """Select result rows and rebuild the corresponding summary."""
        ...

    def export(self, result: Row, kind: str) -> Download:
        """Render a supported output format."""
        ...

    def parameters(self, project: Row, workflow: Row, kind: str, text: str | None) -> Row | Download:
        """Export parameters or validate and import an edited table."""
        ...
