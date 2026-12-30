/**
 * Deterministic offline planner for the placeholder Agent dock.
 * Maps the 5 built-in demo presets and simple Chinese/English engineering prompts
 * into atomic Workbench Tool Bus calls without requiring any network or API key.
 */

/** 5 built-in offline demo commands covering pass, soft_warn, scenario-only, hard_fail, and save+calc. */
export const OFFLINE_PRESETS = Object.freeze([
  Object.freeze({
    id: "insert_frames_15",
    label: "在 15 框后顺延插入 2 框并等分间距",
    prompt: "在 15 框后顺延插入 2 框并等分间距",
    expectedGate: "pass",
    hint: "顺延纯数字框号",
    requiresVNext: true,
  }),
  Object.freeze({
    id: "thicken_insulation_65",
    label: "将全机默认隔热层加厚至 65 mm",
    prompt: "将全机默认隔热层加厚至 65 mm",
    expectedGate: "soft_warn",
    hint: "壁面压缩软告警",
    requiresVNext: true,
  }),
  Object.freeze({
    id: "add_cruise_11000",
    label: "新增 11000 m / Ma 0.82 / f=0.18 高空巡航工况",
    prompt: "新增 11000 m / Ma 0.82 / f=0.18 高空巡航工况",
    expectedGate: "pass",
    hint: "仅改工况不改机型",
    requiresVNext: false,
  }),
  Object.freeze({
    id: "hard_fail_gross_area",
    label: "将首舱段毛面积设为 0.5 m²（测试校验）",
    prompt: "将首舱段毛蒙皮面积设为 0.5 m²（测试校验）",
    expectedGate: "hard_fail",
    hint: "负净面积校验",
    requiresVNext: true,
  }),
  Object.freeze({
    id: "save_and_calculate",
    label: "保存当前机体修改并立即重算全包线",
    prompt: "保存当前机体修改并立即重算全包线",
    expectedGate: "pass",
    hint: "保存修订并计算",
    requiresVNext: false,
  }),
]);

