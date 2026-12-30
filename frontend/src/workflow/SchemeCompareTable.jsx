import React from "react";
import {Table, TableBody, TableCell, TableHead, TableHeader, TableRow} from "@/design-system/index.js";

/** Format signed Watts cleanly. @param {number|null|undefined} v @returns {string} */
function fmtW(v) {
  if (!Number.isFinite(v)) return "—";
  const sign = v > 0 ? "+" : v < 0 ? "-" : "";
  return `${sign}${Math.abs(v).toFixed(1)} W`;
}

/** Format percentage delta cleanly. @param {number|null|undefined} pct @returns {string} */
function fmtPct(pct) {
  if (!Number.isFinite(pct)) return "—";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

/**
 * Restrained A/B trade-study comparison view rendered under 结果与对比 -> A/B 差值表.
 * Consumes structured output from `packages/thermal-core/src/compare.ts`.
 *
 * @param {{
 *   comparison?: object|null,
 *   onHoverPath?: (row: object|null) => void,
 * }} props
 * @returns {React.JSX.Element}
 */
export function SchemeCompareTable({comparison = null, onHoverPath}) {
  if (!comparison) {
    return (
      <div className="wb-cmp-empty" data-testid="scheme-compare-empty">
        <p>在左侧「机型库」勾选 2 个方案后，即可查看制冷/制热极值、各传热路径与结构参数差值。</p>
      </div>
    );
  }

  const {
    base,
    target,
    cooling_extreme: cooling,
    heating_extreme: heating,
    path_deltas: pathDeltas = [],
    zone_deltas: zoneDeltas = [],
    structural_diffs: structDiffs,
  } = comparison;

  return (
    <section className="wb-cmp-root" data-testid="scheme-compare-table" aria-label="A/B 方案差值对比">
      <div className="wb-cmp-kpi-row">
        <div className="wb-cmp-kpi">
          <span>制冷极值差值</span>
          <strong data-tone={cooling?.delta_w > 0 ? "hot" : "cold"}>
            {fmtW(cooling?.delta_w)} ({fmtPct(cooling?.delta_pct)})
          </strong>
          <small>{fmtW(cooling?.base_w)} → {fmtW(cooling?.target_w)}</small>
        </div>
        <div className="wb-cmp-kpi">
          <span>制热极值差值</span>
          <strong data-tone={heating?.delta_w < 0 ? "cold" : "hot"}>
            {fmtW(heating?.delta_w)} ({fmtPct(heating?.delta_pct)})
          </strong>
          <small>{fmtW(heating?.base_w)} → {fmtW(heating?.target_w)}</small>
        </div>
        <div className="wb-cmp-kpi">
          <span>结构差异</span>
          <strong>
            {Number.isFinite(structDiffs?.insulation_delta_mm) && Math.abs(structDiffs.insulation_delta_mm) >= 0.05
              ? `绝热 ${structDiffs.insulation_delta_mm > 0 ? "+" : ""}${structDiffs.insulation_delta_mm.toFixed(1)} mm`
              : structDiffs?.frame_count_delta
                ? `框数 ${structDiffs.frame_count_delta > 0 ? "+" : ""}${structDiffs.frame_count_delta}`
                : `${structDiffs?.param_diffs?.length ?? 0} 项变更`}
          </strong>
          <small>{base?.name} vs {target?.name}</small>
        </div>
      </div>

      {pathDeltas.length > 0 && (
        <div className="wb-cmp-section">
          <h4>按传热路径差值</h4>
          <Table className="wb-cmp-table">
            <TableHeader>
              <TableRow>
                <TableHead>传热路径</TableHead>
                <TableHead className="is-num">{base?.name || "基准方案"}</TableHead>
                <TableHead className="is-num">{target?.name || "对比方案"}</TableHead>
                <TableHead className="is-num">差值 ΔW</TableHead>
                <TableHead className="is-num">变化率</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pathDeltas.map((row) => (
                <TableRow
                  key={row.id}
                  onMouseEnter={() => onHoverPath?.({source: "heat", nodeId: row.node_id, label: row.label})}
                  onMouseLeave={() => onHoverPath?.(null)}
                >
                  <TableCell>{row.label}</TableCell>
                  <TableCell className="is-num">{fmtW(row.base_w)}</TableCell>
                  <TableCell className="is-num">{fmtW(row.target_w)}</TableCell>
                  <TableCell className="is-num" data-tone={row.delta_w > 0 ? "hot" : row.delta_w < 0 ? "cold" : "neutral"}>
                    {fmtW(row.delta_w)}
                  </TableCell>
                  <TableCell className="is-num">{fmtPct(row.delta_pct)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {zoneDeltas.length > 0 && (
        <div className="wb-cmp-section">
          <h4>按温区差值</h4>
          <Table className="wb-cmp-table">
            <TableHeader>
              <TableRow>
                <TableHead>温区</TableHead>
                <TableHead className="is-num">{base?.name || "基准方案"}</TableHead>
                <TableHead className="is-num">{target?.name || "对比方案"}</TableHead>
                <TableHead className="is-num">差值 ΔW</TableHead>
                <TableHead className="is-num">变化率</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {zoneDeltas.map((row) => (
                <TableRow
                  key={row.id}
                  onMouseEnter={() => onHoverPath?.({source: "heat", group: "zones", zoneId: row.id, id: row.id, label: row.label})}
                  onMouseLeave={() => onHoverPath?.(null)}
                >
                  <TableCell>{row.label}</TableCell>
                  <TableCell className="is-num">{fmtW(row.base_w)}</TableCell>
                  <TableCell className="is-num">{fmtW(row.target_w)}</TableCell>
                  <TableCell className="is-num" data-tone={row.delta_w > 0 ? "hot" : row.delta_w < 0 ? "cold" : "neutral"}>
                    {fmtW(row.delta_w)}
                  </TableCell>
                  <TableCell className="is-num">{fmtPct(row.delta_pct)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {structDiffs?.param_diffs?.length > 0 && (
        <div className="wb-cmp-section">
          <h4>结构参数差异</h4>
          <Table className="wb-cmp-table">
            <TableHeader>
              <TableRow>
                <TableHead>参数</TableHead>
                <TableHead className="is-num">{base?.name || "基准方案"}</TableHead>
                <TableHead className="is-num">{target?.name || "对比方案"}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {structDiffs.param_diffs.slice(0, 20).map((item, idx) => (
                <TableRow key={`${item.path}-${idx}`}>
                  <TableCell>{item.label}</TableCell>
                  <TableCell className="is-num">{item.before}{item.unit ? ` ${item.unit}` : ""}</TableCell>
                  <TableCell className="is-num">{item.after}{item.unit ? ` ${item.unit}` : ""}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  );
}
