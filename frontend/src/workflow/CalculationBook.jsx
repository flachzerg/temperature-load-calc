import React, {memo, useEffect, useMemo, useRef} from "react";
import {BookOpen, FileCode2, FileText, SlidersHorizontal} from "lucide-react";
import {AppTooltip, Badge, Button} from "@/design-system/index.js";
import {displayText, InputGroups, TraceDetail} from "./Formula";
import {nameOf} from "./graph";
import {measure, records, traceFor} from "./values";
import "./calculation-book.css";

/** Extract the single primary output value for a chapter header pill. @param {object|null} trace */
function primaryOutputText(trace) {
  const outputs = records(trace?.outputs);
  if (!outputs.length) return "";
  const first = outputs[0];
  return displayText(measure(first));
}

/** Standalone full-flow Calculation Book tab with chapter directory, live MathML equations, and DOCX/HTML exports.
 * @param {object} props */
export const CalculationBook = memo(function CalculationBook({
  active = true,
  draft,
  current,
  traces,
  selectedNodeId = "",
  stale = false,
  busy = false,
  onSelectNode,
  onRequestTrace,
  traceError,
  caseSelectorSlot = null,
  onExportDocx = null,
  onExportHtml = null,
  exportDisabledReason = "",
  onNavigateParams = null,
}) {
  const bodyRef = useRef(null);
  const lastScrolledRef = useRef("");

  const nodes = useMemo(() => {
    const raw = Array.isArray(draft?.nodes) ? draft.nodes : [];
    return raw.filter(node => node && node.enabled !== false);
  }, [draft]);

  // Pre-fetch every active calculation node trace when the Calculation Book is visible.
  useEffect(() => {
    if (!active || !current || current.pending || !onRequestTrace || !nodes.length) return;
    for (const node of nodes) {
      if (!traceFor(traces, node)) {
        onRequestTrace(node.id);
      }
    }
  }, [active, current, nodes, traces, onRequestTrace]);

  // Scroll smoothly to a selected node when navigated from Flowchart, Sankey, or TOC.
  useEffect(() => {
    if (!active || !selectedNodeId || !bodyRef.current) return;
    const token = `${current?.scenario_id ?? ""}:${selectedNodeId}`;
    if (lastScrolledRef.current === token) return;
    lastScrolledRef.current = token;
    const target = bodyRef.current.querySelector(`[data-calcbook-node="${CSS.escape(selectedNodeId)}"]`);
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({behavior: "smooth", block: "start"});
    }
  }, [active, selectedNodeId, current?.scenario_id]);

  const handleTocSelect = (nodeId) => {
    onSelectNode?.(nodeId);
    const target = bodyRef.current?.querySelector(`[data-calcbook-node="${CSS.escape(nodeId)}"]`);
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({behavior: "smooth", block: "start"});
    }
  };

  const caseLabel = displayText(current?.short_label || current?.label || "当前工况");
  const canExport = !exportDisabledReason && !busy;

  return (
    <div className="cb-root" id="workflow-formula-trace" data-testid="calculation-book">
      {/* Compact Calculation Book Toolbar */}
      <header className="cb-toolbar">
        <div className="cb-toolbar-left">
          <BookOpen size={14} className="cb-toolbar-icon" aria-hidden="true"/>
          <span className="cb-toolbar-title">计算书</span>
          {caseSelectorSlot || (current && <Badge variant="outline" size="sm">{caseLabel}</Badge>)}
          {stale && <Badge variant="secondary" size="sm" className="cb-stale-badge">上次结果</Badge>}
        </div>

        <div className="cb-toolbar-actions">
          {onExportHtml && (
            <AppTooltip label={exportDisabledReason || "导出离线 HTML 交互式计算书"} side="bottom">
              <span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  data-testid="calcbook-export-html"
                  disabled={!canExport}
                  onClick={onExportHtml}
                >
                  <FileCode2 size={12} aria-hidden="true"/>
                  <span>导出 HTML</span>
                </Button>
              </span>
            </AppTooltip>
          )}
          {onExportDocx && (
            <AppTooltip label={exportDisabledReason || "导出符合客户模板的 Word 工程报告（含计算流程与公式）"} side="bottom">
              <span>
                <Button
                  type="button"
                  variant="secondary"
                  size="xs"
                  data-testid="calcbook-export-docx"
                  disabled={!canExport}
                  onClick={onExportDocx}
                >
                  <FileText size={12} aria-hidden="true"/>
                  <span>导出 DOCX 报告</span>
                </Button>
              </span>
            </AppTooltip>
          )}
        </div>
      </header>

      {!nodes.length ? (
        <div className="cb-empty" role="status">暂无可展示的计算节点</div>
      ) : (
        <div className="cb-shell">
          {/* Left Chapter Directory */}
          <nav className="cb-toc" aria-label="计算书目录">
            <div className="cb-toc-head">章节目录（{nodes.length}）</div>
            <div className="cb-toc-list">
              {nodes.map((node, idx) => {
                const nodeTrace = traceFor(traces, node);
                const outVal = primaryOutputText(nodeTrace);
                const isSelected = selectedNodeId === node.id;
                const num = String(idx + 1).padStart(2, "0");
                return (
                  <Button
                    key={node.id}
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={`cb-toc-item${isSelected ? " is-active" : ""}`}
                    data-testid={`calcbook-toc-${node.id}`}
                    aria-current={isSelected ? "location" : undefined}
                    onClick={() => handleTocSelect(node.id)}
                  >
                    <span className="cb-toc-num">{num}</span>
                    <span className="cb-toc-name">{displayText(nameOf(node))}</span>
                    {outVal && <span className="cb-toc-val">{outVal}</span>}
                  </Button>
                );
              })}
            </div>
          </nav>

          {/* Right Continuous Engineering Calculation Sheet */}
          <div className="cb-body" ref={bodyRef} data-testid="calcbook-chapters">
            {!current ? (
              <div className="cb-empty" role="status">请先运行计算以生成当前工况的公式与数值代入明细。</div>
            ) : (
              nodes.map((node, idx) => {
                const nodeTrace = traceFor(traces, node);
                const nodeErr = traceError?.(node.id);
                const outVal = primaryOutputText(nodeTrace);
                const isSelected = selectedNodeId === node.id;
                const num = String(idx + 1).padStart(2, "0");
                const loading = !nodeTrace && !nodeErr && !current.pending;

                return (
                  <article
                    key={node.id}
                    id={`calcbook-node-${node.id}`}
                    data-calcbook-node={node.id}
                    className={`cb-chapter${isSelected ? " is-selected" : ""}`}
                  >
                    <header className="cb-chapter-head">
                      <div className="cb-chapter-title-wrap">
                        <span className="cb-chapter-num">{num}</span>
                        <h3 className="cb-chapter-title">{displayText(nameOf(node))}</h3>
                        {outVal && <Badge variant="outline" size="sm" className="cb-chapter-kpi">{outVal}</Badge>}
                      </div>
                      {onNavigateParams && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="cb-chapter-nav"
                          onClick={() => onNavigateParams(node)}
                        >
                          <SlidersHorizontal size={11} aria-hidden="true"/>
                          <span>定位参数</span>
                        </Button>
                      )}
                    </header>

                    <div className="cb-chapter-grid">
                      <aside className="cb-chapter-inputs">
                        <InputGroups trace={nodeTrace} current={current} loading={loading}/>
                      </aside>
                      <div className="cb-chapter-formula">
                        <TraceDetail
                          trace={nodeTrace}
                          error={nodeErr}
                          pending={loading}
                          expression={node.config?.expression}
                        />
                      </div>
                    </div>
                  </article>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
});
