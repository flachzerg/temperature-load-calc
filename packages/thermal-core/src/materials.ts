import type { Material, Solid } from "./types.ts"
import { positive, scalar } from "./constants.ts"

/** Return independent copies of the seven standard aircraft materials. */
export function standardMaterials(): Material[] {
  const rows: [string, string, number, number, number, number, number][] = [
    ["aluminium", "metal", 120.8, 2700, 900, 0.84, 0.2],
    ["al7075", "metal", 130, 2810, 960, 0.84, 0.2],
    ["insulation", "insulation", 0.038, 30, 840, 0.9, 0.5],
    ["polyimide_foam", "insulation", 0.035, 50, 1100, 0.9, 0.5],
    ["liner", "liner", 0.24, 1200, 1300, 0.9, 0.4],
    ["carpet", "felt", 0.043, 180, 1400, 0.9, 0.6],
    ["pmma", "glass", 1.15, 1190, 1470, 0.9, 0.1],
  ]
  return rows.map(([id, kind, k, rho, cp, eps, alpha]) => ({
    id,
    name: id,
    kind,
    conductivity_w_m_k: k,
    density_kg_m3: rho,
    specific_heat_j_kg_k: cp,
    thermal_diffusivity_m2_s: k / (rho * cp),
    emissivity_ir: eps,
    solar_absorptivity: alpha,
  }))
}
/** Resolve an explicit or library-backed conductivity to area resistance. */
export function resistance(
  layer: Partial<Solid> & { material_id?: string },
  materials: Material[] = [],
): number {
  if (layer.enabled === false) return 0
  const k = layer.conductivity_w_m_k ?? materials.find((m) => m.id === layer.material_id)?.conductivity_w_m_k
  return (
    scalar(layer.thickness_m, "thickness_m", 0) /
    positive(k, (layer.material_id ?? "layer") + ".conductivity_w_m_k")
  )
}
