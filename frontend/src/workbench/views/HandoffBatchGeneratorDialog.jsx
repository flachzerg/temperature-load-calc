import React, {useMemo, useState} from "react";
import {AlertTriangle, Layers, Plus, X} from "lucide-react";
import {
  Badge,
  Button,
  Checkbox,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  FlatNumeric,
  Input,
  Label,
  SegmentedControl,
  WorkflowSelect,
} from "@/design-system/index.js";
import {
  AIR_WEATHER,
  GROUND_WEATHER,
  HANDOFF_PRESETS,
  MACH_PROFILE_LABELS,
  generateHandoffScenarios,
  summarizeGeneratedScenarios,
} from "../state/scenarioGenerator.js";
import {DEFAULT_LUMPED_RECOVERY_F} from "../state/scenarioPhysics.js";

const PRESET_OPTIONS = Object.freeze([
  {value: "handoff_82", label: "标准全包线 (82)"},
  {value: "high_altitude_cruise", label: "高空巡航梯度"},
  {value: "ground_extremes", label: "地面极值"},
  {value: "custom", label: "自定义"},
]);

const MACH_OPTIONS = Object.freeze(
  Object.entries(MACH_PROFILE_LABELS).map(([value, label]) => ({value, label})),
);

const CABIN_OPTIONS = Object.freeze([
  {value: "case1_24", label: "恒定 24°C"},
  {value: "case2_21_27", label: "冷天 21°C / 热天 27°C"},
]);

const RF_MODE_OPTIONS = Object.freeze([
  {value: "handoff_table", label: "按高度查表"},
  {value: "handoff_poly", label: "曲线拟合"},
  {value: "fixed", label: "固定值"},
]);

const MERGE_OPTIONS = Object.freeze([
  {value: "append", label: "追加 (跳过重复)"},
  {value: "replace", label: "替换当前包"},
  {value: "new_pack", label: "新建工况包"},
]);

const GROUND_WEATHER_KEYS = Object.keys(GROUND_WEATHER);
const AIR_WEATHER_KEYS = Object.keys(AIR_WEATHER);

