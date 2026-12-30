import React from "react";
import {ArrowDown, ArrowUp, ArrowUpDown} from "lucide-react";
import {Button} from "@/design-system/index.js";
import {AppTooltip} from "../workbench/ui/AppTooltip";
import "./table-sort.css";

/** Compare two cell values consistently, always placing missing values last regardless of direction.
 * @param {unknown} left @param {unknown} right */
export function compareSortValues(left, right) {
  const missingLeft = left === null || left === undefined || left === "" || (typeof left === "number" && Number.isNaN(left));
  const missingRight = right === null || right === undefined || right === "" || (typeof right === "number" && Number.isNaN(right));
  if (missingLeft && missingRight) return 0;
  if (missingLeft || missingRight) return null;
  if (typeof left === "number" && typeof right === "number") return left - right;
  if (typeof left === "boolean" && typeof right === "boolean") return Number(left) - Number(right);
  return String(left).localeCompare(String(right), "zh-CN", {numeric: true, sensitivity: "base"});
}

/** Cycle one single-column sort state: asc (1) -> desc (-1) -> reset (null).
 * @param {{key: string, direction: 1 | -1} | null} current @param {string} key */
export function nextSingleSort(current, key) {
  if (!current || current.key !== key) return {key, direction: 1};
  if (current.direction === 1) return {key, direction: -1};
  return null;
}

/** Cycle a multi-column sort list (Shift-click appends; 3rd click on a key clears it).
 * @param {Array<{key: string, direction: 1 | -1}>} current @param {string} key @param {boolean} [multiple] */
export function nextMultiSort(current, key, multiple = false) {
  const existing = current.find(item => item.key === key);
  if (!multiple) {
    if (!existing || current.length > 1) return [{key, direction: 1}];
    if (existing.direction === 1) return [{key, direction: -1}];
    return [];
  }
  if (!existing) return [...current, {key, direction: 1}];
  if (existing.direction === 1) return current.map(item => item.key === key ? {key, direction: -1} : item);
  return current.filter(item => item.key !== key);
}

/** Return a stably sorted shallow copy of rows without mutating the source array.
 * @template T
 * @param {T[]} rows
 * @param {{key: string, direction: 1 | -1} | Array<{key: string, direction: 1 | -1}> | null | undefined} sortSpec
 * @param {Record<string, (row: T) => unknown> | ((row: T, key: string) => unknown)} accessor */
export function sortRows(rows, sortSpec, accessor) {
  const specs = !sortSpec ? [] : Array.isArray(sortSpec) ? sortSpec : [sortSpec];
  if (!specs.length || rows.length <= 1) return rows;
  const read = typeof accessor === "function"
    ? accessor
    : (row, key) => (accessor?.[key] ? accessor[key](row) : row?.[key]);
  return rows.map((row, index) => ({row, index})).sort((a, b) => {
    for (const {key, direction} of specs) {
      const left = read(a.row, key);
      const right = read(b.row, key);
      const cmp = compareSortValues(left, right);
      if (cmp === null) {
        const missingLeft = left === null || left === undefined || left === "" || (typeof left === "number" && Number.isNaN(left));
        return missingLeft ? 1 : -1;
      }
      if (cmp !== 0) return cmp * direction;
    }
    return a.index - b.index;
  }).map(entry => entry.row);
}

/** Render the active direction arrow or subtle idle bidirectional chevron. @param {object} props */
export function SortIcon({direction, size = 12}) {
  if (direction === 1) return <ArrowUp size={size} className="wf-sort-icon is-active" aria-hidden="true"/>;
  if (direction === -1) return <ArrowDown size={size} className="wf-sort-icon is-active" aria-hidden="true"/>;
  return <ArrowUpDown size={size} className="wf-sort-icon" aria-hidden="true"/>;
}

/** Accessible column header sort button shared across all workbench tables. @param {object} props */
export function SortButton({direction, order, align = "left", title, tooltip, className = "", onClick, children, ...rest}) {
  const tip = tooltip ?? title ?? (direction === 1 ? "当前升序，点击切换降序" : direction === -1 ? "当前降序，点击恢复默认顺序" : "点击按此列升序排序");
  return <AppTooltip label={tip} side="top">
    <Button variant="ghost" size="xs" type="button" className={`wf-sort-btn is-${align} ${direction ? "is-sorted" : ""} ${className}`}
      onClick={onClick} {...rest}>
      <span className="wf-sort-label">{children}</span>
      <SortIcon direction={direction}/>
      {order > 0 && <span className="wf-sort-order">{order}</span>}
    </Button>
  </AppTooltip>;
}

/** Map a numeric direction (1 | -1 | undefined) to valid ARIA aria-sort values. @param {number|undefined} direction */
export function ariaSort(direction) {
  return direction === 1 ? "ascending" : direction === -1 ? "descending" : "none";
}
