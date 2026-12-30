/** Signed SI quantities indexed by stable entity id. */
export type Values = Record<string, number>
/** A homogeneous solid layer. */
export interface Solid {
  thickness_m: number
  conductivity_w_m_k: number
  enabled?: boolean
}
/** Thermal storage data for a wall node. */
export interface StorageLayer extends Solid {
  density_kg_m3: number
  specific_heat_j_kg_k: number
}
/** A material in the project library. */
export interface Material extends Partial<Omit<StorageLayer, "thickness_m">> {
  id: string
  conductivity_w_m_k: number
  name?: string
  kind?: string
  thermal_diffusivity_m2_s?: number
  emissivity_ir?: number
  solar_absorptivity?: number
}
/** Cavity geometry and surface data. */
export interface Gap {
  enabled: boolean
  thickness_mode: "fixed" | "equivalent_r" | "residual"
  thickness_m?: number
  equivalent_r_m2_k_w?: number
  emissivity_hot: number
  emissivity_cold: number
  orientation?: "vertical" | "horizontal_hot_below" | "horizontal_hot_above" | "inclined"
  cavity_height_m?: number
  tilt_deg?: number
}
/** Clearance excludes skin and liner in vnext-1. */
export interface Section {
  clearance_m: number
  skin: Solid
  liner: Solid
  insulation: Solid
  outer_gap?: Gap
  inner_gap: Gap
  fin_height_source?: "geometry"
}
/** Axial station with stable identity independent of its display label. */
export interface Frame {
  id: string
  label: string
  order: number
  spacing_to_next_m: number | null
  interpolated_spacing_m?: number
  spacing_source?: string
  perimeter_mode?: string
  perimeter_m: number | null
  perimeter_factor: number
  root_width_m: number
  height_m: number
  thickness_m: number
  material_id: string
  section_width_m?: number
  section_height_m?: number
  station_role?: string
  z_center_m?: number
}
/** A longitudinal group of identical fins. */
export interface Stringer extends Solid {
  id: string
  count: number
  height_m: number
  root_width_m: number
  crossings?: number | null
  total_length_m?: number | null
}
/** Optical properties of one pane. */
export interface Pane {
  tau?: number
  rho?: number
  transmittance_tau?: number
  reflectance_rho?: number
  transmittance?: number
  reflectance?: number
}
/** A group with separate optical and conductive areas. */
export interface Glazing {
  id: string
  count: number
  area_m2: number
  u_w_m2_k: number
  normal: [number, number, number]
  symmetric: boolean
  optical_override: boolean
  optical_count?: number
  optical_area_m2?: number
  transmittance: number
  layers?: Pane[]
  optical_layers?: Pane[]
  secondary_inward_fraction?: number
  inner_secondary_heat_fraction?: number
}
/** Floor boundary and optional beam geometry. */
export interface Floor {
  enabled: boolean
  id?: string
  area_m2?: number
  method?: "specified_u" | "layered_beam" | "handoff_wingbox"
  adjacent?: {
    kind: "zone" | "external"
    zone_id?: string
    temp_mode: "fixed" | "wingbox" | "ambient" | "adjacent"
    fixed_temp_c?: number
  }
  position?: { mode: "height" | "stringer"; stringer_id?: string; height_m?: number }
  specified_u_w_m2_k?: number
  beam?: Values
  wingbox?: Values
  deck?: Solid
  ceiling?: Solid
  insulation?: Solid
  felt?: Solid
}
/** Symbolic and named beam parameters for the historical dynamic floor. */
export interface DynamicFloorInput {
  model: "specified_u_v1" | "double_cavity_fin_v1" | "layered_floor_v1"
  beam_u?: number
  beam_length_m?: number
  beam_conductivity_w_m_k?: number
  u?: number
  L?: number
  lambda_?: number
  a1_m2?: number
  a2_m2?: number
  a3_m2?: number
  a4_m2?: number
  A1?: number
  A2?: number
  A3?: number
  A4?: number
}
/** Signed direct exchange with an optional edge fin. */
export interface Partition {
  id: string
  side?: string
  edge_fin_geometry?: string
  frame_id?: string
  left_zone_id?: string
  right_zone_id?: string
  specified_ambient_c?: number
  area_m2: number
  thickness_m?: number
  conductivity_w_m_k?: number
  insulation_m?: number
  insulation_k?: number
  metal_thickness_m?: number
  metal_conductivity_w_m_k?: number
  insulation_thickness_m?: number
  insulation_conductivity_w_m_k?: number
  perimeter_m?: number
  fin_length_m?: number
  adjacent_h_w_m2_k?: number
}
/** Cabin thermal sources. */
export interface Load {
  zone_id: string
  people_count: number
  per_person_w: number
  equipment_w: number
  temperature_slope_w_k?: number
  cold_factor?: number
  sensible_w_per_person?: number
  activity_level?: string
  rated_power_w?: number
  efficiency?: number
  duty_cycle?: number
  cooling_routing?: string
}
/** Optional equipment, ventilation or radiation properties from the extensible project schema. */
export type Device = Record<string, string | number | boolean> & { id?: string; zone_id?: string }
/** Opaque shell and adjacent surfaces in a single zone. */
export interface Segment {
  id: string
  name?: string
  zone_id: string
  glass_span_reduction?: boolean
  bounds: {
    start_frame_id: string
    end_frame_id: string
    coverage: "full" | "left" | "right" | "sector"
    sector_fraction?: number
  }
  skin_area: { basis: "geometry" | "gross_given" | "opaque_given"; value_m2?: number }
  wall: {
    net_skin: Section
    rib: Section
    bands: { id?: string; fraction: number; clearance_m?: number; clearance_offset_m?: number }[]
    outer_surface?: Values
    ventilation?: Device
  }
  floor: Floor
  windows: Glazing[]
  stringers: Stringer[]
  internal_radiations?: Device[]
  role?: string
  underfloor_feature?: string
  cross_section_override?: CrossSection
}
/** Optional loft geometry at a station. */
export interface CrossSection {
  shape?: string
  width_m?: number
  height_m?: number
  z_center_m?: number
  crease_z_m?: number
  lower_radius_ratio?: number
}
/** Film and layer defaults used when an aircraft omits local overrides. */
export interface Defaults {
  cabin_convection_mode: "velocity" | "direct"
  cabin_h_w_m2_k: number
  cabin_velocity_m_s: number
  skin_thickness_m: number
  skin_conductivity_w_m_k: number
  liner_thickness_m: number
  liner_conductivity_w_m_k: number
  insulation_thickness_m: number
  insulation_conductivity_w_m_k: number
  emissivity_hot: number
  emissivity_cold: number
  reference_density_kg_m3?: number
  flow_area_m2?: number
  cabin_heat_capacity_j_k?: number
}
/** Editable aircraft, independent of workflow graphs. */
export interface Aircraft {
  model_version: "vnext-1"
  revision?: number
  id: string
  name: string
  reference_datum_m: number
  floor_enabled: boolean
  zones: {
    id: string
    group?: string
    name?: string
    default_temp_c?: number
    volume_m3?: number
    thermal_mass_j_k?: number
    pressure_pa?: number
    nominal_delta_p_pa?: number
    air_exchange_mode?: string
    target_rh?: number
  }[]
  thermal_defaults: Defaults
  materials: Material[]
  frame_stations: Frame[]
  stringer_stations?: {
    id: string
    start_frame_id: string
    end_frame_id: string
    side: string
    order: number
    spacing_to_next_m?: number
  }[]
  segments: Segment[]
  partitions: Partition[]
  internal_loads: Load[]
  solar_policy: {
    mode: "direct" | "max_projection" | "side_independent"
    azimuth_deg?: number
    elevation_deg?: number
  }
  internal_radiations?: Device[]
  deicing_systems?: Device[]
  leakage_paths?: Device[]
  airframe_envelope?: {
    layout_class?: string
    tail_config?: string
    engine_mount?: string
    cross_section_default?: string
    nose_section?: Device
    tail_section?: Device
    wing_box_ref?: Device
    vertical_tail_ref?: Device
    pressurized_span?: Device
  }
}
/** Boundary profile sample, linearly interpolated in seconds. */
export interface ProfilePoint {
  time_s: number
  ambient_c?: number
  outer_temp_c?: number
  skin_c?: number
  ambient_temp_c?: number
  internal_heat_w?: number
  cooling_capacity_w?: number
}
/** Operating point with optional legacy fields and Chapter 3 excitations. */
export interface Scenario {
  id: string
  mode?: "ground" | "flight"
  cold?: boolean
  altitude_m?: number
  ambient_mode?: "specified" | "isa_offset"
  ambient_c?: number
  ambient_temperature_c?: number
  isa_delta_c?: number
  speed_mode?: "mach" | "tas_ms" | "tas_kmh" | "tas_kt"
  speed_value?: number
  mach?: number
  recovery_factor_mode?: "fixed" | "handoff_table" | "handoff_poly" | "cold"
  recovery_factor?: number
  skin_mode?: "specified" | "ambient" | "recovery"
  skin_c?: number
  skin_temperature_c?: number
  ambient_is_skin?: boolean
  solar_mode?: string
  solar_irradiance_w_m2?: number
  cabin_c?: number
  cabin_temperature_c?: number
  wingbox_c?: number
  zone_temperatures?: Values
  cabin_temp_overrides_c?: Values
  cabin_pressure_pa?: number
  supply_flow_kg_h?: number
  sky_effective_temp_k?: number
  ground_temp_k?: number
  ground_wind_speed_m_s?: number
  occupancy_fraction?: number
  avionics_load_fraction?: number
  vent_gap_flow_kg_s?: number
  vent_gap_inlet_temp_c?: number
  cooling_capacity_w?: number
  profile_points?: ProfilePoint[]
  transient_excitation?: {
    layers?: StorageLayer[]
    profile_points?: ProfilePoint[]
    initial_cabin_temperature_c?: number
    cabin_heat_capacity_j_k?: number
    time_constant_s?: number
    delta_temperature_k?: number
  }
  [field: string]: unknown
}
/** Physical channels that may be switched independently. */
export type Switches = Record<
  | "wall"
  | "floor"
  | "partitions"
  | "glazing_conduction"
  | "solar_radiation"
  | "internal_radiation"
  | "personnel"
  | "equipment"
  | "anti_icing"
  | "leakage"
  | "ventilated_gap"
  | "transient",
  boolean
