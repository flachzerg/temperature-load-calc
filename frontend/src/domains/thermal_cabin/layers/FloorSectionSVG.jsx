import React, {useId} from "react";
import {ArrowDownUp} from "lucide-react";
import {AppTooltip} from "@/design-system/index.js";
import {fmt} from "../geometry/model.js";

/**
 * Normalize either a vnext-1 segment floor record or a legacy FloorEditor design descriptor
 * into a unified cross-section geometry structure for SVG rendering.
 * @param {object|null|undefined} floor vnext-1 segment.floor object
 * @param {object|null|undefined} design legacy FloorEditor floorDesign object
 * @returns {object}
 */
export function normalizeFloorSectionModel(floor, design) {
  if (design) {
    return {
      method: design.mode === "specified_u_v1" ? "specified_u" : "layered_beam",
      felt: Boolean(design.carpet),
      feltM: Number.isFinite(design.carpet_m) ? Math.max(0, design.carpet_m) : 0,
      deck: Boolean(design.deck),
      deckM: 0,
      insulation: Boolean(design.insulation),
      insulationM: Number.isFinite(design.insulation_m) ? Math.max(0, design.insulation_m) : 0,
      beam: Boolean(design.beam),
      beamM: Number.isFinite(design.beam_length_m) ? Math.max(0, design.beam_length_m) : 0,
      ceiling: Boolean(design.ceiling),
      ceilingM: 0,
      specifiedU: Number.isFinite(design.beam_u) ? design.beam_u : null,
      wingboxCavityCount: null,
      wingboxBeamCount: null,
    };
  }
  const f = floor ?? {};
  const method = f.method || "layered_beam";
  const isWingbox = method === "handoff_wingbox";
  const isSpecifiedU = method === "specified_u";
  const beamM = isWingbox
    ? (Number.isFinite(f.wingbox?.beam_height_m) ? Math.max(0, f.wingbox.beam_height_m) : 0)
    : (Number.isFinite(f.beam?.fin_length_m) ? Math.max(0, f.beam.fin_length_m) : 0);

  return {
    method,
    felt: !isWingbox && !isSpecifiedU && Boolean(f.felt?.enabled),
    feltM: Number.isFinite(f.felt?.thickness_m) ? Math.max(0, f.felt.thickness_m) : 0,
    deck: !isSpecifiedU && (isWingbox || Boolean(f.deck?.enabled)),
    deckM: Number.isFinite(f.deck?.thickness_m) ? Math.max(0, f.deck.thickness_m) : 0,
    insulation: !isSpecifiedU && (isWingbox || Boolean(f.insulation?.enabled)),
    insulationM: Number.isFinite(f.insulation?.thickness_m) ? Math.max(0, f.insulation.thickness_m) : 0,
    beam: !isSpecifiedU,
    beamM,
    ceiling: !isSpecifiedU && (isWingbox || Boolean(f.ceiling?.enabled)),
    ceilingM: Number.isFinite(f.ceiling?.thickness_m) ? Math.max(0, f.ceiling.thickness_m) : 0,
    specifiedU: Number.isFinite(f.specified_u_w_m2_k) ? f.specified_u_w_m2_k : null,
    wingboxCavityCount: isWingbox && Number.isFinite(f.wingbox?.cavity_count) ? f.wingbox.cavity_count : null,
    wingboxBeamCount: isWingbox && Number.isFinite(f.wingbox?.beam_count) ? f.wingbox.beam_count : null,
  };
}

/** Format millimetres cleanly without displaying NaN. @param {number} meters @returns {string} */
function mmLabel(meters) {
  return Number.isFinite(meters) && meters > 0 ? `${fmt(meters * 1000)} mm` : "未填";
}

/**
 * Bauhaus token-driven dual-channel airtight floor cross-section SVG.
 * Extracted from FloorEditor.jsx and migrated to semantic var(--wb-*) tokens with zero hardcoded hex.
 * Supports both vnext-1 `floor` records and legacy `design` records.
 *
 * @param {{
 *   floor?: object,
 *   design?: object,
 *   active?: boolean,
 *   onSelectLayer?: (layerKey: string) => void,
 *   className?: string,
 * }} props
 * @returns {React.JSX.Element}
 */
