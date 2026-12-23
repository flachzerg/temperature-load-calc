import {update} from "../geometry/model.js";

export const beamFields = [
  ["beam_u","u","u"],["beam_length_m","L","L (m)"],["beam_conductivity_w_m_k","lambda_","λ W/(m K)"],
  ...[1,2,3,4].map(i => ["a"+i+"_m2","A"+i,"A"+i+" (m²)"]),
];

/** Resolve alias precedence and drawing-only fields outside the strict FloorEntity record. @param {object} model @param {object} floor */
export function floorDesign(model,floor) {
  const saved = model.metadata?.floor_sections?.[floor.id] ?? {};
  const mode = floor.model ?? "double_cavity_fin_v1";
  const beam = Object.fromEntries(beamFields.map(([key,alias]) => [key,floor[key] ?? floor[alias] ?? saved[key] ?? null]));
  return {...saved,...beam,mode,ceiling:saved.ceiling ?? true,deck:saved.deck ?? true,
    insulation:saved.insulation ?? (floor.insulation_m ?? 0.0508) > 0,
    beam:saved.beam ?? (mode === "double_cavity_fin_v1" || (mode === "layered_floor_v1" && beam.beam_u != null)),
    insulation_m:saved.insulation === false ? saved.insulation_m : floor.insulation_m ?? 0.0508,
    carpet:!!floor.carpet_enabled,carpet_m:floor.carpet_thickness_m ?? 0};
}

/** Store disabled inputs losslessly; never extend the backend floor dataclass. @param {object} model @param {object} floor @param {object} changes @param {object} patch */
export function editFloor(model,floor,changes,patch = {}) {
  const metadata = model.metadata ?? {};
  const sections = metadata.floor_sections ?? {};
  const design = {...floorDesign(model,floor),...changes};
  const next = {...patch};
  if ("mode" in changes) next.model = design.mode;
  if ("insulation" in changes || "insulation_m" in changes) next.insulation_m = design.insulation ? design.insulation_m || 0 : 0;
  if ("carpet" in changes) next.carpet_enabled = design.carpet;
  if ("carpet_m" in changes) next.carpet_thickness_m = design.carpet_m;
  for (const [key,alias] of beamFields) {
    if (!(key in changes || "beam" in changes || "mode" in changes)) continue;
    const bypass = !design.beam && (key === "beam_length_m" || (key === "beam_u" && design.mode === "layered_floor_v1"));
    next[key] = bypass ? null : design[key];
    if (alias in floor) next[alias] = next[key];
  }
  return {...update(model,"floors",floor.id,next),metadata:{...metadata,floor_sections:{...sections,[floor.id]:design}}};
}

/** Report the fields actually selected by solve_floor, respecting all gates. @param {object} design @param {string} key @param {boolean} active */
export function beamUsed(design,key,active) {
  if (!active) return false;
  if (design.mode === "specified_u_v1") return key === "beam_u" && design.beam_u != null;
  if (!design.beam) return false;
  if (design.mode === "layered_floor_v1") return key === "beam_u" && design.beam_u != null;
  const fullTextbook = !!design.beam_u && !!design.beam_length_m && !!design.beam_conductivity_w_m_k &&
    design.a1_m2 != null && design.a2_m2 != null && design.a3_m2 != null && Number(design.a4_m2) > 0;
  if (fullTextbook) return true;
  return key !== "beam_u" && !!design.beam_length_m && !!design.beam_conductivity_w_m_k && design[key] != null;
}
