import React, {useMemo, useState} from "react";
import {ChevronDown, ChevronUp} from "lucide-react";
import {Button} from "@/components/ui/button";
import {AppTooltip} from "../workbench/ui/AppTooltip";
import {AircraftElevation, buildBlueprintSpec} from "../domains/thermal_cabin/blueprint";
import {formatValue} from "./values";
import {blueprintPartsForGroup, blueprintPartsForNode, moduleContributions, nodeForBlueprintPart} from "./pipelineModel";
import "./aircraft-blueprint.css";

/** Build display metadata for each legacy v2 interactive subsystem without hardcoding station indices.
 * @param {object} spec
 * @returns {Record<string, {title: string, sourceId?: string}>} */
function buildPartMeta(spec) {
  const first = spec?.frames?.[0]?.id;
  const last = spec?.frames?.at(-1)?.id;
  const meta = {
    skin: {title: "净蒙皮与隔热层", sourceId: "skin_band"},
    ribs: {title: "框桁肋片结构", sourceId: "frame_stringer"},
    floor: {title: "双空腔气密地板", sourceId: "floor"},
    "glazing-cockpit": {title: "驾驶舱透明面", sourceId: "glazing"},
    "glazing-cabin": {title: "客舱舷窗组", sourceId: "glazing"},
    solar: {title: "太阳辐射与外边界", sourceId: "solar"},
    personnel: {title: "人员显热", sourceId: "personnel"},
    equipment: {title: "电子设备舱", sourceId: "equipment"},
    envelope: {title: "整机座舱热平衡"},
  };
  for (const seg of spec?.segments ?? []) {
    const key = seg.legacyPartId ?? `seg-${seg.id}`;
    meta[key] = {title: `${seg.id} 段 ${seg.name || ""}`.trim()};
  }
  if (first != null) meta[`partition-b${first}`] = {title: `${first} 框前隔板`, sourceId: "endwall"};
  if (last != null) meta[`partition-b${last}`] = {title: `${last} 框后隔板`, sourceId: "endwall"};
  return meta;
}

/** Narrow the shared physical group to a keyed matrix row or an individual endwall. @param {object} target */
function parameterParts({id, group}) {
  const parts = blueprintPartsForGroup(group);
  const key = id.split(".")[1];
  if (group === "segments") return parts.filter(part => part === `seg-${key}`);
  if (group === "bulkheads" && key) return parts.filter(part => part === `partition-${key.toLowerCase()}`);
  if (group.startsWith("glazing_") && key) {
    const pane = key === "cabin" ? "glazing-cabin" : "glazing-cockpit";
    return parts.filter(part => part === pane || part === "solar");
  }
  return parts;
}

/** Resolve a transient or selected target using actual instances and signed applied powers.
 * @param {object} target @param {object} current @param {object} workflow @param {object} partMeta */
function resolveTarget(target, current, workflow, partMeta) {
  const node = workflow.nodes.find(item => item.id === target.nodeId);
  const parts = target.part
    ? [target.part]
    : target.group
      ? parameterParts(target)
      : target.parts || blueprintPartsForNode(node?.type, target.port);
  const primary = partMeta[parts[0]] || partMeta.envelope;
  const title = target.label || (node?.type === "partition.endwall" && !target.part ? "前后端隔板" : primary.title);
  const frame = target.group === "frames" ? Number(target.id.split(".")[1]) : null;
  const source = current?.sankey?.sources?.find(row =>
    row.id === primary.sourceId || (primary.sourceId === "equipment" && row.node_id === node?.id));
  const segment = current?.segments?.find(row => parts[0] === `seg-${row.segment_id}`);
  let watts = source?.total_w ?? segment?.structural_w;
  if (target.source === "heat") watts = target.power;
  else if (target.moduleId) watts = moduleContributions(current, workflow)[target.moduleId]?.total_w;
  else if (parts[0] === "envelope") watts = current?.total_w;
  else if (node?.type === "loads.structure") watts = current?.structural_applied_w;
  else if (primary.sourceId === "equipment") watts ??= current?.equipment_applied_w;
  return {parts: new Set(parts), title, frame, watts};
}

/** Deep-navy parametric aerospace CAD fuselage blueprint delegating to the unified blueprint engine.
 * Preserves all v2 interactive subsystem highlights and removes the fullscreen/expanded mode.
 * @param {object} props */