/** Parse a comma/space separated altitude list into finite numbers. */
function parseAltitudeText(text) {
  return String(text || "")
    .split(/[\s,，;；]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map(Number)
    .filter(Number.isFinite);
}

/** Toggle a string entry in an array immutably. */
function toggleItem(list, item) {
  return list.includes(item) ? list.filter((x) => x !== item) : [...list, item];
}

/** Build initial draft state from a preset identifier. */
function buildDraftFromPreset(presetId) {
  const preset = HANDOFF_PRESETS[presetId] ?? HANDOFF_PRESETS.handoff_82;
  return {
    preset: preset.id,
    includeGround: preset.includeGround,
    includeAir: preset.includeAir,
    groundWeathers: [...preset.groundWeathers],
    airWeathers: [...preset.airWeathers],
    groundAltText: preset.groundAltitudes.join(", "),
    airAltText: preset.airAltitudes.join(", "),
    includeAirMinus115: preset.includeAirMinus115,
    machProfile: preset.machProfile,
    cabinPreset: preset.cabinPreset,
    rfStrategy: "unified",
    recoveryFactorMode: preset.recoveryFactorMode,
    recoveryFactor: String(preset.recoveryFactor ?? DEFAULT_LUMPED_RECOVERY_F),
    splitThresholdM: "7620",
    splitBelowMode: "handoff_table",
    splitBelowValue: String(DEFAULT_LUMPED_RECOVERY_F),
    splitAboveMode: "fixed",
    splitAboveValue: String(DEFAULT_LUMPED_RECOVERY_F),
    customOffsets: [],
    offsetDraft: "",
    mergeMode: "append",
    packName: "标准包线工况集",
  };
}

/**
 * Bauhaus flat dialog for generating handoff ground + flight operating envelopes
 * with Cartesian weather × altitude configuration, unified/split `f` modes,
 * live `T_skin` preview, and append/replace/new-pack commit targets.
 *
 * @param {{
 *   open: boolean,
 *   onOpenChange: (open: boolean) => void,
 *   existingScenarios?: Array<Record<string, any>>,
 *   canCreatePack?: boolean,
 *   onApply: (payload: { scenarios: Array<Record<string, any>>, mergeMode: string, packName: string }) => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function HandoffBatchGeneratorDialog({
  open,
  onOpenChange,
  existingScenarios = [],
  canCreatePack = true,
  onApply,
}) {
  const [draft, setDraft] = useState(() => buildDraftFromPreset("handoff_82"));
  const [error, setError] = useState("");

  function selectPreset(presetId) {
    setError("");
    setDraft((prev) => ({
      ...buildDraftFromPreset(presetId),
      mergeMode: prev.mergeMode,
      packName: presetId === "handoff_82"
        ? "标准全包线 82 工况"
        : presetId === "high_altitude_cruise"
          ? "高空巡航梯度"
          : presetId === "ground_extremes"
            ? "地面极值包线"
            : prev.packName,
    }));
  }

  function updateDraft(patch) {
    setError("");
    setDraft((prev) => ({...prev, ...patch}));
  }

  function addCustomOffset() {
    const raw = draft.offsetDraft.trim();
    if (raw === "") return;
    const rawDelta = Number(raw);
    if (!Number.isFinite(rawDelta) || rawDelta < -100 || rawDelta > 100) {
      setError("ISA 温差须为 -100 至 +100 °C 之间的有限数值");
      return;
    }
    const deltaC = Object.is(rawDelta, -0) ? 0 : rawDelta;
    const label = deltaC === 0 ? "ISA" : `ISA${deltaC > 0 ? "+" : ""}${deltaC}`;
    if (draft.customOffsets.some((item) => item.label === label || item.deltaC === deltaC)) {
      updateDraft({offsetDraft: ""});
      return;
    }
    updateDraft({
      customOffsets: [...draft.customOffsets, {label, deltaC, cold: deltaC <= -50}],
      offsetDraft: "",
    });
  }

  const generationResult = useMemo(() => {
    try {
      const groundAltitudes = parseAltitudeText(draft.groundAltText);
      const airAltitudes = parseAltitudeText(draft.airAltText);
      const splitEnabled = draft.rfStrategy === "split";
      const customLabels = draft.customOffsets.map((item) => item.label);
      const mergedGroundWeathers = [...new Set([...draft.groundWeathers, ...customLabels])];
      const mergedAirWeathers = [...new Set([...draft.airWeathers, ...customLabels])];
      const generatedOnly = generateHandoffScenarios({
        preset: draft.preset,
        includeGround: draft.includeGround,
        includeAir: draft.includeAir,
        groundWeathers: mergedGroundWeathers,
        airWeathers: mergedAirWeathers,
        groundAltitudes,
        airAltitudes,
        includeAirMinus115: draft.includeAirMinus115,
        customIsaOffsets: draft.customOffsets,
        allowInterpolatedMach: draft.preset === "custom",
        machProfile: draft.machProfile,
        cabinPreset: draft.cabinPreset,
        recoveryFactorMode: draft.recoveryFactorMode,
        recoveryFactor: Number(draft.recoveryFactor),
        recoveryFactorSplit: splitEnabled
          ? {
            enabled: true,
            thresholdM: Number(draft.splitThresholdM),
            belowMode: draft.splitBelowMode,
            belowValue: Number(draft.splitBelowValue),
            aboveMode: draft.splitAboveMode,
            aboveValue: Number(draft.splitAboveValue),
          }
          : null,
        mergeMode: "replace",
      });
      const finalScenarios = draft.mergeMode === "append"
        ? generateHandoffScenarios({
          preset: draft.preset,
          includeGround: draft.includeGround,
          includeAir: draft.includeAir,
          groundWeathers: mergedGroundWeathers,
          airWeathers: mergedAirWeathers,
          groundAltitudes,
          airAltitudes,
          includeAirMinus115: draft.includeAirMinus115,
          customIsaOffsets: draft.customOffsets,
          allowInterpolatedMach: draft.preset === "custom",
          machProfile: draft.machProfile,
          cabinPreset: draft.cabinPreset,
          recoveryFactorMode: draft.recoveryFactorMode,
          recoveryFactor: Number(draft.recoveryFactor),
          recoveryFactorSplit: splitEnabled
            ? {
              enabled: true,
              thresholdM: Number(draft.splitThresholdM),
              belowMode: draft.splitBelowMode,
              belowValue: Number(draft.splitBelowValue),
              aboveMode: draft.splitAboveMode,
              aboveValue: Number(draft.splitAboveValue),
            }
            : null,
          mergeMode: "append",
          existingScenarios,
        })
        : generatedOnly;
      const summary = summarizeGeneratedScenarios(generatedOnly);
      return {
        ok: true,
        generatedOnly,
        finalScenarios,
        summary,
        addedCount: Math.max(0, finalScenarios.length - existingScenarios.length),
      };
    } catch (cause) {
      return {
        ok: false,
        error: cause?.message || "参数无效，无法预览工况",
        generatedOnly: [],
        finalScenarios: [],
        summary: {count: 0, groundCount: 0, airCount: 0, minSkinC: null, maxSkinC: null, warningCount: 0},
        addedCount: 0,
      };
    }
  }, [draft, existingScenarios]);

  function handleConfirm() {
    if (!generationResult.ok || !generationResult.generatedOnly.length) {
      setError(generationResult.ok ? "当前配置生成 0 条工况，请至少保留一种天气与高度" : generationResult.error);
      return;
    }
    if (draft.mergeMode === "new_pack" && !draft.packName.trim()) {
      setError("新建工况包时请填写包名称");
      return;
    }
    onApply({
      scenarios: generationResult.finalScenarios,
      generatedOnly: generationResult.generatedOnly,
      mergeMode: draft.mergeMode,
      packName: draft.packName.trim() || "标准包线工况集",
    });
    onOpenChange(false);
  }

  const presetMeta = HANDOFF_PRESETS[draft.preset] ?? HANDOFF_PRESETS.handoff_82;
  const mergeChoices = canCreatePack
    ? MERGE_OPTIONS
    : MERGE_OPTIONS.filter((item) => item.value !== "new_pack");
  const {summary} = generationResult;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="wb-batch-dialog" data-testid="handoff-batch-dialog">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2 text-[length:var(--wb-text-lg)]">
            <Layers size={16} />
            <span>批量生成工况</span>
          </DialogTitle>
          <DialogDescription>
            按外界天气与高度组合，自动批量生成地面与空中计算工况。
          </DialogDescription>
        </DialogHeader>

        <div className="wb-batch-body">
          {/* Preset selector */}
          <div className="wb-batch-section">
            <div className="wb-batch-section-head">
              <span className="wb-batch-section-title">模板快选</span>
              <Badge variant="outline" size="sm">{presetMeta.label}</Badge>
            </div>
            <SegmentedControl
              aria-label="批量生成模板"
              value={draft.preset}
              onValueChange={selectPreset}
              options={PRESET_OPTIONS}
              size="sm"
            />
            <p className="wb-batch-desc">{presetMeta.description}</p>
          </div>

          {/* Cartesian grid config */}
          <div className="wb-batch-grid">
            <div className="wb-batch-section">
              <div className="wb-batch-section-head">
                <Label className="wb-batch-check-item">
                  <Checkbox
                    checked={draft.includeGround}
                    onCheckedChange={(checked) => updateDraft({includeGround: Boolean(checked), preset: "custom"})}
                  />
                  <span className="wb-batch-section-title">地面工况</span>
                </Label>
                <span className="wb-batch-desc">{draft.groundWeathers.length} 天气</span>
              </div>
              <div className="wb-batch-check-row">
                {GROUND_WEATHER_KEYS.map((name) => (
                  <Label key={name} className="wb-batch-check-item">
                    <Checkbox
                      disabled={!draft.includeGround}
                      checked={draft.groundWeathers.includes(name)}
                      onCheckedChange={() =>
                        updateDraft({groundWeathers: toggleItem(draft.groundWeathers, name), preset: "custom"})
                      }
                    />
                    <span>{name}</span>
                  </Label>
                ))}
              </div>
              <div className="wb-sw-field">
                <Label className="wb-sw-field-label" htmlFor="batch-ground-alts">地面高度序列 (m)</Label>
                <Input
                  id="batch-ground-alts"
                  size="sm"
                  disabled={!draft.includeGround}
                  value={draft.groundAltText}
                  onChange={(e) => updateDraft({groundAltText: e.target.value, preset: "custom"})}
                  placeholder="-115, 0, 1000, 2000, 3000, 4000"
                />
              </div>
            </div>

            <div className="wb-batch-section">
              <div className="wb-batch-section-head">
                <Label className="wb-batch-check-item">
                  <Checkbox
                    checked={draft.includeAir}
                    onCheckedChange={(checked) => updateDraft({includeAir: Boolean(checked), preset: "custom"})}
                  />
                  <span className="wb-batch-section-title">空中工况</span>
                </Label>
                <Label className="wb-batch-check-item">
                  <Checkbox
                    disabled={!draft.includeAir}
                    checked={draft.includeAirMinus115}
                    onCheckedChange={(checked) =>
                      updateDraft({includeAirMinus115: Boolean(checked), preset: "custom"})
                    }
                  />
                  <span>含 -115 m</span>
                </Label>
              </div>
              <div className="wb-batch-check-row">
                {AIR_WEATHER_KEYS.map((name) => (
                  <Label key={name} className="wb-batch-check-item">
                    <Checkbox
                      disabled={!draft.includeAir}
                      checked={draft.airWeathers.includes(name)}
                      onCheckedChange={() =>
                        updateDraft({airWeathers: toggleItem(draft.airWeathers, name), preset: "custom"})
                      }
                    />
                    <span>{name}</span>
                  </Label>
                ))}
              </div>
              <div className="wb-sw-field">
                <Label className="wb-sw-field-label" htmlFor="batch-air-alts">空中高度序列 (m)</Label>
                <Input
                  id="batch-air-alts"
                  size="sm"
                  disabled={!draft.includeAir}
                  value={draft.airAltText}
                  onChange={(e) => updateDraft({airAltText: e.target.value, preset: "custom"})}
                  placeholder="0, 1000, ..., 12000"
                />
              </div>
            </div>
          </div>

          {/* Custom ISA offsets & Mach/Cabin */}
          <div className="wb-batch-grid">
            <div className="wb-batch-section">
              <span className="wb-batch-section-title">速度与舱温设置</span>
              <div className="wb-sw-field">
                <Label className="wb-sw-field-label">飞行速度曲线</Label>
                <WorkflowSelect
                  aria-label="飞行速度曲线"
                  compact
                  value={draft.machProfile}
                  options={MACH_OPTIONS}
                  onChange={(value) => updateDraft({machProfile: value})}
                />
              </div>
              <div className="wb-sw-field">
                <Label className="wb-sw-field-label">舱温预设</Label>
                <SegmentedControl
                  aria-label="舱温预设"
                  size="xs"
                  value={draft.cabinPreset}
                  onValueChange={(value) => updateDraft({cabinPreset: value})}
                  options={CABIN_OPTIONS}
                />
              </div>
            </div>

            <div className="wb-batch-section">
              <span className="wb-batch-section-title">自定义 ISA 温差偏移</span>
              <div className="wb-batch-offset-row">
                <FlatNumeric
                  size="xs"
                  align="left"
                  unit="°C"
                  placeholder="如 15 或 -20"
                  aria-label="自定义 ISA 温差偏移"
                  value={draft.offsetDraft}
                  onChange={(value) => updateDraft({offsetDraft: value})}
                />
                <Button type="button" variant="outline" size="xs" onClick={addCustomOffset}>
                  <Plus size={12} />
                  <span>添加偏移</span>
                </Button>
              </div>
              {draft.customOffsets.length > 0 ? (
                <div className="wb-batch-chips">
                  {draft.customOffsets.map((item) => (
                    <Badge key={item.label} variant="secondary" size="sm">
                      <span>{item.label}</span>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`移除 ${item.label}`}
                        onClick={() =>
                          updateDraft({
                            customOffsets: draft.customOffsets.filter((x) => x.label !== item.label),
                          })
                        }
                      >
                        <X size={10} />
                      </Button>
                    </Badge>
                  ))}
                </div>
              ) : (
                <p className="wb-batch-desc">可追加自定义 ISA+ΔT 天气偏移（同步应用于勾选的地面/空中高度）。</p>
              )}
            </div>
          </div>

          {/* Recovery factor mode */}
          <div className="wb-batch-section">
            <div className="wb-batch-section-head">
              <span className="wb-batch-section-title">气动恢复系数设置</span>
              <SegmentedControl
                aria-label="气动恢复系数策略"
                size="xs"
                value={draft.rfStrategy}
                onValueChange={(value) => updateDraft({rfStrategy: value})}
                options={[
                  {value: "unified", label: "统一模式"},
                  {value: "split", label: "按高度分段"},
                ]}
              />
            </div>

            {draft.rfStrategy === "unified" ? (
              <div className="wb-batch-grid">
                <div className="wb-sw-field">
                  <Label className="wb-sw-field-label">计算方式</Label>
                  <WorkflowSelect
                    aria-label="计算方式"
                    compact
                    value={draft.recoveryFactorMode}
                    options={RF_MODE_OPTIONS}
                    onChange={(value) => updateDraft({recoveryFactorMode: value})}
                  />
                </div>
                {draft.recoveryFactorMode === "fixed" && (
                  <div className="wb-sw-field">
                    <Label className="wb-sw-field-label">固定恢复系数</Label>
                    <FlatNumeric
                      size="xs"
                      value={draft.recoveryFactor}
                      onChange={(value) => updateDraft({recoveryFactor: value})}
                      aria-label="固定恢复系数"
                    />
                  </div>
                )}
              </div>
            ) : (
              <div className="wb-batch-grid">
                <div className="wb-sw-field">
                  <Label className="wb-sw-field-label">分段高度阈值</Label>
                  <FlatNumeric
                    size="xs"
                    unit="m"
                    value={draft.splitThresholdM}
                    onChange={(value) => updateDraft({splitThresholdM: value})}
                    aria-label="分段高度阈值"
                  />
                </div>
                <div className="wb-sw-field">
                  <Label className="wb-sw-field-label">低空 (&lt; 阈值)</Label>
                  <div className="wb-sw-rf-stack">
                    <WorkflowSelect
                      aria-label="低空恢复因子模式"
                      compact
                      value={draft.splitBelowMode}
                      options={RF_MODE_OPTIONS}
                      onChange={(value) => updateDraft({splitBelowMode: value})}
                    />
                    {draft.splitBelowMode === "fixed" && (
                      <FlatNumeric
                        size="xs"
                        value={draft.splitBelowValue}
                        onChange={(value) => updateDraft({splitBelowValue: value})}
                        className="wb-sw-cell-num"
                        aria-label="低空固定 f"
                      />
                    )}
                  </div>
                </div>
                <div className="wb-sw-field">
                  <Label className="wb-sw-field-label">高空 (≥ 阈值)</Label>
                  <div className="wb-sw-rf-stack">
                    <WorkflowSelect
                      aria-label="高空恢复因子模式"
                      compact
                      value={draft.splitAboveMode}
                      options={RF_MODE_OPTIONS}
                      onChange={(value) => updateDraft({splitAboveMode: value})}
                    />
                    {draft.splitAboveMode === "fixed" && (
                      <FlatNumeric
                        size="xs"
                        value={draft.splitAboveValue}
                        onChange={(value) => updateDraft({splitAboveValue: value})}
                        className="wb-sw-cell-num"
                        aria-label="高空固定 f"
                      />
                    )}
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Merge mode & live preview */}
          <div className="wb-batch-section">
            <div className="wb-batch-section-head">
              <span className="wb-batch-section-title">写入方式</span>
              <SegmentedControl
                aria-label="写入方式"
                size="xs"
                value={draft.mergeMode}
                onValueChange={(value) => updateDraft({mergeMode: value})}
                options={mergeChoices}
              />
            </div>
            {draft.mergeMode === "new_pack" && (
              <div className="wb-sw-field">
                <Label className="wb-sw-field-label" htmlFor="batch-pack-name">新工况包名称</Label>
                <Input
                  id="batch-pack-name"
                  size="sm"
                  value={draft.packName}
                  onChange={(e) => updateDraft({packName: e.target.value})}
                  placeholder="输入工况包名称"
                />
              </div>
            )}
            <div className="wb-batch-preview" data-testid="handoff-batch-preview">
              <span className="wb-batch-preview-stat">
                拟生成 <strong>{summary.count}</strong> 条（地面 {summary.groundCount} / 空中 {summary.airCount}）
              </span>
              {draft.mergeMode === "append" && (
                <span className="wb-batch-preview-stat">
                  净新增 <strong>{generationResult.addedCount}</strong> 条
                </span>
              )}
              <span className="wb-batch-preview-stat" data-tone="cold">
                最低蒙皮温度 <strong>{summary.minSkinC !== null ? `${summary.minSkinC.toFixed(1)} °C` : "—"}</strong>
              </span>
              <span className="wb-batch-preview-stat" data-tone="hot">
                最高蒙皮温度 <strong>{summary.maxSkinC !== null ? `${summary.maxSkinC.toFixed(1)} °C` : "—"}</strong>
              </span>
              {summary.warningCount > 0 && (
                <span className="wb-batch-preview-stat">
                  <AlertTriangle size={12} className="wb-sw-warn-icon" />
                  <span>{summary.warningCount} 条边界告警</span>
                </span>
              )}
            </div>
          </div>

          {(error || !generationResult.ok) && (
            <div role="alert" className="wb-sw-alert">
              <span>{error || generationResult.error}</span>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="outline" size="sm" onClick={() => onOpenChange(false)}>
            取消
          </Button>
          <Button
            type="button"
            variant="default"
            size="sm"
            disabled={!generationResult.ok || !summary.count}
            data-testid="handoff-batch-confirm"
            onClick={handleConfirm}
          >
            确认生成 {summary.count} 条工况
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
