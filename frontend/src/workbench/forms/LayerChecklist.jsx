import React from "react";
import {Checkbox} from "@/components/ui/checkbox";
import {Label} from "@/components/ui/label";
import {Hint} from "./SchemaForm";

/** Scale every enabled section by its effective thickness. @param {object} props */
export function LayerChecklist({layers, onChange, disabled, unit = "mm"}) {
  const widths = layers.map(layer => layer.enabled === false ? 0 : Math.max(0, layer.effective ?? layer.thickness ?? 0));
  const total = widths.reduce((sum, value) => sum + value, 0);
  return <div className="wb-layers">
    <div className="wb-section">{layers.map((layer, i) => widths[i] > 0 &&
      <Hint key={layer.id} text={[layer.label, widths[i], unit].join(" ")}>
        <span style={{width: widths[i] / total * 100 + "%", backgroundColor: layer.color}}/>
      </Hint>)}</div>
    {layers.map((layer, i) => <Label key={layer.id}><Checkbox checked={layer.enabled !== false}
      disabled={disabled || layer.required} onCheckedChange={enabled =>
        onChange(layers.map(item => item === layer ? {...item, enabled} : item))}/>
      {layer.label}<span>{widths[i]} {unit}</span></Label>)}
  </div>;
}
