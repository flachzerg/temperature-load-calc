import type { WorkerRequest, WorkerResponse } from "./types.ts"
import { solveBatch, solveCase } from "./parametricSolver.ts"

/** Dispatch a structured-cloneable message and serialize errors only at the transport boundary. */
export function handleWorkerRequest(request: WorkerRequest): WorkerResponse {
  const { id, project, options } = request
  try {
    if (request.type === "case") return { id, result: solveCase(project, request.scenario, options) }
    if (request.type === "batch") return { id, result: solveBatch(project, request.scenarios, options) }
    throw new TypeError("Unknown worker operation for " + id)
  } catch (error) {
    if (!(error instanceof Error)) throw error
    return { id, error: { name: error.name, message: error.message, stack: error.stack } }
  }
}
