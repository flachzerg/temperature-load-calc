"""Project a validated graph onto public identifiers and isolate unpublished fields."""

from __future__ import annotations

import hashlib
import re
from typing import Any, Iterable, Mapping
from unicodedata import normalize
from urllib.parse import parse_qsl, unquote, urlsplit

from .custom_nodes import CONTEXT, output_name, parse_expression

_HTTP = re.compile(r"""https?://[^\s'"<>]+""", re.I)
_LOCAL = re.compile(r"""file:[/\\]|(?<![a-z0-9_])[a-z]:[/\\]|\\\\[^\s\\]+\\|(?:^|[=,;:|('"\[])/[^/>]""", re.I)
_TOKEN = re.compile(r"[a-zA-Z_][a-zA-Z_0-9]*")
_PATH_KEYS = {"path", "origin", "filepath", "file_path", "absolute_path", "local_path"}
_HIDDEN = "[local path omitted]"


def _decoded(value: str) -> str:
    """Normalize full-width punctuation and escaped percent signs before examining components."""
    return normalize("NFKC", unquote(re.sub(r"%(?:25)+(?=[a-fA-F0-9]{2})", "%", value)))


def _url_contains_path(url: str) -> bool:
    """Keep the URL's own hierarchy public and inspect embedded paths as separate values."""
    try:
        parts = urlsplit(url)
    except ValueError:
        return True
    for component in (parts.query, parts.fragment):
        for pair in parse_qsl(component, keep_blank_values=True):
            if any(_LOCAL.search(item) or item.startswith("//") for item in (_decoded(v).strip() for v in pair)):
                return True
    # A slash decoded inside a segment is data, not an HTTP path separator.
    if any(_LOCAL.search(_decoded(segment)) for segment in parts.path.split("/") if "%" in segment):
        return True
    address = _decoded(parts.netloc + parts.path)
    # Balanced parenthesized document titles may precede another URL segment.
    address = re.sub(r"\([^()/\\]*\)", "title", address)
    return bool(re.search(r"""(?:[=(\[|;:)]|\.\w+,)/|[a-z]:[/\\]|file:|\\|//""", address, re.I))


def is_local_path_text(text: str) -> bool:
    """Distinguish filesystem references in free text from document URLs and division."""
    if not isinstance(text, str) or not text or not any(ch in text for ch in "/\\%／"):
        return False
    if "://" in text:
        if any(_url_contains_path(match[0]) for match in _HTTP.finditer(text)):
            return True
        text = _HTTP.sub("", text)
    value = _decoded(text).strip()
    if _LOCAL.search(value) or value.startswith("//"):
        return True
    # Mixed-language annotations can adjoin a path without intervening whitespace.
    if re.search(r"(?:[^\x00-\x7f]|\s)/[^\s/][^/<>]*/[^\s<>]+", value):
        try:
            parse_expression(value)
        except ValueError:
            return True
    return False


def is_private(node: Mapping[str, Any]) -> bool:
    """Accept node-level and config-level visibility, including on incomplete requests."""
    config = node.get("config")
    return node.get("visibility") in ("local", "internal") or (
        isinstance(config, Mapping) and config.get("visibility") in ("local", "internal")
    )


def opaque_private_id(node_id: str) -> str:
    """Derive a stable public base name without revealing a private path."""
    return "private_" + hashlib.sha256(node_id.encode()).hexdigest()[:8]


def _private_node(item: Mapping[str, Any], key: str) -> dict:
    """Publish only the graph identity, enablement and numeric coordinates."""
    result = {"id": key, "type": item["type"], "enabled": item.get("enabled", True), "visibility": "redacted"}
    position = item.get("position")
    if isinstance(position, dict):
        result["position"] = {axis: position[axis] for axis in ("x", "y") if type(position.get(axis)) in (int, float)}
    return result


