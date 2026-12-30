import { positive, scalar, sum } from "./constants.ts"

/** Adiabatic fin tip solution for a rectangular web. */
export function finEfficiency(
  u: number,
  thickness: number,
  height: number,
  k: number,
): { m: number; efficiency: number } {
  const m = Math.sqrt(
    (2 * scalar(u, "surface U", 0)) /
      (positive(thickness, "web thickness") * positive(k, "fin conductivity")),
  )
  const x = m * scalar(height, "fin height", 0)
  return { m, efficiency: x < 1e-9 ? 1 : Math.tanh(x) / x }
}
/** Effective conductance on both developed faces in W/K. */
export function finUA(u: number, thickness: number, height: number, k: number, length: number): number {
  return u * (2 * height * scalar(length, "length", 0)) * finEfficiency(u, thickness, height, k).efficiency
}
/** Subtract projected roots after crossing overlaps have been removed. */
export function closeArea(opaque: number, roots: number[]): { area_net_m2: number; area_root_m2: number } {
  const area_root_m2 = sum(roots.map((v) => scalar(v, "root area", 0)))
  return { area_root_m2, area_net_m2: scalar(opaque - area_root_m2, "net skin area", 0) }
}
