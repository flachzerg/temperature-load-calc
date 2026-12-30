import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync } from "node:fs"
import test from "node:test"
import { fileURLToPath } from "node:url"
import { buildWorkbenchRun, canSolveLocally, getWorkbenchNodeTrace } from "../src/workbenchBridge.ts"
import type { Project, Values, SegmentBreakdown } from "../src/types.ts"

const focus = "air-ISAplus35-0"
type Reference = {
  project: Project & Record<string, unknown> & {
    workflow: { nodes: {id: string; type: string; enabled?: boolean}[]; edges: {from: string; to: string}[] }
  }
  cases: {
    scenario_id: string
    total_w: number
    wall_w: number
    final_totals: { by_zone: Values; segment_breakdown: Record<string, SegmentBreakdown> }
    sankey: { sources: {id: string; total_w: number; by_zone: Values}[]; excluded: {id: string}[] }
  }[]
  trace: { outputs: { value: number }[] }
}

/** Exercise the actual loopback calculate and retained trace routes on an OS-assigned port. */
function liveReference(): Reference {
  const root = fileURLToPath(new URL("../../../", import.meta.url))
  const local = fileURLToPath(new URL("../../../.venv/Scripts/python.exe", import.meta.url))
  const python = existsSync(local) ? local : "uv"
  const input = `"""Read the native handoff through the workbench HTTP API."""
import http.client
import json
import threading
from typing import Any
from temperature_load.server import _bind_server
from temperature_load.domains.thermal_cabin.vnext.adapter import derive_from_baseline, HANDOFF

def post(path: str, data: dict[str, Any]) -> dict[str, Any]:
    """Send one JSON request and preserve the full HTTP error body."""
    conn = http.client.HTTPConnection("127.0.0.1", server.server_port, timeout=30)
    try:
        conn.request("POST", "/api/workflow/" + path, json.dumps(data), {"Content-Type": "application/json"})
        response = conn.getresponse()
        payload = json.loads(response.read())
        if response.status != 200:
            raise RuntimeError(path, response.status, payload)
        return payload
    finally:
        conn.close()

project = derive_from_baseline(HANDOFF)
with _bind_server(0) as server:
    server.workflow_plugins = []
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    try:
        run = post("calculate", dict(project=project, scenario_id="${focus}"))
        trace = post("trace", dict(run_id=run["run_id"], scenario_id="${focus}", node_id="balance"))
        print(json.dumps(dict(project=project, cases=run["cases"], trace=trace["cases"][0]["trace"]), allow_nan=False))
    finally:
        server.shutdown()
        thread.join()
`
  return JSON.parse(execFileSync(python, [...(python === "uv" ? ["run", "--no-sync", "python"] : []), "-"], {
    cwd: root, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" }, input, encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024, timeout: 60000,
  }))
}
const reference = liveReference(), { project } = reference

test("Live Python /api/workflow/calculate parity for all 82 cases, zones, segments and sources", () => {
  const snapshot = structuredClone(project)
  const run = buildWorkbenchRun(project, { activeCaseId: focus, signature: "edits" })
  assert.equal(run.cases.length, 82)
  assert.equal(reference.cases.length, 82)
  assert.match(run.run_id, /^ts-local-/)
  assert.equal(run.engine, "thermal-core-ts")
  assert.equal(run.signature, "edits")
  assert.equal(run.active_case_id, focus)
  assert.equal(run.scenario_set_id, project.scenario_sets[0].id)
  assert.equal(run.envelope_summary.case_count, 82)
  assert.ok(Object.values(run.envelope_summary.extremes).every(Boolean))
  let worst = 0, closure = 0, residual = 0
  const close = (value: number, expected: number, field: string): void => {
    const error = Math.abs(value - expected)
    assert.ok(error < 1e-9, field + ": " + value + " vs " + expected)
    worst = Math.max(worst, error)
  }
  for (const [i, row] of run.cases.entries()) {
    const expected = reference.cases[i], id = row.scenario_id
    assert.equal(id, expected.scenario_id)
    close(row.total_w, expected.total_w, id)
    close(row.wall_w, expected.wall_w, id + ".wall")
    for (const [zone, q] of Object.entries(expected.final_totals.by_zone)) close(row.zone_loads[zone], q, id + zone)
    assert.equal(row.sankey.balance.passed, true)
    residual = Math.max(residual, Math.abs(row.sankey.balance.residual_w))
    assert.equal(row.sankey.sources.length, expected.sankey.sources.length)
    assert.deepEqual(row.sankey.excluded.map((s) => s.id), expected.sankey.excluded.map((s) => s.id))
    for (const p of expected.sankey.sources) {
      const source = row.sankey.sources.find((s) => s.category === p.id)!
      close(source.total_w, p.total_w, id + p.id)
      for (const [zone, q] of Object.entries(p.by_zone)) close(source.by_zone[zone], q, id + p.id + zone)
    }
    for (const seg of row.segment_loads) {
      const r = expected.final_totals.segment_breakdown[seg.segment_id]
      close(seg.total_w, r.total_w, id + seg.segment_id)
      close(seg.wall_w + seg.ribs_w, r.wall_w, id + seg.segment_id + ".wall")
    }
    closure = Math.max(closure, Math.abs(row.segment_loads.reduce((a, s) => a + s.total_w, 0) - row.total_w))
  }
  assert.ok(closure < 1e-9 && residual < 1e-9)
  const detail = run.active_case_detail
  close(detail.total_w, 6998.57855438952, focus)
  close(detail.node_outputs.balance.value_w!, reference.trace.outputs[0].value, "balance")
  for (const s of detail.segment_loads) {
    const physical = detail.physical_outputs.segments[s.segment_id]
    close(physical.heat_w, s.wall_w + s.ribs_w, s.segment_id)
    assert.equal(physical.net_skin_area_m2, s.net_area_m2)
  }
  assert.deepEqual(project, snapshot)
  console.log({ design_w: detail.total_w, residual_w: detail.sankey.balance.residual_w,
    max_abs_error_w: worst, max_segment_error_w: closure, max_residual_w: residual })
})

