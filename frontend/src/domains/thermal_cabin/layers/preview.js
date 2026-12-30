/** Identify automatic air layers. @param {object} layer */
export function automatic(layer) {
  return layer.kind === "air_gap" && ["derived","residual"].includes(layer.thickness_mode);
}

/** Resolve wall dimensions on the client in solver order, retaining physical placement of automatic gaps. @param {object} stack @param {number} finHeight */
export function previewStack(stack, finHeight = 0) {
  const clearance = stack.net_clearance_m ?? stack.H ?? stack.H_m ?? 0;
  const enabled = (stack.layers ?? []).filter(layer => stack.enabled !== false && layer.enabled !== false);
  const autos = enabled.filter(automatic);
  let fixed = 0;
  const layers = enabled.map(layer => {
    const consumes_clearance = layer.kind !== "equivalent_resistance";
    const soft = consumes_clearance && layer.thickness_mode === "compressible";
    const nominal = layer.thickness_m ?? 0;
    const effective = layer === autos[0] || soft ? 0 :
      layer.kind === "fin" && layer.thickness_mode === "derived" ? Math.max(0,finHeight) : nominal;
    if (consumes_clearance) fixed += effective;
    return {...layer, nominal, effective, soft, consumes_clearance};
  });
  let residual = clearance - fixed, nominal = 0, effective = 0, compression = 0;
  for (const layer of layers) {
    if (layer.soft) {
      layer.effective = Math.min(layer.nominal, Math.max(0,residual));
      compression += layer.nominal - layer.effective;
      residual -= layer.effective;
    }
    if ((layer.kind ?? "solid") === "solid" && (layer.soft || layer.metadata?.compressible ||
        /insulation|绝热|隔热/i.test(layer.name ?? ""))) {
      nominal += layer.nominal;
      effective += layer.effective;
    }
  }
  if (Math.abs(residual) <= 1e-12) residual = 0;
  if (autos.length && residual > 0) {
    layers[enabled.indexOf(autos[0])].effective = residual;
    residual = 0;
  }
  let used = 0, extent = clearance;
  for (const layer of layers) {
    layer.start = used;
    if (!layer.consumes_clearance) continue;
    extent = Math.max(extent, used + (layer.soft ? layer.nominal : layer.effective));
    used += layer.effective;
  }
  const gaps = layers.filter(layer => layer.kind === "air_gap" && layer.effective > 0);
  const conflict = autos.length > 1 ? "只能启用一个自动气隙" : residual < 0 ? "固定层总厚超出壁板腔深" :
    residual > 0 ? "剩余腔深未分配" : "";
  return {layers, gaps, clearance, residual, nominal, effective, extent, used, conflict, compression,
    ratio: nominal ? compression / nominal : 0};
}