export function AircraftBlueprint({target, current, project, onSelectNode, onHoverPart, stale, embedded = false, expanded = false}) {
  const [collapsed, setCollapsed] = useState(false);
  const workflow = project.workflow;

  const spec = useMemo(() => buildBlueprintSpec(project, {current}), [project, current]);
  const partMeta = useMemo(() => buildPartMeta(spec), [spec]);
  const active = useMemo(
    () => !spec.empty && target ? resolveTarget(target, current, workflow, partMeta) : null,
    [spec, target, current, workflow, partMeta],
  );

  if (spec.empty || !spec.segments.length) {
    return (
      <section className="cad-blueprint cad-blueprint-rail ab-root" data-testid="aircraft-blueprint">
        <p className="ab-empty" role="status">暂无舱段数据</p>
      </section>
    );
  }

  const firstFrame = spec.frames[0]?.id;
  const lastFrame = spec.frames.at(-1)?.id;
  const watts = active ? active.watts : current?.total_w;
  const isCold = Number.isFinite(watts) && watts < 0;

  /** Bind mouse, click, and keyboard interactions for one CAD subsystem. @param {string} part */
  function partEvents(part) {
    const match = nodeForBlueprintPart(part, workflow);
    const meta = partMeta[part] || {title: part};
    const hover = () => onHoverPart?.({source: "blueprint", part, ...match});
    const clear = () => onHoverPart?.(null);
    const choose = () => {
      if (match) onSelectNode?.(match.nodeId, match.port, part);
    };
    return {
      role: "button",
      tabIndex: match ? 0 : -1,
      "aria-label": meta.title,
      "aria-disabled": !match,
      onMouseEnter: hover,
      onMouseLeave: clear,
      onFocus: hover,
      onBlur: clear,
      onClick: choose,
      onKeyDown: event => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          choose();
        }
      },
    };
  }

  return (
    <section
      className={`cad-blueprint cad-blueprint-rail cad-blueprint-horizontal ab-root ${!embedded && collapsed ? "is-collapsed" : ""} ${embedded ? "is-embedded" : ""}`}
      data-testid="aircraft-blueprint"
      data-collapsed={embedded ? false : collapsed}
      data-active-parts={active ? [...active.parts].join(",") : ""}
      data-active-frame={active?.frame ?? ""}
      aria-label="座舱结构蓝图"
    >
      {!embedded && (
        <header className="cad-bp-bar ab-bar">
          <div className="cad-bp-readout ab-readout" data-testid="cad-blueprint-readout">
            <span className="ab-readout-title">{active?.title || `Fr.${firstFrame}-${lastFrame}`}</span>
            {Number.isFinite(watts) && (
              <strong className={`ab-readout-meta ${isCold ? "is-cold" : ""}`}>
                {stale && "上次 "}{watts > 0 ? "+" : ""}{formatValue(watts, 1)} W
              </strong>
            )}
          </div>
          <div className="cad-bp-controls">
            <AppTooltip label={collapsed ? "展开蓝图" : "收起蓝图"} side="bottom">
              <Button
                variant="ghost"
                size="icon-xs"
                type="button"
                className="cad-bp-icon-btn ab-bar-btn"
                data-testid="toggle-aircraft-blueprint"
                aria-label={collapsed ? "展开蓝图" : "收起蓝图"}
                aria-expanded={!collapsed}
                onClick={() => {
                  onHoverPart?.(null);
                  setCollapsed(v => !v);
                }}
              >
                {collapsed ? <ChevronDown size={13}/> : <ChevronUp size={13}/>}
              </Button>
            </AppTooltip>
          </div>
        </header>
      )}
      {(embedded || !collapsed) && (
        <div className="cad-bp-viewport ab-viewport">
          <AircraftElevation
            spec={spec}
            variant={embedded && expanded ? "detail" : "card"}
            current={current}
            activeParts={active?.parts ?? null}
            activeFrame={active?.frame ?? null}
            partEvents={partEvents}
            interactive
          />
          {embedded && (
            <div className="cad-bp-readout ab-readout ab-embedded-readout" data-testid="cad-blueprint-readout">
              <span className="ab-readout-title">{active?.title || `Fr.${firstFrame}-${lastFrame}`}</span>
              {Number.isFinite(watts) && (
                <strong className={`ab-readout-meta ${isCold ? "is-cold" : ""}`}>
                  {stale && "上次 "}{watts > 0 ? "+" : ""}{formatValue(watts, 1)} W
                </strong>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
