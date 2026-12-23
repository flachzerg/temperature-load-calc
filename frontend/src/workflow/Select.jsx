import React, {useEffect, useId, useLayoutEffect, useRef, useState} from "react";
import {createPortal} from "react-dom";
import {Check, ChevronDown} from "lucide-react";
import "./select.css";

/** Normalize string or object option descriptors into uniform entries. @param {Array} options */
function normalizeOptions(options) {
  return (options || []).map(item => {
    if (typeof item === "string") return {value: item, label: item};
    if (Array.isArray(item)) return {value: String(item[0]), label: String(item[1])};
    return {
      value: String(item.value ?? ""),
      label: String(item.label ?? item.value ?? ""),
      disabled: !!item.disabled,
      badge: item.badge,
      badgeTone: item.badgeTone,
    };
  });
}

/** Custom popover select styled to match the parameter export menu, never clipped by scroll panes. @param {object} props */
export function WorkflowSelect({
  value,
  options,
  onChange,
  disabled = false,
  placeholder = "请选择",
  className = "",
  align = "left",
  compact = false,
  "aria-label": ariaLabel,
  "data-testid": testId,
  "data-field": dataField,
  "data-param-id": dataParamId,
  "aria-invalid": ariaInvalid,
  title,
}) {
  const items = normalizeOptions(options);
  const current = items.find(item => item.value === String(value ?? ""));
  const [open, setOpen] = useState(false);
  const [focusedIndex, setFocusedIndex] = useState(-1);
  const [coords, setCoords] = useState(null);
  const triggerRef = useRef(null);
  const menuRef = useRef(null);
  const listId = useId();

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    /** Position the floating menu inside the viewport, flipping above when needed. */
    function place() {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      const menuHeight = Math.min(280, Math.max(40, items.length * 32 + 10));
      const minWidth = Math.max(rect.width, compact ? 96 : 136);
      const maxWidth = Math.min(360, window.innerWidth - 16);
      const width = Math.min(maxWidth, Math.max(minWidth, menuRef.current?.offsetWidth || minWidth));
      const spaceBelow = window.innerHeight - rect.bottom - 8;
      const flipUp = spaceBelow < menuHeight && rect.top > spaceBelow;
      let left = align === "right" ? rect.right - width : rect.left;
      left = Math.max(8, Math.min(left, window.innerWidth - width - 8));
      const top = flipUp ? Math.max(8, rect.top - Math.min(menuHeight, menuRef.current?.offsetHeight || menuHeight) - 5)
        : Math.min(window.innerHeight - 44, rect.bottom + 5);
      setCoords({top, left, minWidth, maxHeight: Math.max(120, Math.min(280, flipUp ? rect.top - 14 : spaceBelow))});
    }
    place();
    const frame = requestAnimationFrame(place);
    window.addEventListener("resize", place);
    window.addEventListener("scroll", place, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("resize", place);
      window.removeEventListener("scroll", place, true);
    };
  }, [open, items.length, align, compact]);

  useEffect(() => {
    if (!open) return;
    /** Dismiss on outside pointer presses without blocking clicks elsewhere. @param {PointerEvent} event */
    function onPointerDown(event) {
      if (triggerRef.current?.contains(event.target) || menuRef.current?.contains(event.target)) return;
      setOpen(false);
    }
    /** Close on Escape from anywhere in the window. @param {KeyboardEvent} event */
    function onKeyDown(event) {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }
    }
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  /** Move keyboard focus to the next enabled option. @param {number} step */
  function moveFocus(step) {
    if (!items.length) return;
    let index = focusedIndex;
    for (let i = 0; i < items.length; i++) {
      index = (index + step + items.length) % items.length;
      if (!items[index].disabled) {
        setFocusedIndex(index);
        return;
      }
    }
  }

  /** Commit a selection and return focus cleanly to the trigger. @param {object} item */
  function selectItem(item) {
    if (!item || item.disabled) return;
    setOpen(false);
    if (item.value !== String(value ?? "")) onChange?.(item.value);
    triggerRef.current?.focus();
  }

  /** Toggle open state and seed the keyboard highlight on the active entry. */
  function toggle() {
    if (disabled) return;
    setOpen(prev => {
      const next = !prev;
      if (next) {
        const active = items.findIndex(item => item.value === String(value ?? "") && !item.disabled);
        setFocusedIndex(active >= 0 ? active : items.findIndex(item => !item.disabled));
      }
      return next;
    });
  }

  /** Handle combobox keyboard interactions on the trigger. @param {React.KeyboardEvent} event */
  function handleKeyDown(event) {
    if (disabled) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        toggle();
      } else {
        moveFocus(event.key === "ArrowDown" ? 1 : -1);
      }
    } else if (event.key === "Home" && open) {
      event.preventDefault();
      setFocusedIndex(items.findIndex(item => !item.disabled));
    } else if (event.key === "End" && open) {
      event.preventDefault();
      for (let i = items.length - 1; i >= 0; i--) {
        if (!items[i].disabled) { setFocusedIndex(i); break; }
      }
    } else if ((event.key === "Enter" || event.key === " ") && open && focusedIndex >= 0) {
      event.preventDefault();
      selectItem(items[focusedIndex]);
    }
  }

  return <>
    <button
      ref={triggerRef}
      type="button"
      role="combobox"
      aria-controls={listId}
      aria-expanded={open}
      aria-haspopup="listbox"
      aria-label={ariaLabel}
      aria-invalid={ariaInvalid}
      data-testid={testId}
      data-field={dataField}
      data-param-id={dataParamId}
      data-value={String(value ?? "")}
      data-open={open || undefined}
      title={title || current?.label || placeholder}
      disabled={disabled}
      className={`wf-select ${compact ? "is-compact" : ""} ${className}`.trim()}
      onClick={toggle}
      onKeyDown={handleKeyDown}
    >
      <span className="wf-select-label">{current?.label ?? placeholder}</span>
      {current?.badge != null && <span className={`wf-count-badge ${current.badgeTone ? "is-" + current.badgeTone : ""}`}>{current.badge}</span>}
      <ChevronDown size={compact ? 12 : 14} className="wf-select-chevron" aria-hidden="true"/>
    </button>
    {open && coords && createPortal(
      <div
        ref={menuRef}
        id={listId}
        role="listbox"
        aria-label={ariaLabel || "选项列表"}
        className="wf-select-menu"
        style={{top: coords.top, left: coords.left, minWidth: coords.minWidth, maxHeight: coords.maxHeight}}
      >
        {items.map((item, index) => {
          const selected = item.value === String(value ?? "");
          return <button
            key={item.value + ":" + index}
            type="button"
            role="option"
            aria-selected={selected}
            data-option-value={item.value}
            data-focused={focusedIndex === index || undefined}
            disabled={item.disabled}
            className="wf-select-option"
            onMouseEnter={() => setFocusedIndex(index)}
            onClick={() => selectItem(item)}
          >
            <span className="wf-select-option-text">{item.label}</span>
            {item.badge != null && <span className={`wf-count-badge ${item.badgeTone ? "is-" + item.badgeTone : ""}`}>{item.badge}</span>}
            <span className="wf-select-check" aria-hidden="true">{selected && <Check size={13} strokeWidth={2.4}/>}</span>
          </button>;
        })}
      </div>,
      triggerRef.current?.closest?.("dialog[open]") || document.body
    )}
  </>;
}