export function FloorSectionSVG({floor, design, active = true, onSelectLayer, className = ""}) {
  const rawUid = useId();
  const uid = rawUid.replace(/[^a-zA-Z0-9_-]/g, "");
  const insulPatternId = `floor-insul-hatch-${uid}`;
  const gridPatternId = `floor-grid-bg-${uid}`;

  const spec = normalizeFloorSectionModel(floor, design);
  const isSpecifiedU = spec.method === "specified_u";
  const isWingbox = spec.method === "handoff_wingbox";

  const wool = spec.insulation ? spec.insulationM : 0;
  const beam = spec.beam ? spec.beamM : 0;
  const felt = spec.felt ? spec.feltM : 0;
  const spanM = Math.max(wool, beam, 0.04) + felt;
  const scale = 68 / (spanM || 1);
  const feltPx = felt > 0 ? Math.max(6, Math.min(20, felt * scale)) : 0;
  const deckY = 30 + feltPx;
  const maxChannel = Math.max(36, 118 - deckY);
  const woolPx = wool > 0 ? Math.max(10, Math.min(maxChannel, wool * scale)) : 0;
  const beamPx = beam > 0 ? Math.max(18, Math.min(maxChannel, beam * scale)) : Math.min(maxChannel, 54);
  const channelDepth = Math.min(maxChannel, Math.max(woolPx, beamPx, 42));
  const bottomY = deckY + channelDepth;

  /** Trigger layer callback via click or keyboard activation. @param {string} key */
  function bindPick(key) {
    if (!onSelectLayer) return {};
    return {
      role: "button",
      tabIndex: 0,
      style: {cursor: "pointer"},
      onClick: () => onSelectLayer(key),
      onKeyDown: (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          onSelectLayer(key);
        }
      },
    };
  }

  return (
    <div
      className={["ad-floor-svg", className].filter(Boolean).join(" ")}
      data-slot="floor-section-svg"
      data-bypassed={!active ? "true" : "false"}
      data-method={spec.method}
    >
      <svg
        className="ad-floor-sheet"
        viewBox="0 0 530 156"
        role="group"
        aria-label="地板双通道剖面"
        data-testid="floor-section"
      >
        <defs>
          <pattern id={gridPatternId} width="16" height="16" patternUnits="userSpaceOnUse">
            <path
              d="M 16 0 L 0 0 0 16"
              fill="none"
              stroke="var(--wb-blueprint-grid)"
              strokeWidth="0.6"
            />
          </pattern>
          <pattern id={insulPatternId} width="7" height="7" patternUnits="userSpaceOnUse">
            <rect width="7" height="7" fill="var(--wb-bg-selected)" />
            <path d="M 0 7 L 7 0" stroke="var(--wb-blueprint-accent)" strokeWidth="0.85" />
          </pattern>
        </defs>

        <rect x="0" y="0" width="530" height="156" fill="var(--wb-blueprint-bg)" />
        <rect x="0" y="0" width="530" height="156" fill={`url(#${gridPatternId})`} opacity="0.65" />

        {isSpecifiedU ? (
          <g data-testid="floor-section-specified-u">
            <text
              x="265"
              y="22"
              textAnchor="middle"
              fill="var(--wb-ink-muted)"
              className="ad-svg-title"
            >
              直接指定传热系数 U
            </text>
            <rect
              x="56"
              y="42"
              width="418"
              height="68"
              fill="var(--wb-bg-subtle)"
              stroke="var(--wb-blueprint-ink)"
              strokeWidth="1.4"
              {...bindPick("specified_u_w_m2_k")}
            />
            <text
              x="265"
              y="74"
              textAnchor="middle"
              fill="var(--wb-blueprint-ink)"
              className="ad-svg-emphasis"
            >
              {spec.specifiedU != null ? `U = ${fmt(spec.specifiedU)} W/(m² K)` : "U 值未填"}
            </text>
            <text
              x="265"
              y="95"
              textAnchor="middle"
              fill="var(--wb-ink-muted)"
              className="ad-svg-caption"
            >
              不拆分地板结构，直接用 U 值计算传热
            </text>
            <g color="var(--wb-blueprint-accent)" opacity={active ? 1 : 0.35}>
              {[32, 498].map((x) => (
                <ArrowDownUp key={x} x={x - 8} y="68" size={16} />
              ))}
            </g>
          </g>
        ) : (
          <g>
            <text x="148" y="18" textAnchor="middle" fill="var(--wb-ink-secondary)" className="ad-svg-title">
              {isWingbox ? "翼盒夹层通道" : "梁间通道"}
            </text>
            <text x="382" y="18" textAnchor="middle" fill="var(--wb-ink-secondary)" className="ad-svg-title">
              {isWingbox ? "翼盒梁肋通道" : "地板梁通道"}
            </text>

            <path
              d={`M 265 22 V ${Math.min(128, bottomY + 10)}`}
              stroke="var(--wb-border-strong)"
              strokeWidth="1"
              strokeDasharray="4 4"
            />

            {spec.felt && (
              <AppTooltip label={`毛毡 ${mmLabel(felt)}`} side="top">
                <g data-layer="felt" {...bindPick("felt")}>
                  <rect
                    x="44"
                    y="30"
                    width="442"
                    height={feltPx}
                    fill="var(--wb-status-warn-bg)"
                    stroke="var(--wb-thermal-hot)"
                    strokeWidth="1"
                  />
                  <path
                    d="M 44 30 H 486"
                    stroke="var(--wb-thermal-hot)"
                    strokeWidth="1.6"
                    strokeDasharray="3 2"
                  />
                </g>
              </AppTooltip>
            )}

            {spec.deck && (
              <AppTooltip label={spec.deckM > 0 ? `地板面板 ${mmLabel(spec.deckM)}` : "地板面板"} side="top">
                <g data-layer="deck" {...bindPick("deck")}>
                  <path
                    d={`M 44 ${deckY} H 486`}
                    stroke="var(--wb-blueprint-ink)"
                    strokeWidth="3"
                  />
                </g>
              </AppTooltip>
            )}

            {spec.insulation && (
              <AppTooltip label={`隔热层 ${mmLabel(wool)}`} side="top">
                <g data-layer="insulation" {...bindPick("insulation")}>
                  <rect
                    x="60"
                    y={deckY + 2}
                    width="176"
                    height={woolPx || 32}
                    fill={`url(#${insulPatternId})`}
                    stroke="var(--wb-blueprint-accent)"
                    strokeWidth="1.1"
                  />
                </g>
              </AppTooltip>
            )}

            {isWingbox && spec.wingboxCavityCount != null && (
              <g pointerEvents="none">
                <rect
                  x="120"
                  y={deckY + channelDepth - 18}
                  width="56"
                  height="15"
                  rx="2"
                  fill="var(--wb-blueprint-bg)"
                  fillOpacity="0.92"
                  stroke="var(--wb-border-hairline)"
                  strokeWidth="0.7"
                />
                <text x="148" y={deckY + channelDepth - 7} textAnchor="middle" fill="var(--wb-ink-primary)" className="ad-svg-caption">
                  {spec.wingboxCavityCount} 夹层
                </text>
              </g>
            )}

            {spec.beam && (
              <AppTooltip
                label={beam > 0 ? `${isWingbox ? "翼盒梁高" : "地板梁长"} ${mmLabel(beam)}` : "梁长未填"}
                side="top"
              >
                <g data-layer="beam" {...bindPick("beam")}>
                  <path
                    d={`M 336 ${deckY + 3} h 92 M 382 ${deckY + 3} v ${beamPx - 4} M 336 ${deckY + beamPx - 1} h 92`}
                    stroke="var(--wb-blueprint-ink)"
                    strokeWidth="5"
                    fill="none"
                  />
                  {!beam && (
                    <path
                      d={`M 382 ${deckY + 3} V ${deckY + channelDepth - 2}`}
                      stroke="var(--wb-blueprint-accent)"
                      strokeWidth="1.4"
                      strokeDasharray="4 4"
                    />
                  )}
                </g>
              </AppTooltip>
            )}

            {spec.ceiling && (
              <AppTooltip label={spec.ceilingM > 0 ? `天花板 ${mmLabel(spec.ceilingM)}` : "天花板"} side="bottom">
                <g data-layer="ceiling" {...bindPick("ceiling")}>
                  <path
                    d={`M 44 ${bottomY + 6} H 486`}
                    stroke="var(--wb-ink-secondary)"
                    strokeWidth="2.6"
                  />
                </g>
              </AppTooltip>
            )}

            <g color="var(--wb-blueprint-accent)" opacity={active ? 1 : 0.3}>
              {[24, 506].map((x) => (
                <ArrowDownUp key={x} x={x - 8} y={deckY + channelDepth * 0.45 - 8} size={16} />
              ))}
            </g>

            <path d="M 16 132 H 514" stroke="var(--wb-border-hairline)" strokeWidth="1" />
            <text x="148" y="147" textAnchor="middle" fill="var(--wb-ink-primary)" className="ad-svg-readout">
              隔热 {wool > 0 ? mmLabel(wool) : "—"}
            </text>
            <text x="382" y="147" textAnchor="middle" fill="var(--wb-ink-primary)" className="ad-svg-readout">
              {beam > 0
                ? `${isWingbox ? "梁高" : "梁长 L"} ${mmLabel(beam)}${spec.wingboxBeamCount != null ? ` (${spec.wingboxBeamCount} 梁)` : ""}`
                : "L 未填"}
            </text>
          </g>
        )}
      </svg>
    </div>
  );
}