/** Pick target frame index matching a requested label, falling back to the middle frame. */
function resolveTargetFrame(model, requestedLabel) {
  const frames = [...(model?.frame_stations ?? [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (frames.length === 0) return {frame: null, index: -1, usedFallback: false};
  if (requestedLabel != null) {
    const foundIdx = frames.findIndex((f) => String(f.label).trim() === String(requestedLabel).trim());
    if (foundIdx >= 0 && foundIdx < frames.length - 1) {
      return {frame: frames[foundIdx], index: foundIdx, usedFallback: false};
    }
    if (foundIdx === frames.length - 1 && frames.length >= 2) {
      return {frame: frames[foundIdx - 1], index: foundIdx - 1, usedFallback: true};
    }
  }
  const midIdx = Math.max(0, Math.min(frames.length - 2, Math.floor((frames.length - 1) / 2)));
  return {frame: frames[midIdx] ?? frames[0], index: midIdx, usedFallback: requestedLabel != null};
}

const DOMAIN_UNSUPPORTED_MESSAGE = "当前领域暂无专用 AI 变更工具";
const VNEXT_DERIVE_REQUIRED_MESSAGE = "当前机型为内置模板，暂不支持直接修改结构；请先点击「解锁分舱自由编辑」另存为可编辑机型，或直接调整工况与计算。";

/** Return true when `project` is editable by vNext aircraft modeling tools (or no project context was supplied). */
function canEditVNextModel(project) {
  if (!project || typeof project !== "object") return true;
  return project.model?.model_version === "vnext-1";
}

/** Return a uniform refusal when a vNext aircraft edit prompt targets a non-vnext baseline. */
function buildDeriveRequiredResult() {
  return {
    ok: false,
    requiresDerive: true,
    source: "offline_planner",
    message: VNEXT_DERIVE_REQUIRED_MESSAGE,
    toolCalls: [],
    suggestions: OFFLINE_PRESETS.filter((p) => !p.requiresVNext),
  };
}

/**
 * Plan a natural-language prompt into deterministic Workbench Tool Bus calls.
 * @param {string} prompt User prompt text.
 * @param {object} [context] Workbench snapshot ({project, resolved, activeCaseId, activeScenarioSetId, domainId, designDirty}).
 * @returns {{
 *   ok: boolean,
 *   presetId?: string,
 *   intentLabel?: string,
 *   message: string,
 *   source: string,
 *   toolCalls: Array<{name: string, args: object}>,
 *   suggestions?: readonly object[],
 * }}
 */
export function planOfflinePrompt(prompt, context = {}) {
  const domainId = context?.domainId ?? null;
  if (domainId && domainId !== "thermal_cabin") {
    return {
      ok: false,
      source: "offline_planner",
      message: DOMAIN_UNSUPPORTED_MESSAGE,
      toolCalls: [],
      suggestions: [],
    };
  }

  const isVNextEditable = canEditVNextModel(context.project);
  const availablePresets = isVNextEditable ? OFFLINE_PRESETS : OFFLINE_PRESETS.filter((p) => !p.requiresVNext);

  const text = String(prompt ?? "").trim();
  if (!text) {
    return {
      ok: false,
      source: "offline_planner",
      message: "请输入指令，或直接点击下方快捷指令。",
      toolCalls: [],
      suggestions: availablePresets,
    };
  }

  const model = context.project?.model ?? {};
  const frames = model.frame_stations ?? [];
  const segments = model.segments ?? [];

  // Preset 5 / Save & calculate
  if (/保存.*(重算|计算)|立即重算|全包线/.test(text)) {
    return {
      ok: true,
      presetId: "save_and_calculate",
      source: "offline_planner",
      intentLabel: "保存当前机体修改并重算全包线",
      message: "已生成「保存并重算全包线」预览，确认后将保存修改并立即重新计算。",
      toolCalls: [
        {
          name: "workbench.save_and_calculate",
          args: {reason: "保存当前机体修改并立即重算全包线"},
        },
      ],
    };
  }

  // Recompute stringers
  if (/重算.*长桁|刷新.*长桁|长桁.*交叉/.test(text)) {
    if (!isVNextEditable) return buildDeriveRequiredResult();
    return {
      ok: true,
      source: "offline_planner",
      intentLabel: "重算典型长桁有效总长与交叉数",
      message: "已生成长桁几何重算预览，将按起止框舱段长度与归属框数同步更新。",
      toolCalls: [
        {
          name: "aircraft.recompute_stringers",
          args: {},
        },
      ],
    };
  }

  // Preset 1 / Insert frames (natural language: "在 15 框后顺延插入 2 框并等分间距", "插入 3 框")
  const insertMatch = /(?:在\s*(\d+[A-Za-z]?)\s*框后)?.*?(?:插[入框]\s*(\d+)\s*框|顺延.*?(\d+)\s*框)/.exec(text);
  if (insertMatch) {
    if (!isVNextEditable) return buildDeriveRequiredResult();
    const requestedLabel = insertMatch[1] ?? null;
    const count = Math.max(1, Number.parseInt(insertMatch[2] ?? insertMatch[3] ?? "2", 10));
    const isSplit = !/顺延间距|指定间距/.test(text) || /等分|细分/.test(text);
    const spacingMatch = /(\d+(?:\.\d+)?)\s*(?:m|米)(?!m)/i.exec(text);
    const {frame, usedFallback} = resolveTargetFrame(model, requestedLabel);
    const fallbackNote = usedFallback && frame
      ? `（当前机型无 ${requestedLabel} 框，已自动选取中间框 ${frame.label}）`
      : "";
    const args = {
      ...(frame ? {after_frame_id: frame.id} : {after_frame_label: requestedLabel ?? "1"}),
      count,
      mode: frames.length >= 2 && isSplit ? "split_interval" : "insert_spacing",
      renumber_policy: "shift_following_numeric",
      section_mode: "interpolate",
      ...(spacingMatch ? {spacing_m: Number(spacingMatch[1])} : {}),
    };
    return {
      ok: true,
      presetId: requestedLabel === "15" && count === 2 ? "insert_frames_15" : undefined,
      source: "offline_planner",
      intentLabel: `在 ${frame?.label ?? requestedLabel ?? "目标"} 框后插入 ${count} 框（${isSplit ? "等分间距" : "机身加长"}）`,
      message: `已生成插入隔框预览${fallbackNote}：后续框号自动顺延 +${count}。`,
      toolCalls: [{name: "aircraft.insert_frames", args}],
    };
  }

  // Preset 2 / Insulation thickness (mm or m)
  const insulationMatch = /隔热层.*?(\d+(?:\.\d+)?)\s*(mm|毫米|m|米)?/i.exec(text);
  if (insulationMatch) {
    if (!isVNextEditable) return buildDeriveRequiredResult();
    const rawNum = Number(insulationMatch[1]);
    const unit = (insulationMatch[2] ?? "").toLowerCase();
    const thicknessM = unit === "mm" || unit === "毫米" || (!unit && rawNum > 1) ? rawNum / 1000 : rawNum;
    const displayMm = Math.round(thicknessM * 10000) / 10;
    return {
      ok: true,
      presetId: Math.abs(thicknessM - 0.065) < 1e-9 ? "thicken_insulation_65" : undefined,
      source: "offline_planner",
      intentLabel: `将全机默认隔热层调整为 ${displayMm} mm`,
      message: `已生成默认隔热层厚度修改预览（${displayMm} mm），将自动检测各舱段壁板腔深压缩情况。`,
      toolCalls: [
        {
          name: "aircraft.patch_fields",
          args: {
            patches: [
              {
                path: "model.thermal_defaults.insulation_thickness_m",
                value: thicknessM,
                label: "全机默认隔热层厚度",
                unit: "m",
                reason: `由指令调整至 ${displayMm} mm`,
              },
            ],
          },
        },
      ],
    };
  }

  // Preset 3 / Add cruise scenario (H / Ma / optional f)
  const altMatch = /(\d{3,5})\s*(?:m|米)(?!m)/i.exec(text);
  const machMatch = /(?:ma|mach|马赫)\s*[:=]?\s*(\d+(?:\.\d+)?)/i.exec(text);
  const factorMatch = /(?:f\s*=\s*|恢复因子\s*[:=]?\s*)(\d+(?:\.\d+)?)/i.exec(text);
  if ((altMatch && machMatch) || /巡航工况|新增.*工况/.test(text)) {
    const altitudeM = altMatch ? Number(altMatch[1]) : 11000;
    const mach = machMatch ? Number(machMatch[1]) : 0.82;
    const factor = factorMatch ? Number(factorMatch[1]) : 0.18;
    const label = `巡航 ${altitudeM} m Ma ${mach}`;
    return {
      ok: true,
      presetId: altitudeM === 11000 && Math.abs(mach - 0.82) < 1e-9 ? "add_cruise_11000" : undefined,
      source: "offline_planner",
      intentLabel: `新增 ${altitudeM} m / Ma ${mach} / f=${factor} 高空巡航工况`,
      message: "已生成工况新增预览：按恢复因子 f 自动计算蒙皮温度，且不修改机体模型。",
      toolCalls: [
        {
          name: "scenarios.upsert_or_generate",
          args: {
            ...(context.activeScenarioSetId ? {scenario_set_id: context.activeScenarioSetId} : {}),
            scenario: {
              label,
              mode: "flight",
              altitude_m: altitudeM,
              ambient_mode: "isa_offset",
              isa_delta_c: 0,
              speed_mode: "mach",
              speed_value: mach,
              mach,
              recovery_factor_mode: "fixed",
              recovery_factor: factor,
              cabin_c: 24,
              cold: false,
            },
          },
        },
      ],
    };
  }

  // Preset 4 / Gross skin area patch (triggers hard_fail on 0.5 m²)
  const areaMatch = /(?:首舱段|毛蒙皮|蒙皮面积).*?(\d+(?:\.\d+)?)\s*(?:m²|m2|平方米)?/i.exec(text);
  if (areaMatch) {
    if (!isVNextEditable) return buildDeriveRequiredResult();
    const areaVal = Number(areaMatch[1]);
    const targetSeg = segments[0];
    const patches = [
      ...(targetSeg?.skin_area?.basis !== "gross_given"
        ? [
          {
            path: "model.segments.0.skin_area.basis",
            value: "gross_given",
            label: "首舱段蒙皮面积口径",
            unit: "",
            reason: "切换为给定毛面积",
          },
        ]
        : []),
      {
        path: "model.segments.0.skin_area.value_m2",
        value: areaVal,
        label: "首舱段毛面积",
        unit: "m²",
        reason: areaVal < 1 ? "面积过小，触发负净面积校验" : "更新首舱段毛面积",
      },
    ];
    return {
      ok: true,
      presetId: Math.abs(areaVal - 0.5) < 1e-9 ? "hard_fail_gross_area" : undefined,
      source: "offline_planner",
      intentLabel: `将首舱段毛面积设为 ${areaVal} m²`,
      message: "已生成首舱段毛面积修改预览，请查看面积校验结果。",
      toolCalls: [{name: "aircraft.patch_fields", args: {patches}}],
    };
  }

  // Focus entity
  const focusFrame = /(?:定位|高亮|查看)\s*(\d+[A-Za-z]?)\s*框/.exec(text);
  if (focusFrame) {
    const label = focusFrame[1];
    const frame = frames.find((f) => String(f.label).trim() === label);
    return {
      ok: true,
      source: "offline_planner",
      intentLabel: `定位隔框 ${label}`,
      message: frame ? `已定位隔框 ${label}（不修改模型）。` : `未在当前模型中找到框号 ${label}。`,
      toolCalls: [
        {
          name: "workbench.focus_entity",
          args: {
            entity_type: "frame",
            entity_id: frame?.id ?? label,
            label: `框 ${label}`,
            step: 1,
          },
        },
      ],
    };
  }

  return {
    ok: false,
    source: "offline_planner",
    message: isVNextEditable
      ? "离线模式暂未匹配该指令。可尝试输入「插入 3 框」「隔热层 40mm」「10000m 马赫 0.78」「重算长桁」，或直接点击下方快捷指令。"
      : "当前机型为内置模板，可尝试「10000m 马赫 0.78」「保存并重算全包线」，或先点击「解锁分舱自由编辑」后再修改结构。",
    toolCalls: [],
    suggestions: availablePresets,
  };
}