test("All graph nodes and Sankey links resolve to formula substitutions, including a nonfocused point", () => {
  const run = buildWorkbenchRun(project)
  for (const {id, type} of project.workflow.nodes) {
    const trace = getWorkbenchNodeTrace(project, { scenarioId: focus, nodeId: type })
    assert.equal(trace.node_id, id)
    assert.ok(trace.formula_text && trace.steps.length && trace.inputs_grouped[0].items.length)
    assert.equal(trace.substitutions.length, trace.inputs.length)
    assert.deepEqual(trace.outputs[0].value, run.cases.find((r) => r.scenario_id === focus)!.node_outputs[id].value)
  }
  for (const source of run.active_case_detail.sankey.sources)
    assert.equal(run.active_case_detail.node_traces[source.node_id].outputs[0].name, source.port)
  assert.throws(() => getWorkbenchNodeTrace(project, { scenarioId: focus, nodeId: "missing" }), /missing/)
  assert.throws(() => buildWorkbenchRun(project, { scenarioSetId: "missing" }), /missing/)
  assert.throws(() => buildWorkbenchRun(project, { activeCaseId: "missing" }), /missing/)
})

test("Route only native graphs, including renamed instances, to the local solver", () => {
  assert.equal(canSolveLocally(project), true)
  for (const candidate of [null, {}, { ...project, domain_id: "equipment_bay" }, { ...project, model: {} },
    { ...project, workflow: { ...project.workflow, strategies: { plugin: "custom" } } },
    { ...project, workflow: { ...project.workflow, edges: [] } }, { ...project, workflow_plugins: ["extra"] },
    { ...project, workflow: { ...project.workflow, plugin_id: "custom" } }])
    assert.equal(canSolveLocally(candidate), false)
  const copy = structuredClone(project), graph = copy.workflow
  const node = graph.nodes.find((n) => n.id === "wall")!
  node.enabled = false
  assert.equal(canSolveLocally(copy), false)
  node.enabled = true
  node.type = "custom.formula"
  assert.equal(canSolveLocally(copy), false)
  node.type = "parametric.wall"
  node.id = "shell"
  for (const edge of graph.edges) {
    if (edge.from === "wall") edge.from = "shell"
    if (edge.to === "wall") edge.to = "shell"
  }
  assert.equal(canSolveLocally(copy), true)
  assert.equal(getWorkbenchNodeTrace(copy, { scenarioId: focus, nodeId: "shell" }).node_type, "parametric.wall")
})

test("Interzone transfers cancel, channel switches retain exclusions and case selection is isolated", () => {
  const copy = structuredClone(project)
  copy.scenario_sets.push({ id: "other", scenarios: [
    { id: "test", ambient_c: 20, zone_temperatures: { cockpit: 27, cabin: 19 } },
  ] })
  copy.model.segments[2].floor.adjacent = { kind: "zone", zone_id: "cockpit", temp_mode: "adjacent" }
  copy.workflow.options = { switches: { wall: false, transient: true } }
  const run = buildWorkbenchRun(copy, { scenarioSetId: "other" })
  assert.equal(run.cases.length, 1)
  const { sankey, floor_w, transient } = run.active_case_detail
  assert.equal(floor_w, 0)
  assert.ok(transient.length)
  assert.ok(sankey.transfers.some((t) => t.heat_w > 0))
  assert.ok(sankey.excluded.some((t) => t.reason_code === "wall_switch_off"))
  assert.equal(sankey.balance.passed, true)
})
