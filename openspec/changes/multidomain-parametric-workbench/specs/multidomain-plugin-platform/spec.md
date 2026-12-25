# Specification: Multi-Domain Plugin Platform

## Requirement: Domain Registry and Isolated Execution
The backend MUST provide a `WorkflowRegistry` indexing workflows by `(domain_id, workflow_id, version)` and accepting `DomainPack` implementations via `register_domain(workflow_registry)` while preserving backward compatibility for `register(node_registry, strategy_registry)`.

### Scenario: Register and run an independent second domain
- GIVEN a new backend domain pack `equipment_bay` registered with `WorkflowRegistry`
- WHEN a client queries `GET /api/workflows?api_version=5` and runs `POST /api/workflow/calculate`
- THEN the server SHALL expose `equipment_bay` with its catalog, presets, `view_projection`, and strategies without modifying any cabin-specific module
- AND the frontend Shell SHALL render its canvas, strategy parameters, entity table, calculation results, and CSV/JSON export with ZERO edits to `frontend/src/workbench/`.

## Requirement: Privacy-Safe Schema-Driven Strategy Parameters
Every strategy with companion parameters MUST declare `StrategySpec.params_schema` using structured `binding` objects (`scope`, optional `owner_type`, `field`) without bare `path` keys so privacy redaction never strips catalog metadata.

### Scenario: Frontend renders strategy fields solely from backend schema
- GIVEN a strategy with `params_schema` returned by `/api/workflows`
- WHEN the user edits that strategy in `StrategyQuickEditor` or `Inspector`
- THEN the UI SHALL render typed controls, validate bounds, and commit changes using the backend schema without hardcoded frontend strategy-field tables.

## Requirement: Backward Compatibility and Anti-Overfitting
The platform MUST preserve v1/v2 project loading, API v4 responses, and exact numerical compatibility for `handoff_20261220_v1` (164 cases) without embedding domain-specific hacks in generic `workbench/` modules.
