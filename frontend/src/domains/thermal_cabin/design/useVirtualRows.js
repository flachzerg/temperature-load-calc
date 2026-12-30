import {useCallback, useEffect, useMemo, useRef, useState} from "react";

export const DEFAULT_VIRTUAL_THRESHOLD = 60;
export const DEFAULT_ROW_HEIGHT = 34;

/**
 * Pure fixed-row-height virtual window computation.
 * Activates automatically only when `rowCount > threshold` so smaller tables keep full DOM rendering.
 *
 * @param {{
 *   rowCount: number,
 *   scrollTop?: number,
 *   viewportHeight?: number,
 *   rowHeight?: number,
 *   overscan?: number,
 *   threshold?: number,
 * }} params
 * @returns {{
 *   virtualized: boolean,
 *   startIndex: number,
 *   endIndex: number,
 *   topSpacerPx: number,
 *   bottomSpacerPx: number,
 *   totalHeightPx: number,
 * }}
 */
export function computeVirtualWindow({
  rowCount = 0,
  scrollTop = 0,
  viewportHeight = 420,
  rowHeight = DEFAULT_ROW_HEIGHT,
  overscan = 8,
  threshold = DEFAULT_VIRTUAL_THRESHOLD,
} = {}) {
  const safeCount = Math.max(0, Number.isInteger(rowCount) ? rowCount : 0);
  const safeRowHeight = Number.isFinite(rowHeight) && rowHeight > 0 ? rowHeight : DEFAULT_ROW_HEIGHT;
  const totalHeightPx = safeCount * safeRowHeight;

  if (safeCount <= threshold) {
    return {
      virtualized: false,
      startIndex: 0,
      endIndex: safeCount,
      topSpacerPx: 0,
      bottomSpacerPx: 0,
      totalHeightPx,
    };
  }

  const safeViewport = Number.isFinite(viewportHeight) && viewportHeight > 0 ? viewportHeight : 420;
  const safeScroll = Number.isFinite(scrollTop) && scrollTop > 0 ? scrollTop : 0;
  const safeOverscan = Math.max(0, Number.isInteger(overscan) ? overscan : 8);

  const visibleCount = Math.max(1, Math.ceil(safeViewport / safeRowHeight));
  const rawStart = Math.floor(safeScroll / safeRowHeight);
  const startIndex = Math.max(0, Math.min(safeCount, rawStart - safeOverscan));
  const endIndex = Math.min(safeCount, rawStart + visibleCount + safeOverscan);

  return {
    virtualized: true,
    startIndex,
    endIndex,
    topSpacerPx: startIndex * safeRowHeight,
    bottomSpacerPx: Math.max(0, (safeCount - endIndex) * safeRowHeight),
    totalHeightPx,
  };
}

/**
 * Zero-dependency React hook for fixed-height row virtualization in high-station-count frame tables.
 * Automatically engages when `rowCount > threshold` (default 60) and supports programmatic `scrollToRow`.
 *
 * @param {{
 *   rowCount: number,
 *   rowHeight?: number,
 *   viewportHeight?: number,
 *   overscan?: number,
 *   threshold?: number,
 * }} options
 * @returns {{
 *   containerRef: React.RefObject<HTMLElement|null>,
 *   onScroll: (event: React.UIEvent<HTMLElement>) => void,
 *   scrollToRow: (index: number) => void,
 *   virtualized: boolean,
 *   startIndex: number,
 *   endIndex: number,
 *   topSpacerPx: number,
 *   bottomSpacerPx: number,
 *   totalHeightPx: number,
 * }}
 */
export function useVirtualRows({
  rowCount,
  rowHeight = DEFAULT_ROW_HEIGHT,
  viewportHeight = 420,
  overscan = 8,
  threshold = DEFAULT_VIRTUAL_THRESHOLD,
}) {
  const containerRef = useRef(null);
  const rafRef = useRef(0);
  const pendingScrollRef = useRef(0);
  const lastBucketRef = useRef(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [measuredHeight, setMeasuredHeight] = useState(viewportHeight);
  const isVirtualized = rowCount > threshold;

  useEffect(() => {
    if (!isVirtualized) return undefined;
    const el = containerRef.current;
    if (!el) return undefined;
    if (el.clientHeight > 0) setMeasuredHeight(el.clientHeight);
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver((entries) => {
      const h = entries[0]?.contentRect?.height;
      if (Number.isFinite(h) && h > 0) {
        setMeasuredHeight((prev) => (Math.abs(prev - h) > 2 ? h : prev));
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, [isVirtualized]);

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  const onScroll = useCallback((event) => {
    if (!isVirtualized) return;
    pendingScrollRef.current = event.currentTarget.scrollTop;
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      const next = pendingScrollRef.current;
      const bucket = Math.floor(Math.max(0, next) / Math.max(1, rowHeight));
      if (bucket !== lastBucketRef.current) {
        lastBucketRef.current = bucket;
        setScrollTop(next);
      }
    });
  }, [isVirtualized, rowHeight]);

  const scrollToRow = useCallback(
    (index) => {
      if (!Number.isInteger(index) || index < 0 || index >= rowCount) return;
      const targetTop = Math.max(0, index * rowHeight - measuredHeight * 0.35);
      setScrollTop(targetTop);
      if (containerRef.current) {
        containerRef.current.scrollTop = targetTop;
      }
    },
    [rowCount, rowHeight, measuredHeight],
  );

  const windowState = useMemo(
    () =>
      computeVirtualWindow({
        rowCount,
        scrollTop,
        viewportHeight: measuredHeight,
        rowHeight,
        overscan,
        threshold,
      }),
    [rowCount, scrollTop, measuredHeight, rowHeight, overscan, threshold],
  );

  return {
    containerRef,
    onScroll,
    scrollToRow,
    ...windowState,
  };
}
