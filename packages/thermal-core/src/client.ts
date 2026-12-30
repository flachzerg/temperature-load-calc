import type {
  Batch,
  Input,
  PhysicsOptions,
  Scenario,
  SolvedCase,
  WorkerRequest,
  WorkerResponse,
} from "./types.ts"

/** Minimal structural transport implemented by a Web Worker or message port. */
export interface SolverPort {
  postMessage(message: WorkerRequest): void
  addEventListener(type: "message", listener: (e: { data: WorkerResponse }) => void): void
  removeEventListener(type: "message", listener: (e: { data: WorkerResponse }) => void): void
}
/** Correlated, asynchronous solver with an explicit listener lifetime. */
export interface SolverClient {
  solveCase(project: Input, scenario: Scenario, options?: PhysicsOptions): Promise<SolvedCase>
  solveBatch(project: Input, scenarios?: Scenario[], options?: PhysicsOptions): Promise<Batch>
  dispose(): void
}
let nextId = 0
/** Attach one reply listener and reject pending work on disposal without owning the worker. */
export function createSolverClient(port: SolverPort): SolverClient {
  const pending = new Map<string, { resolve: (r: SolvedCase | Batch) => void; reject: (e: Error) => void }>()
  let closed = false
  const receive = ({ data }: { data: WorkerResponse }): void => {
    const task = pending.get(data.id)
    if (!task) return
    pending.delete(data.id)
    if ("error" in data) task.reject(Object.assign(new Error(data.error.message), data.error))
    else task.resolve(data.result)
  }
  port.addEventListener("message", receive)
  const request = <T extends SolvedCase | Batch>(message: WorkerRequest): Promise<T> =>
    new Promise<T>((resolve, reject) => {
      if (closed) throw new Error("Solver client disposed")
      pending.set(message.id, { resolve: (r) => resolve(r as T), reject })
      try {
        port.postMessage(message)
      } catch (error) {
        pending.delete(message.id)
        throw error
      }
    })
  return {
    solveCase: (project, scenario, options) =>
      request<SolvedCase>({ type: "case", id: String(++nextId), project, scenario, options }),
    solveBatch: (project, scenarios, options) =>
      request<Batch>({ type: "batch", id: String(++nextId), project, scenarios, options }),
    dispose: (): void => {
      closed = true
      port.removeEventListener("message", receive)
      for (const p of pending.values()) p.reject(new Error("Solver client disposed"))
      pending.clear()
    },
  }
}
