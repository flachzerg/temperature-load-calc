import test from "node:test"
import assert from "node:assert/strict"
import { handleWorkerRequest } from "../src/worker.ts"
import { createSolverClient } from "../src/client.ts"
import type { Aircraft, WorkerRequest, WorkerResponse } from "../src/types.ts"
test("Worker errors preserve field context", () => {
  const reply = handleWorkerRequest({
    id: "x",
    type: "batch",
    project: { model_version: "vnext-1" } as Aircraft,
  })
  assert.ok("error" in reply && reply.error.message.includes("frame_stations"))
})
test("Out-of-order replies and disposal settle the correct promises", async () => {
  let receive!: (event: { data: WorkerResponse }) => void
  const sent: WorkerRequest[] = []
  const client = createSolverClient({
    postMessage: (m) => sent.push(m),
    addEventListener: (_, fn) => {
      receive = fn
    },
    removeEventListener: (_, fn) => assert.equal(fn, receive),
  })
  const a = client.solveBatch({} as Aircraft),
    b = client.solveBatch({} as Aircraft)
  receive({ data: { id: sent[1].id, result: { cases: [], extremes: {} } } })
  assert.equal((await b).cases.length, 0)
  client.dispose()
  await assert.rejects(a, /disposed/)
  await assert.rejects(client.solveBatch({} as Aircraft), /disposed/)
})