>
/** Reference method identifiers. */
export interface Methods {
  skin_boundary: "handoff_table" | "adiabatic_recovery" | "adiabatic_radiation_3_68" | "coupled_balance_3_67"
  exterior_h: "none" | "laminar_plate_3_76" | "turbulent_plate_3_76p"
  interior_h:
    | "direct"
    | "velocity_linear_3_75"
    | "density_corrected_3_71"
    | "cabin_flow_3_73"
    | "passenger_plate_3_72"
  air_gap: "handoff_legacy" | "textbook_cavity_3_15_20" | "ventilated_gap_3_36_39"
  partition: "simple_1d" | "textbook_edge_fin_3_43"
  glazing_optics: "single_transmittance" | "multilayer_reflection_3_41"
  transient_solver: "lumped_bi_lt_01" | "insulated_series_bi_gt_01" | "implicit_fdm_profile"
}
/** Time grid and initialization for the representative wall. */
export interface TimeConfig {
  duration_s: number
  dt_s: number
  spatial_nodes: number
  initial_temp_mode: "steady_start" | "ambient" | "cabin"
}
/** Optional overrides on the selected reference preset. */
export interface PhysicsOptions {
  profile?: "handoff_compat" | "custom" | "ch3_steady_full" | "ch3_transient"
  switches?: Partial<Switches>
  methods?: Partial<Methods>
  transient_config?: Partial<TimeConfig>
  radiation_model?: "nonlinear"
  h_interior_mode?: "auto"
  transient_enabled?: boolean
}
/** Native project and its ordered scenario sets. */
export interface Project {
  schema_version: 3
  model: Aircraft
  scenario_sets: { id: string; scenarios: Scenario[] }[]
  workflow?: { options?: PhysicsOptions }
}
/** Historical documents are decoded only by the migration boundary. */
export interface LegacyProject {
  schema_version: 2 | 3
  aircraft?: Record<string, unknown>
  model?: Record<string, unknown>
  scenario_sets?: Project["scenario_sets"]
  workflow?: Record<string, unknown>
  physics_profile?: string
}
/** Accepted public entry points. */
export type Input = Project | LegacyProject | Aircraft
/** Field-specific geometry diagnostics. */
export interface Diagnostic {
  path: string
  step: number
  severity: "error" | "warning"
  message: string
}
/** One signed path in the heat ledger. */
export interface Contribution {
  id: string
  kind: string
  zone_id: string
  heat_w: number
}
/** Inspectable formula with the numerical operands used by this run. */
export interface TraceStep extends Contribution {
  formula: string
  inputs: Values
}
/** Per-segment signed allocation and effective conductance. */
export interface SegmentBreakdown {
  wall_w: number
  floor_w: number
  glazing_w: number
  partition_w: number
  solar_w: number
  internal_w: number
  structural_w: number
  total_w: number
  ua_w_k: number | null
  [key: string]: number | null
}
/** One sample of the integrated cabin network. */
export interface Sample {
  time_s: number
  outer_temp_c: number
  inner_wall_temp_c: number
  cabin_temp_c: number
  total_heat_w: number
}
/** Aircraft ledger with separate net and developed fin heat in each walls tuple. */
export interface SolvedCase {
  id: string
  total_w: number
  outer_temp_c: number
  by_zone: Values
  by_segment: Values
  segment_breakdown: Record<string, SegmentBreakdown>
  partition_conservation_w: number
  paths: Contribution[]
  walls: Record<string, [number, number]>
  trace: TraceStep[]
  transient: Sample[]
}
/** Governing cases, absent if that portion of the envelope was not supplied. */
export type Extremes = Partial<Record<"ground_hot" | "air_hot" | "cold_extreme", SolvedCase>>
/** Batch result preserving input order. */
export interface Batch {
  cases: SolvedCase[]
  extremes: Extremes
}
/** Worker messages use data only. */
export type WorkerRequest = { id: string; project: Input; options?: PhysicsOptions } & (
  | { type: "case"; scenario: Scenario }
  | { type: "batch"; scenarios?: Scenario[] }
)
/** A correlated result or an error at the worker boundary. */
export type WorkerResponse =
  | { id: string; result: SolvedCase | Batch }
  | { id: string; error: { name: string; message: string; stack?: string } }
