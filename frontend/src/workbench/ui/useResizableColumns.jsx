import React, {useCallback, useEffect, useMemo, useRef, useState} from "react";
import "./table-resize.css";

/**
 * Safely read persisted column widths from localStorage (SSR- and privacy-mode safe).
 * @param {string|undefined} storageKey
 * @param {Array<{key: string, defaultWidth: number, minWidth?: number, maxWidth?: number}>} columns
 * @returns {Record<string, number>}
 */
export function loadColumnWidths(storageKey, columns) {
  const base = {};
  for (const col of columns) {
    base[col.key] = col.defaultWidth;
  }
  if (!storageKey || typeof window === "undefined") return base;
  try {
    const raw = window.localStorage?.getItem(storageKey);
    if (!raw) return base;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return base;
    for (const col of columns) {
      const saved = Number(parsed[col.key]);
      if (Number.isFinite(saved)) {
        const min = col.minWidth ?? 44;
        const max = col.maxWidth ?? 520;
        base[col.key] = Math.max(min, Math.min(max, Math.round(saved)));
      }
    }
  } catch {
    // Ignore storage read failures in restricted environments.
  }
  return base;
}

/**
 * Zero-rerender drag-to-resize column hook backed by `<colgroup><col>` DOM refs.
 * During pointer drag, only `col.style.width` is mutated at 60fps (zero React re-renders of table rows).
 * Final widths commit once on `pointerup` and optionally persist to `localStorage`.
 *
 * @param {{
 *   storageKey?: string,
 *   columns: Array<{key: string, defaultWidth: number, minWidth?: number, maxWidth?: number, fixed?: boolean}>,
 * }} options
 */
export function useResizableColumns({storageKey, columns}) {
  const colSpecs = useMemo(() => columns, [columns]);
  const [widths, setWidths] = useState(() => loadColumnWidths(storageKey, colSpecs));
  const colRefs = useRef(new Map());
  const widthsRef = useRef(widths);
  widthsRef.current = widths;

  // Keep widths map synced when dynamic columns appear (e.g. "更多列" toggle)
  useEffect(() => {
    setWidths((prev) => {
      let changed = false;
      const next = {...prev};
      for (const col of colSpecs) {
        if (!Number.isFinite(next[col.key])) {
          next[col.key] = col.defaultWidth;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [colSpecs]);

  const persist = useCallback(
    (nextWidths) => {
      if (!storageKey || typeof window === "undefined") return;
      try {
        window.localStorage?.setItem(storageKey, JSON.stringify(nextWidths));
      } catch {
        // Ignore quota / privacy errors.
      }
    },
    [storageKey],
  );

  const registerCol = useCallback((key) => (node) => {
    if (node) colRefs.current.set(key, node);
    else colRefs.current.delete(key);
  }, []);

  const resetColumn = useCallback(
    (key) => {
      const spec = colSpecs.find((c) => c.key === key);
      if (!spec) return;
      const colEl = colRefs.current.get(key);
      if (colEl) colEl.style.width = `${spec.defaultWidth}px`;
      setWidths((prev) => {
        if (prev[key] === spec.defaultWidth) return prev;
        const next = {...prev, [key]: spec.defaultWidth};
        persist(next);
        return next;
      });
    },
    [colSpecs, persist],
  );

  const startResize = useCallback(
    (key, event) => {
      const spec = colSpecs.find((c) => c.key === key);
      if (!spec || spec.fixed) return;
      event.preventDefault();
      event.stopPropagation();

      const colEl = colRefs.current.get(key);
      const startX = event.clientX;
      const startW = colEl?.getBoundingClientRect().width || widthsRef.current[key] || spec.defaultWidth;
      const minW = spec.minWidth ?? 44;
      const maxW = spec.maxWidth ?? 520;
      let latestW = Math.round(startW);

      const handleEl = event.currentTarget;
      handleEl.dataset.resizing = "true";
      document.body.classList.add("wb-col-resizing");

      const onMove = (moveEvent) => {
        const delta = moveEvent.clientX - startX;
        latestW = Math.max(minW, Math.min(maxW, Math.round(startW + delta)));
        if (colEl) {
          colEl.style.width = `${latestW}px`;
        }
      };

      const onUp = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        delete handleEl.dataset.resizing;
        document.body.classList.remove("wb-col-resizing");
        setWidths((prev) => {
          if (prev[key] === latestW) return prev;
          const next = {...prev, [key]: latestW};
          persist(next);
          return next;
        });
      };

      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [colSpecs, persist],
  );

  const renderColGroup = useCallback(
    (activeKeys) => {
      const visible = activeKeys
        ? activeKeys.map((k) => colSpecs.find((c) => c.key === k)).filter(Boolean)
        : colSpecs;
      return (
        <colgroup>
          {visible.map((col) => (
            <col
              key={col.key}
              ref={registerCol(col.key)}
              style={{width: `${widths[col.key] ?? col.defaultWidth}px`}}
            />
          ))}
        </colgroup>
      );
    },
    [colSpecs, registerCol, widths],
  );

  const renderResizeHandle = useCallback(
    (key, label = "") => {
      const spec = colSpecs.find((c) => c.key === key);
      if (!spec || spec.fixed) return null;
      return (
        <span
          role="separator"
          aria-orientation="vertical"
          aria-label={label ? `调整「${label}」列宽（双击重置）` : "调整列宽（双击重置）"}
          className="wb-col-resizer"
          data-col-resize={key}
          onPointerDown={(e) => startResize(key, e)}
          onDoubleClick={(e) => {
            e.preventDefault();
            e.stopPropagation();
            resetColumn(key);
          }}
        />
      );
    },
    [colSpecs, startResize, resetColumn],
  );

  return {widths, renderColGroup, renderResizeHandle, resetColumn};
}
