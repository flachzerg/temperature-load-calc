export const K = 273.15
export const SIGMA = 5.670374419e-8
export const LEGACY_SIGMA = 5.67e-8
export const R_AIR = 287.05287
export const G = 9.80665
export const KNOT = 1852 / 3600
export const SOLAR = [-19 / 7569000, 0.05, 1130] as const
export const PRESSURE = [
  [-115, 102710],
  [0, 101325],
  [1000, 89870],
  [2000, 79490],
  [3000, 70110],
  [4000, 61640],
  [5000, 54020],
  [6000, 47180],
  [7000, 41060],
  [8000, 35600],
  [9000, 30740],
  [10000, 26440],
  [11000, 22630],
  [12000, 19330],
] as const
export const RECOVERY = [
  [-0.305, 0.384905],
  [0, 0.378172],
  [1000, 0.380903],
  [2000, 0.324639],
  [3000, 0.295183],
  [4000, 0.257798],
  [5000, 0.225643],
  [6000, 0.200409],
  [7000, 0.199531],
  [7620, 0.19641],
] as const
export const POLY = [-2.87e-7, -1.55e-4, 0.00366, -0.0312, 0.122, -0.254, 0.541] as const

/** Validate a finite scalar at its physical boundary. */
export function scalar(
  value: unknown,
  field: string,
  min: number = -Infinity,
  max: number = Infinity,
): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < min || value > max)
    throw new RangeError(field + " = " + String(value) + " outside [" + min + ", " + max + "]")
  return value
}
/** Reject zero as well as negative or nonfinite physical coefficients. */
export function positive(value: unknown, field: string): number {
  return scalar(value, field, Number.MIN_VALUE)
}
/** Sum floating point expansions with a half-even final correction as in math.fsum. */
export function sum(values: readonly number[]): number {
  const parts: number[] = []
  for (let x of values) {
    let i = 0
    for (let y of parts) {
      if (Math.abs(x) < Math.abs(y)) [x, y] = [y, x]
      const hi = x + y,
        lo = y - (hi - x)
      if (lo) parts[i++] = lo
      x = hi
    }
    parts.length = i
    parts.push(x)
  }
  let x = parts.pop() ?? 0
  while (parts.length) {
    const y = parts.pop()!,
      hi = x + y,
      lo = y - (hi - x)
    x = hi
    if (lo) {
      if (lo * parts[parts.length - 1] > 0 && x + 2 * lo - x === 2 * lo) x += 2 * lo
      break
    }
  }
  return x
}