class PrivacyContext:
    """Bind public names to actual producer ports once, before any scenarios run."""

    def __init__(self, nodes: Iterable[dict], consumed: Mapping[str, dict] | None = None) -> None:
        """Reserve existing identifiers and disambiguate aliases by their consuming node."""
        index = {n["id"]: n for n in nodes if isinstance(n, dict) and isinstance(n.get("id"), str)}
        self.private = {key for key, node in index.items() if is_private(node)}
        self.ids: dict[str, str] = {}
        reserved = set(index) | {output_name(key) for key in index}
        for key in sorted(self.private):
            if not is_local_path_text(key):
                continue
            base = candidate = opaque_private_id(key)
            suffix = 0
            while candidate in reserved:
                suffix += 1
                candidate = f"{base}_{suffix}"
            self.ids[key] = candidate
            reserved.add(candidate)
        self.aliases: dict[str, dict[str, str]] = {}
        for consumer, refs in (consumed or {}).items():
            names = {}
            for ref, (_, used) in refs.items():
                source = ref.rpartition(".")[0]
                if source in self.ids:
                    prefix = output_name(source)
                    names.update({name: self.ids[source] + name[len(prefix):] for name in used})
            if names:
                self.aliases[consumer] = names

    def public_id(self, key: str) -> str:
        """Return the same identity for a node, its ledger entries and its edges."""
        return self.ids.get(key, key)

    def alias(self, key: str) -> str:
        """Return a source's public expression prefix."""
        return self.ids.get(key, output_name(key))

    def text(self, key: str, value: str) -> str:
        """Rewrite bound tokens once, leaving unrelated constants and context variables intact."""
        names = self.aliases.get(key)
        return _TOKEN.sub(lambda m: names.get(m[0], m[0]), value) if names else value

    def node(self, node: dict) -> dict:
        """Strip private metadata before projecting either the editor plan or the exported graph."""
        key = node["id"]
        if key in self.private:
            return _private_node(node, self.public_id(key))
        if key in self.aliases:
            config = node["config"]
            return {**node, "config": {**config, "expression": self.text(key, config["expression"])}}
        return node

    def graph(self, workflow: Mapping[str, Any]) -> dict:
        """Map both typed endpoints and React Flow handles without reparsing the expression graph."""
        edges = []
        for original in workflow["edges"]:
            edge = dict(original)
            for field in ("source", "target", "from", "to"):
                value = edge.get(field)
                if isinstance(value, str):
                    key, dot, port = value.rpartition(".")
                    edge[field] = self.ids.get(value, self.public_id(key) + dot + port)
            edges.append(edge)
        return {**workflow, "nodes": [self.node(n) for n in workflow["nodes"]], "edges": edges}

    def disclosures(self, plan: dict, execution: dict, devices: dict) -> dict[str, set[str]]:
        """Limit private and derived outputs to the exact ports contributing to public loads."""
        limited: dict[str, set[str]] = {}
        if not self.private:
            return limited
        for key in execution["execution_order"]:
            runtime = execution["nodes"][key]
            refs = plan["consumed"].get(key)
            if refs is None:
                refs = [ref for _, ref in plan["incoming"][key]] if "outputs" in runtime else ()
            hidden = any(src in limited and port not in limited[src]
                         for src, _, port in (ref.rpartition(".") for ref in refs))
            if key not in self.private and not (hidden and runtime["status"] == "passed"):
                continue
            selected = plan["balance_ports"].get(key, set())
            applied = key in devices or execution["extensions"].get(key, {}).get("included")
            if not applied:
                limited[key] = set()
            elif selected and not selected.intersection({"value", "total_w", "equipment_heat"}):
                limited[key] = selected
            else:
                limited[key] = {"value", "total_w", "equipment_heat", "cockpit_w", "cabin_w"}
        return limited

    def diagnostic(self, message: str) -> str:
        """Mask raw references and even disconnected aliases in unvalidated error messages."""
        for source in sorted(self.ids, key=len, reverse=True):
            message = message.replace(source, self.ids[source])
        stems = {output_name(key): safe for key, safe in self.ids.items()}

        def replace(match: re.Match[str]) -> str:
            """Resolve a diagnostic token while protecting built-in context names."""
            token = match[0]
            if token not in CONTEXT:
                for stem, safe in stems.items():
                    suffix = token.removeprefix(stem)
                    if suffix != token and (suffix in ("", "_w", "_value") or suffix.startswith("__")):
                        return safe + suffix
            return token

        return _TOKEN.sub(replace, message) if stems else message


def build_private_id_map(nodes: Iterable[dict]) -> tuple[dict[str, str], dict[str, str]]:
    """Keep the original ID inspection API for consumers outside the editor."""
    ids = PrivacyContext(nodes).ids
    return ids, {output_name(key): value for key, value in ids.items()}


def mask_error_payload(payload: dict, workflow: Any) -> dict:
    """Apply the graph's identifier policy even if validation stopped before compilation."""
    nodes = workflow.get("nodes") if isinstance(workflow, dict) else None
    privacy = PrivacyContext(nodes if isinstance(nodes, list) else [])
    return redact(payload, privacy)


def redact(value: Any, diagnostics: PrivacyContext | None = None) -> Any:
    """Copy a JSON tree, sharing repeated trace objects and concealing local provenance."""
    seen: dict[int, Any] = {}
    strings: dict[str, str] = {}
    public_keys: set[tuple[str, ...]] = set()

    def clean(item: Any) -> Any:
        """Handle structured metadata before inspecting remaining public text."""
        if isinstance(item, str):
            if item not in strings:
                text = diagnostics.diagnostic(item) if diagnostics else item
                strings[item] = _HIDDEN if is_local_path_text(text) else text
            return strings[item]
        if not isinstance(item, (dict, list, tuple)):
            return item
        identity = id(item)
        if identity in seen:
            return seen[identity]
        if type(item) is list:
            result = [clean(entry) for entry in item]
        elif isinstance(item, (list, tuple)):
            result = type(item)(clean(entry) for entry in item)
        elif ("id" in item and "type" in item and is_private(item)
              and isinstance(item["id"], str) and isinstance(item["type"], str)):
            key = item["id"]
            result = _private_node(item, opaque_private_id(key) if is_local_path_text(key) else key)
        elif item.get("visibility") in ("internal", "local"):
            result = {"source_id": "redacted", "visibility": "redacted"}
            digest = item.get("content_hash")
            if isinstance(digest, str) and re.fullmatch("[a-fA-F0-9]{16,64}", digest):
                result["content_hash"] = digest
        elif type(item) is dict and tuple(item) in public_keys:
            # Repeated ledger rows have the same public field names but independent values.
            result = item.copy()
            for name, entry in item.items():
                if type(entry) is float or type(entry) is int or entry is None:
                    continue
                if type(entry) is str and entry in strings:
                    result[name] = strings[entry]
                else:
                    result[name] = clean(entry)
        else:
            result = {clean(name): _HIDDEN if name in _PATH_KEYS and not (name == "path" and "equals" in item)
                      else clean(entry) for name, entry in item.items()}
            # Only reuse key checks that cannot depend on values, visibility or path context.
            if (type(item) is dict and len(public_keys) < 1024 and _PATH_KEYS.isdisjoint(item)
                    and all(type(name) is str for name in item) and tuple(result) == tuple(item)):
                public_keys.add(tuple(item))
        seen[identity] = result
        return result

    return clean(value)
