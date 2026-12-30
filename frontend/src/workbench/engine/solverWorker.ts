import { buildWorkbenchRun, compareSchemes, getWorkbenchNodeTrace } from "../../../../packages/thermal-core/src/index.ts"
import type { SchemeComparisonInput, WorkbenchRunOptions, WorkbenchTraceOptions } from "../../../../packages/thermal-core/src/index.ts"

/** Data-only protocol shared with the scheduler. Cancellation stays on the requesting side. */
export type SolverRequest =
  | { type: "solve"; project: Record<string, unknown>; options: WorkbenchRunOptions }
  | { type: "trace"; project: Record<string, unknown>; options: WorkbenchTraceOptions }
  | { type: "compare"; base: SchemeComparisonInput; target: SchemeComparisonInput; options: { caseId?: string } }

/** Dispatch exactly one request, preserving the request id even for validation or calculation failures. */
self.onmessage = ({ data }: MessageEvent<SolverRequest & { id: number }>): void => {
  const { id } = data
  try {
    switch (data.type) {
      case "solve":
        self.postMessage({ id, result: buildWorkbenchRun(data.project, data.options) })
        break
      case "trace":
        self.postMessage({ id, result: getWorkbenchNodeTrace(data.project, data.options) })
        break
      case "compare":
        self.postMessage({ id, result: compareSchemes(data.base, data.target, data.options) })
        break
      default:
        throw new TypeError("Unknown local solver request")
    }
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error(String(cause))
    self.postMessage({ id, error: { name: error.name, message: error.message, stack: error.stack } })
  }
}
