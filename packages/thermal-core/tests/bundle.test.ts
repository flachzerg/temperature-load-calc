import test from "node:test"
import assert from "node:assert/strict"
import { build } from "../../../frontend/node_modules/vite/dist/node/index.js"
import { fileURLToPath } from "node:url"
test("Vite produces a self-contained ES library without writing dist", async () => {
  const entry = fileURLToPath(new URL("../src/index.ts", import.meta.url))
  const result = await build({
    configFile: false,
    logLevel: "error",
    build: { write: false, lib: { entry, formats: ["es"], fileName: "thermal-core" } },
  })
  const chunks = [result]
    .flat()
    .flatMap((r) => r.output)
    .filter((c) => c.type === "chunk")
  assert.equal(chunks.length, 1)
  assert.deepEqual(chunks[0].imports, [])
  assert.ok(chunks[0].exports.includes("solveBatch"))
})
