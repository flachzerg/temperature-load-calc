import type { Methods, PhysicsOptions, Switches, TimeConfig } from "./types.ts"
import { positive } from "./constants.ts"

const choices: { [P in keyof Methods]: Methods[P][] } = {
  skin_boundary: ["handoff_table", "adiabatic_recovery", "adiabatic_radiation_3_68", "coupled_balance_3_67"],
  exterior_h: ["none", "laminar_plate_3_76", "turbulent_plate_3_76p"],
  interior_h: [
    "direct",
    "velocity_linear_3_75",
    "density_corrected_3_71",
    "cabin_flow_3_73",
    "passenger_plate_3_72",
  ],
  air_gap: ["handoff_legacy", "textbook_cavity_3_15_20", "ventilated_gap_3_36_39"],
  partition: ["simple_1d", "textbook_edge_fin_3_43"],
  glazing_optics: ["single_transmittance", "multilayer_reflection_3_41"],
  transient_solver: ["lumped_bi_lt_01", "insulated_series_bi_gt_01", "implicit_fdm_profile"],
}
/** Expand the selected preset, validate overrides and detect custom combinations. */
export function normalizePhysicsOptions(o: PhysicsOptions = {}): {
  profile: string
  switches: Switches
  methods: Methods
  transient_config: TimeConfig
} {
  for (const [key, value] of Object.entries(o)) {
    if (
      ![
        "profile",
        "switches",
        "methods",
        "transient_config",
        "radiation_model",
        "h_interior_mode",
        "transient_enabled",
      ].includes(key)
    )
      throw new Error("Unknown option " + key)
    if (
      ["switches", "methods", "transient_config"].includes(key) &&
      (!value || Array.isArray(value) || typeof value !== "object")
    )
      throw new TypeError(key + " must be an object")
  }
  if (o.radiation_model != null && o.radiation_model !== "nonlinear")
    throw new RangeError("Invalid radiation_model")
  if (o.h_interior_mode != null && o.h_interior_mode !== "auto")
    throw new RangeError("Invalid h_interior_mode")
  if (o.transient_enabled != null && typeof o.transient_enabled !== "boolean")
    throw new TypeError("transient_enabled must be boolean")
  const profile = o.profile ?? "handoff_compat",
    ch = profile.startsWith("ch3_"),
    transient = profile === "ch3_transient"
  if (!["handoff_compat", "ch3_steady_full", "ch3_transient", "custom"].includes(profile))
    throw new Error("Unknown profile " + profile)
  const switches: Switches = {
    wall: true,
    floor: true,
    partitions: true,
    glazing_conduction: true,
    solar_radiation: true,
    personnel: true,
    equipment: true,
    internal_radiation: ch,
    anti_icing: ch,
    leakage: ch,
    ventilated_gap: ch,
    transient,
  }
  const methods: Methods = {
    skin_boundary: ch ? "coupled_balance_3_67" : "handoff_table",
    exterior_h: ch ? "turbulent_plate_3_76p" : "none",
    interior_h: ch ? "density_corrected_3_71" : "direct",
    air_gap: transient ? "ventilated_gap_3_36_39" : ch ? "textbook_cavity_3_15_20" : "handoff_legacy",
    partition: ch ? "textbook_edge_fin_3_43" : "simple_1d",
    glazing_optics: ch ? "multilayer_reflection_3_41" : "single_transmittance",
    transient_solver: transient ? "implicit_fdm_profile" : "lumped_bi_lt_01",
  }
  const config: TimeConfig = {
    duration_s: 3600,
    dt_s: 60,
    spatial_nodes: 12,
    initial_temp_mode: "steady_start",
  }
  const base = JSON.stringify([switches, methods])
  if (o.radiation_model === "nonlinear") switches.internal_radiation = true
  if (o.h_interior_mode === "auto") methods.interior_h = "density_corrected_3_71"
  if (o.transient_enabled != null) switches.transient = o.transient_enabled
  for (const [k, v] of Object.entries(o.switches ?? {}))
    if (!Object.hasOwn(switches, k) || typeof v !== "boolean")
      throw new Error("Invalid switches." + k + " = " + v)
  for (const [k, v] of Object.entries(o.methods ?? {}))
    if (!Object.hasOwn(choices, k) || !(choices[k as keyof Methods] as string[]).includes(v))
      throw new Error("Invalid methods." + k + " = " + v)
  for (const key of Object.keys(o.transient_config ?? {}))
    if (!Object.hasOwn(config, key)) throw new Error("Invalid transient_config." + key)
  Object.assign(switches, o.switches)
  Object.assign(methods, o.methods)
  Object.assign(config, o.transient_config)
  positive(config.duration_s, "duration_s")
  positive(config.dt_s, "dt_s")
  if (
    !Number.isInteger(config.spatial_nodes) ||
    config.spatial_nodes < 2 ||
    !["steady_start", "ambient", "cabin"].includes(config.initial_temp_mode)
  )
    throw new Error("Invalid transient_config " + JSON.stringify(config))
  if (methods.air_gap === "ventilated_gap_3_36_39" && !switches.ventilated_gap)
    throw new Error("ventilated_gap switch required")
  if (!switches.transient && methods.transient_solver !== "lumped_bi_lt_01" && profile !== "custom")
    throw new Error("transient switch required")
  return {
    profile: base === JSON.stringify([switches, methods]) ? profile : "custom",
    switches,
    methods,
    transient_config: config,
  }
}

/** Return detached defaults and enumerations for a caller-owned editor. */
export function physicsOptionsSchema(): {
  profiles: string[]
  methods: typeof choices
  defaults: ReturnType<typeof normalizePhysicsOptions>
} {
  return {
    profiles: ["handoff_compat", "ch3_steady_full", "ch3_transient", "custom"],
    methods: structuredClone(choices),
    defaults: normalizePhysicsOptions(),
  }
}
