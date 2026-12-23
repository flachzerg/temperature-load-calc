import React, {useState} from "react";
import {Minus, Plus} from "lucide-react";
import {Button} from "@/components/ui/button";

/** Commit a single bounded edit per click and retain the local multiplier. @param {object} props */
export function TnoStepControl({value, unit = "", step = 1, multipliers = [1, 5], min = -Infinity, max = Infinity,
  precision = 1, disabled = false, label, onChange, testId}) {
  const [selected, setSelected] = useState(multipliers[0]);
  const mult = multipliers.includes(selected) ? selected : multipliers[0] ?? 1;
  const digits = Math.min(100, Math.max(0, Math.trunc(precision) || 0));
  const unavailable = disabled || !Number.isFinite(value) || !(step > 0) || min > max;

  /** Round arithmetic noise and clamp only along the travel direction so valid out-of-range inputs never reverse. @param {number} direction */
  function nextValue(direction) {
    if (direction > 0 && value >= max) return undefined;
    if (direction < 0 && value <= min) return undefined;
    const raw = Number((value + direction * step * mult).toFixed(Math.max(digits, 4)));
    return direction > 0 ? Math.min(max, raw) : Math.max(min, raw);
  }

  /** Keep button events local even inside a clickable blueprint. @param {number} direction @param {React.ElementType} Icon */
  function action(direction, Icon) {
    const next = unavailable ? undefined : nextValue(direction);
    return <Button type="button" variant="ghost" size="icon-xs" data-tno-step={direction < 0 ? "dec" : "inc"}
      aria-label={(direction < 0 ? "减少" : "增加") + (label ?? "")}
      disabled={!Number.isFinite(next) || next === value}
      onClick={event => { event.stopPropagation(); onChange?.(next); }}><Icon/></Button>;
  }

  return <div className="tno-step" role="group" aria-label={label} data-testid={testId}>
    <div className="tno-step-readout">
      {action(-1, Minus)}
      <span data-tno-value="" aria-live="polite">{Number.isFinite(value) ? value.toFixed(digits) : "—"}
        {unit && <small> {unit}</small>}</span>
      {action(1, Plus)}
    </div>
    {multipliers.length > 0 && <div className="tno-multipliers">
      {multipliers.map(m => <Button type="button" size="xs" variant="ghost" key={m}
        data-tno-mult={m} aria-pressed={mult === m} disabled={disabled}
        onClick={event => { event.stopPropagation(); setSelected(m); }}>×{m}</Button>)}
    </div>}
  </div>;
}
