import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { existsSync } from "node:fs"
import { projectToVnext } from "../src/legacy.ts"
import { compileProject, solveBatch } from "../src/parametricSolver.ts"
import { verifyExample31 } from "../src/example31.ts"
import type { LegacyProject, Project, PhysicsOptions, SolvedCase } from "../src/types.ts"

const root = fileURLToPath(new URL("../../../", import.meta.url))
const local = fileURLToPath(new URL("../../../.venv/Scripts/python.exe", import.meta.url))
const python = existsSync(local) ? local : "uv"
const output = execFileSync(
  python,
  [...(python === "uv" ? ["run", "--no-sync", "python"] : []), "packages/thermal-core/tests/reference.py"],
  {
    cwd: root,
    env: { ...process.env, PYTHONPATH: root, PYTHONDONTWRITEBYTECODE: "1" },
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  },
)
type Reference = {
  project: Project
  legacy?: LegacyProject
  options?: PhysicsOptions
  cases: SolvedCase[]
  median_ms: number
}
const { example, results } = JSON.parse(output) as {
  example: ReturnType<typeof verifyExample31>
  results: Record<string, Reference>
}

/** Compare every expected key, checking identity and array cardinality before numerical differences. */
function compare(
  actual: unknown,
  expected: unknown,
  path: string,
  errors: { watts: number; other: number },
): void {
  if (typeof expected === "number") {
    assert.equal(typeof actual, "number", path)
    const diff = Math.abs((actual as number) - expected)
    const watt = /(_w$|loads_w\.|delta_from_printed_w\.|by_zone\.|by_segment\.|walls\.)/.test(path)
    const metric = watt ? "watts" : "other"
    errors[metric] = Math.max(errors[metric], diff)
    assert.ok(diff < 1e-9, path + " expected " + expected + " got " + actual + " error " + diff)
  } else if (expected !== null && typeof expected === "object") {
    assert.ok(actual !== null && typeof actual === "object", path)
    if (Array.isArray(expected)) assert.equal((actual as unknown[]).length, expected.length, path)
    for (const [k, v] of Object.entries(expected))
      compare((actual as Record<string, unknown>)[k], v, path + "." + k, errors)
  } else assert.equal(actual, expected, path)
}
for (const key of ["textbook_recalculation", "si_recalculation"] as const)
  test("Python Example 3-1 " + key, () => {
    const errors = { watts: 0, other: 0 }
    assert.equal(Object.keys(example[key].loads_w).length, 10)
    compare(verifyExample31()[key], example[key], key, errors)
    console.log(key, errors)
  })
for (const [name, entry] of Object.entries(results)) {
  for (const format of entry.legacy
    ? ["native", "migrated"]
    : [name.startsWith("catalog/") ? "workbench" : "native"])
    test("Live Python parity " + name + " " + format, () => {
      const aliases: Record<string, PhysicsOptions> = {
        radiation: { radiation_model: "nonlinear" },
        auto: { h_interior_mode: "auto" },
        lumped: { transient_enabled: true },
      }
      const compiled = compileProject(
        format === "migrated" ? projectToVnext(entry.legacy!) : entry.project,
        aliases[name] ?? entry.options ?? undefined,
      )
      const batch = compiled.solveBatch(),
        errors = { watts: 0, other: 0 }
      compare(batch.cases, entry.cases, name, errors)
      for (const row of batch.cases)
        assert.ok(
          Math.abs(row.paths.reduce((q, p) => q + p.heat_w, 0) - row.total_w) < 1e-9,
          name + " " + row.id,
        )
      console.log(name, format, batch.cases.length, errors)
      if (name === "handoff-cabin-20261220") {
        assert.equal(batch.cases.length, 82)
        assert.equal(batch.cases.find((c) => c.id === "air-ISAplus35-0")?.total_w, 6998.57855438952)
        assert.equal(Object.keys(batch.extremes).length, 3)
        const rows = entry.project.scenario_sets.flatMap((set) => set.scenarios)
        for (const key of ["ground_hot", "air_hot", "cold_extreme"] as const) {
          const candidates = entry.cases.filter((_, i) =>
            key === "cold_extreme"
              ? rows[i].cold
              : rows[i].mode === (key === "air_hot" ? "flight" : "ground"),
          )
          candidates.sort((a, b) => (key === "cold_extreme" ? a.total_w - b.total_w : b.total_w - a.total_w))
          assert.equal(batch.extremes[key]?.id, candidates[0].id)
        }
        if (format === "native") {
          for (let i = 0; i < 4; i++) compiled.solveBatch()
          const samples = Array.from({ length: 11 }, () => {
            const start = performance.now()
            compiled.solveBatch()
            return performance.now() - start
          }).sort((a, b) => a - b)
          const full = Array.from({ length: 7 }, () => {
            const start = performance.now()
            solveBatch(entry.project)
            return performance.now() - start
          }).sort((a, b) => a - b)
          console.log("82 cases median ms", {
            ts: samples[5],
            python: entry.median_ms,
            speedup: entry.median_ms / samples[5],
            ts_with_preparation: full[3],
          })
        }
      }
    })
}
