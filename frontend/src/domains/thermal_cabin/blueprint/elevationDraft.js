/**
 * High-precision orthographic aviation drafting generator for `BlueprintViewport` side elevation.
 * Produces G1/G2 continuous fuselage OML contours matching real aircraft anatomy across all layout
 * classes (`jet`/`business_jet`, `airliner`/`narrowbody_airliner`/`regional_jet`, `widebody`,
 * and `canopy`/`single_canopy`), eliminating blunt cylinder + floating-cone nose seams while keeping
 * every frame station, bulkhead, wingbox, cargo bay, and window anchored linearly to IR coordinates.
 */

import {clamp} from "./geometry.js";
import {r2} from "./paths.js";

/** Normalize raw IR layout class into canonical drafting profile traits.
 * @param {object} ir
 * @returns {{isCanopy: boolean, isAirliner: boolean, isWidebody: boolean, isTTail: boolean, engineMount: string}} */
export function resolveDraftTraits(ir) {
  const rawClass = String(ir?.airframe_envelope?.layout_class ?? "jet").toLowerCase();
  const isCanopy = /canopy/.test(rawClass);
  const isWidebody = /widebody/.test(rawClass);
  const isAirliner = !isCanopy && (isWidebody || /airliner|narrowbody|regional/.test(rawClass));
  const tailCfg = String(ir?.empennage?.tail_config ?? ir?.airframe_envelope?.tail_config ?? "conventional").toLowerCase();
  const isTTail = tailCfg === "t-tail" && !isCanopy;
  const fallbackEngine = isCanopy ? "none" : isAirliner ? "underwing" : "aft-fuselage";
  const engineMount = String(ir?.airframe_envelope?.engine_mount ?? fallbackEngine).toLowerCase();
  return {isCanopy, isAirliner, isWidebody, isTTail, engineMount};
}

/** Pick a robust representative fuselage barrel height from IR stations (85th percentile).
 * @param {object[]} stations
 * @param {number} fallback
 * @returns {number} */
function representativeBarrelHeight(stations, fallback = 2.4) {
  const hs = stations.map(s => s.section_height_m).filter(h => Number.isFinite(h) && h > 0.2).sort((a, b) => a - b);
  if (!hs.length) return fallback;
  return hs[Math.min(hs.length - 1, Math.floor(hs.length * 0.85))];
}

/** Build the complete parametric drafting geometry bundle for `SideElevationSvg`.
 * @param {object} ir
 * @param {{W?: number, H?: number}} [viewport]
 * @returns {object} */
export function buildSideBlueprintDraft(ir, {W = 760, H = 264} = {}) {
  const traits = resolveDraftTraits(ir);
  const {isCanopy, isAirliner, isWidebody, isTTail, engineMount} = traits;
  const stations = ir.stations ?? [];
  const press = ir.airframe_envelope?.pressurized_span ?? {};
  const nose = ir.airframe_envelope?.nose_section ?? null;
  const tail = ir.airframe_envelope?.tail_section ?? null;
  const vtail = ir.empennage?.vertical_tail ?? null;
  const htail = ir.empennage?.horizontal_tail ?? null;

  const firstSt = stations[0] ?? {x_m: 0, z_center_m: 0, section_height_m: 2.2};
  const lastSt = stations.at(-1) ?? {x_m: 10, z_center_m: 0, section_height_m: 2.2};
  const pressStartX = Number.isFinite(press.start_x_m) ? press.start_x_m : firstSt.x_m;
  const pressEndX = Number.isFinite(press.end_x_m) ? press.end_x_m : lastSt.x_m;
  const diamM = representativeBarrelHeight(stations, ir.bounds?.diameter_m ?? 2.4);

  // Visual nose/tail lengths ensure smooth aircraft proportions while keeping station x_m strictly linear.
  const visNoseLenM = nose
    ? Math.max(nose.length_m || 0, diamM * (isCanopy ? 1.55 : isWidebody ? 1.24 : isAirliner ? 1.32 : 1.56))
    : 0;
  const visNoseStartX = nose ? Math.min(firstSt.x_m, pressStartX - visNoseLenM) : firstSt.x_m;

  const visTailLenM = tail
    ? Math.max(tail.length_m || 0, diamM * (isCanopy ? 1.9 : isWidebody ? 1.85 : isAirliner ? 1.8 : 1.86))
    : 0;
  const visTailEndX = tail ? Math.max(lastSt.x_m, pressEndX + visTailLenM) : lastSt.x_m;

  // Barrel crown and belly elevation in metres.
  const barrelTopZ = Math.max(...stations.map(s => s.z_center_m + s.section_height_m * 0.5), diamM * 0.5);
  const barrelBotZ = Math.min(...stations.map(s => s.z_center_m - s.section_height_m * 0.5), -diamM * 0.5);
  const vtailHeightM = vtail ? Math.max(vtail.height_m || vtail.span_m || 0, diamM * (isTTail ? 1.15 : isCanopy ? 0.95 : 1.22)) : 0;
  const zTopVis = barrelTopZ + (vtail ? vtailHeightM + (isTTail ? diamM * 0.14 : diamM * 0.08) : (isCanopy ? diamM * 0.36 : diamM * 0.12));
  const bellyDropM = diamM * (engineMount === "underwing" ? 0.42 : isCanopy ? 0.14 : 0.24);
  const zBotVis = barrelBotZ - bellyDropM;

  // Horizontal & vertical margins sized for non-overlapping bulkhead labels, segment titles, radome caption, and ruler.
  const padL = nose ? 68 : 38;
  const padR = tail || vtail ? 32 : 38;
  const padT = 50;
  const padB = 58;

  const spanX = Math.max(1e-3, visTailEndX - visNoseStartX);
  const spanZ = Math.max(1e-3, zTopVis - zBotVis);
  const drawW = W - padL - padR;
  const drawH = H - padT - padB;
  const scale = Math.min(drawW / spanX, drawH / spanZ);
  // Keep vertical thickness authentic and never balloon tiny fixtures.
  const ox = padL + (drawW - spanX * scale) * 0.5;
  const oz = padT + (drawH - spanZ * scale) * 0.52;

  const px = x => ox + (x - visNoseStartX) * scale;
  const pz = z => oz + (zTopVis - z) * scale;

  const xPress0 = px(pressStartX);
  const xPress1 = px(pressEndX);
  const pressPx = Math.max(12, xPress1 - xPress0);

  // Representative barrel top/bottom/mid in screen px (anchored smoothly to first/last stations).
  const firstTopY = pz(firstSt.z_center_m + firstSt.section_height_m * 0.5);
  const firstBotY = pz(firstSt.z_center_m - firstSt.section_height_m * 0.5);
  const lastTopY = pz(lastSt.z_center_m + lastSt.section_height_m * 0.5);
  const lastBotY = pz(lastSt.z_center_m - lastSt.section_height_m * 0.5);
  const barrelCrownY = pz(barrelTopZ);
  const barrelBellyY = pz(barrelBotZ);
  const midY = (barrelCrownY + barrelBellyY) * 0.5;
  const R = Math.max(10, (barrelBellyY - barrelCrownY) * 0.5);

  const noseTipX = px(visNoseStartX);
  const tailTipX = px(visTailEndX);
  const nosePx = Math.max(0, xPress0 - noseTipX);
  const tailPx = Math.max(0, tailTipX - xPress1);

  // Respect explicit upsweep_deg === 0 from IR (never swallow 0 with `||`).
  const upsweepDeg = Number.isFinite(tail?.upsweep_deg)
    ? clamp(tail.upsweep_deg, -8, 22)
    : (isCanopy ? 4.5 : isAirliner ? 12.2 : 13.0);
  const tanUp = Math.tan((upsweepDeg * Math.PI) / 180);
  const tailEndMidY = (lastTopY + lastBotY) * 0.5;
  const tailTipCenterY = tailEndMidY - tailPx * tanUp * 0.78;
  const apuHalfH = Math.max(2.6, R * (isCanopy ? 0.28 : 0.14));
  const tailTipUpperY = tailTipCenterY - apuHalfH;
  const tailTipLowerY = tailTipCenterY + apuHalfH;

  // Build smooth continuous barrel contour from real stations (upper fwd->aft, lower aft->fwd).
  const barrelUpperPts = stations.map(s => [px(s.x_m), pz(s.z_center_m + s.section_height_m * 0.5)]);
  const barrelLowerPts = stations.map(s => [px(s.x_m), pz(s.z_center_m - s.section_height_m * 0.5)]);

  // Build cockpit brow & windshield ramp anchors (used by BOTH OML and windshield glazing so they stay 100% flush).
  const noseStagY = (firstTopY + firstBotY) * 0.5 + R * (isCanopy ? 0.14 : 0.12);
  const wsBaseX = nose ? noseTipX + nosePx * (isWidebody ? 0.4 : isAirliner ? 0.42 : 0.44) : xPress0;
  const wsBaseY = barrelCrownY + R * (isWidebody ? 0.52 : isAirliner ? 0.48 : 0.46);
  const wsRise = Math.max(4, wsBaseY - barrelCrownY);
  // Stepped cockpit windshield ramp: 38–42° (tan 40° ≈ 0.839)
  const wsRun = nose && !isCanopy ? clamp(wsRise / 0.84, R * 0.36, Math.max(R * 0.36, nosePx * 0.36)) : 0;
  const wsTopX = wsBaseX + wsRun;
  const crownBlendX = Math.max(wsTopX + R * 0.38, xPress0 + Math.min(R * 0.32, pressPx * 0.08));

  // Choose where barrel upper/lower straight curves start so transition into nose & tail is G1/G2 smooth.
  const barrelJoinStart = nose ? Math.min(xPress0 + R * 0.38, xPress0 + pressPx * 0.15) : xPress0;
  const barrelJoinEnd = tail ? Math.max(xPress1 - R * 0.25, xPress1 - pressPx * 0.12) : xPress1;

  // Unified outer mold line (OML) path.
  const oml = [];
  if (isCanopy && nose) {
    const canopyStart = xPress0 + pressPx * 0.04;
    const canopyPeak = xPress0 + pressPx * 0.34;
    const canopyEnd = xPress0 + pressPx * 0.72;
    const canopyPeakY = barrelCrownY - R * 0.64;
    oml.push(`M ${r2(noseTipX)} ${r2(noseStagY)}`);
    oml.push(`C ${r2(noseTipX + nosePx * 0.28)} ${r2(noseStagY - R * 0.34)}, ${r2(xPress0 - nosePx * 0.22)} ${r2(firstTopY + R * 0.08)}, ${r2(canopyStart)} ${r2(firstTopY + R * 0.06)}`);
    oml.push(`C ${r2(canopyStart + (canopyPeak - canopyStart) * 0.36)} ${r2(canopyPeakY)}, ${r2(canopyPeak - (canopyPeak - canopyStart) * 0.28)} ${r2(canopyPeakY)}, ${r2(canopyPeak)} ${r2(canopyPeakY)}`);
    oml.push(`C ${r2(canopyPeak + (canopyEnd - canopyPeak) * 0.4)} ${r2(canopyPeakY)}, ${r2(canopyEnd - (canopyEnd - canopyPeak) * 0.24)} ${r2(barrelCrownY + R * 0.03)}, ${r2(canopyEnd)} ${r2(barrelCrownY)}`);
    for (const [bx, by] of barrelUpperPts) {
      if (bx > canopyEnd + 1 && bx <= barrelJoinEnd) oml.push(`L ${r2(bx)} ${r2(by)}`);
    }
  } else if (nose) {
    oml.push(`M ${r2(noseTipX)} ${r2(noseStagY)}`);
    // Rounded tangent-ogive/elliptic nose curve rising cleanly to windshield brow (no pointy beak)
    oml.push(`C ${r2(noseTipX)} ${r2(noseStagY - R * 0.56)}, ${r2(wsBaseX - nosePx * 0.24)} ${r2(wsBaseY + R * 0.06)}, ${r2(wsBaseX)} ${r2(wsBaseY)}`);
    // 38–42° stepped cockpit windshield ramp
    oml.push(`L ${r2(wsTopX)} ${r2(barrelCrownY + R * 0.04)}`);
    // Smooth G2 crown blend into cabin barrel top
    oml.push(`Q ${r2((wsTopX + crownBlendX) * 0.5)} ${r2(barrelCrownY)}, ${r2(Math.max(crownBlendX, barrelJoinStart))} ${r2(barrelCrownY)}`);
    for (const [bx, by] of barrelUpperPts) {
      if (bx > Math.max(crownBlendX, barrelJoinStart) + 1 && bx <= barrelJoinEnd) oml.push(`L ${r2(bx)} ${r2(by)}`);
    }
  } else {
    oml.push(`M ${r2(barrelUpperPts[0][0])} ${r2(barrelUpperPts[0][1])}`);
    for (let i = 1; i < barrelUpperPts.length; i++) {
      if (barrelUpperPts[i][0] <= barrelJoinEnd) oml.push(`L ${r2(barrelUpperPts[i][0])} ${r2(barrelUpperPts[i][1])}`);
    }
  }

  // Upper tailcone to APU tip.
  if (tail) {
    oml.push(`C ${r2(xPress1 + tailPx * 0.34)} ${r2(lastTopY)}, ${r2(tailTipX - tailPx * 0.22)} ${r2(tailTipUpperY - R * 0.04)}, ${r2(tailTipX)} ${r2(tailTipUpperY)}`);
    oml.push(`L ${r2(tailTipX)} ${r2(tailTipLowerY)}`);
    // Smooth 12–15° upswept aft belly tailcone back into lower barrel
    oml.push(`C ${r2(xPress1 + tailPx * 0.48)} ${r2(lastBotY - R * 0.24)}, ${r2(xPress1 + tailPx * 0.16)} ${r2(lastBotY)}, ${r2(barrelJoinEnd)} ${r2(lastBotY)}`);
  } else {
    const lastU = barrelUpperPts.at(-1);
    const lastL = barrelLowerPts.at(-1);
    oml.push(`L ${r2(lastU[0])} ${r2(lastU[1])}`);
    oml.push(`L ${r2(lastL[0])} ${r2(lastL[1])}`);
  }

  // Return along lower barrel contour.
  for (let i = barrelLowerPts.length - 1; i >= 0; i--) {
    const [bx, by] = barrelLowerPts[i];
    if (bx < barrelJoinEnd - 1 && bx >= barrelJoinStart) oml.push(`L ${r2(bx)} ${r2(by)}`);
  }

  if (nose) {
    oml.push(`C ${r2(xPress0 - nosePx * 0.38)} ${r2(firstBotY)}, ${r2(noseTipX)} ${r2(noseStagY + R * 0.68)}, ${r2(noseTipX)} ${r2(noseStagY)}`);
  } else {
    oml.push(`L ${r2(barrelLowerPts[0][0])} ${r2(barrelLowerPts[0][1])}`);
  }
  oml.push("Z");
  const omlPath = oml.join(" ");

  // Compact dielectric radome tip cut (flush with OML via clipPath!).
  const radomeCutFrac = isCanopy ? 0.28 : isAirliner ? 0.22 : 0.24;
  const radomeCutX = nose ? noseTipX + nosePx * radomeCutFrac : noseTipX;
  const radomeSeamPath = nose
    ? `M ${r2(radomeCutX + 2)} ${r2(barrelCrownY)} Q ${r2(radomeCutX - 5)} ${r2(midY + R * 0.08)}, ${r2(radomeCutX + 3)} ${r2(barrelBellyY)}`
    : "";

  // Subtle aft tailcone separation seam (flush with OML via clipPath).
  const tailConeCapX = tail ? xPress1 + tailPx * 0.74 : xPress1;

  // Cockpit multi-pane windshield glazing (strictly inside nose/crown contour).
  const windshieldPanes = [];
  let canopyDetail = null;
  if (isCanopy && nose) {
    const c0 = xPress0 + pressPx * 0.06;
    const cp = xPress0 + pressPx * 0.34;
    const c1 = xPress0 + pressPx * 0.68;
    const peakY = barrelCrownY - R * 0.54;
    const sillY = firstTopY + R * 0.52;
    const glass = [
      `M ${r2(c0)} ${r2(sillY)}`,
      `C ${r2(c0 + (cp - c0) * 0.34)} ${r2(peakY)}, ${r2(cp - (cp - c0) * 0.24)} ${r2(peakY)}, ${r2(cp)} ${r2(peakY)}`,
      `C ${r2(cp + (c1 - cp) * 0.38)} ${r2(peakY)}, ${r2(c1 - (c1 - cp) * 0.22)} ${r2(barrelCrownY + R * 0.08)}, ${r2(c1)} ${r2(sillY - R * 0.06)}`,
      `Q ${r2(cp)} ${r2(sillY + R * 0.1)}, ${r2(c0)} ${r2(sillY)}`,
      "Z",
    ].join(" ");
    const rib1X = c0 + (cp - c0) * 0.56;
    const rib2X = cp + (c1 - cp) * 0.44;
    const ribs = [
      `M ${r2(rib1X)} ${r2(peakY + R * 0.1)} L ${r2(rib1X + R * 0.16)} ${r2(sillY)}`,
      `M ${r2(rib2X)} ${r2(peakY + R * 0.05)} L ${r2(rib2X - R * 0.1)} ${r2(sillY)}`,
    ].join(" ");
    canopyDetail = {glass, ribs};
  } else if (nose) {
    // 2 crisp trapezoidal panes matching the stepped windshield brow + side cockpit window.
    const sillY = wsBaseY + R * 0.16;
    const topY = barrelCrownY + R * 0.12;
    const gap = clamp(R * 0.06, 1.3, 2.2);
    const p1BotL = wsBaseX + gap * 0.8;
    const p1TopL = wsTopX + gap * 0.3;
    const p1W = clamp(R * 0.42, 8, 16);
    const p2W = clamp(R * 0.54, 10, 21);

    const p1 = `M ${r2(p1BotL)} ${r2(sillY - R * 0.04)} L ${r2(p1TopL)} ${r2(topY)} L ${r2(p1TopL + p1W * 0.56)} ${r2(topY + 0.8)} L ${r2(p1BotL + p1W * 0.88)} ${r2(sillY)} Z`;
    const p2BotL = p1BotL + p1W * 0.88 + gap;
    const p2TopL = p1TopL + p1W * 0.56 + gap;
    const p2 = `M ${r2(p2BotL)} ${r2(sillY)} L ${r2(p2TopL)} ${r2(topY + 1.1)} L ${r2(p2TopL + p2W * 0.88)} ${r2(topY + R * 0.18)} L ${r2(p2BotL + p2W)} ${r2(sillY - R * 0.06)} Z`;

    windshieldPanes.push(
      {d: p1, glint: `M ${r2(p1TopL + 2)} ${r2(topY + 1.8)} L ${r2(p1BotL + p1W * 0.32)} ${r2(sillY - 2.2)}`},
      {d: p2, glint: `M ${r2(p2TopL + 2)} ${r2(topY + 2.4)} L ${r2(p2BotL + p2W * 0.25)} ${r2(sillY - 2.2)}`},
    );
  }

  // Entry & service doors (non-canopy).
  const doors = [];
  if (!isCanopy && pressPx > 80) {
    const doorW = clamp(R * 0.48, 10, 18);
    const doorH = clamp(R * 1.48, 24, 52);
    const doorY = barrelCrownY + R * 0.22;
    const doorRx = clamp(doorW * 0.32, 3.2, 5.8);
    const fwdX = xPress0 + clamp(R * 0.3, 6, 12);
    doors.push({x: fwdX, y: doorY, w: doorW, h: doorH, rx: doorRx, side: "fwd"});
    if (isAirliner && pressPx > 330) {
      doors.push({x: xPress1 - doorW - clamp(R * 0.28, 6, 12), y: doorY, w: doorW, h: doorH, rx: doorRx, side: "aft"});
    }
  }

  // Engine nacelle geometry anchored cleanly to aft fuselage (jets) or underwing (airliners).
  let nacelle = null;
  let aftEngineXMin = Infinity;
  if (engineMount === "aft-fuselage" && !isCanopy && pressPx > 80) {
    const len = clamp(R * 1.65, 36, 66);
    const h = clamp(R * 0.36, 9, 15);
    const ex = xPress1 - len * 0.28;
    const ey = barrelCrownY + R * 0.46;
    aftEngineXMin = ex - 6;
    nacelle = {
      mount: "aft-fuselage",
      x: ex,
      y: ey,
      len,
      h,
      pylon: `M ${r2(ex + len * 0.22)} ${r2(ey + h * 0.68)} L ${r2(ex + len * 0.34)} ${r2(midY + R * 0.16)} H ${r2(ex + len * 0.72)} L ${r2(ex + len * 0.68)} ${r2(ey + h * 0.64)} Z`,
      body: `M ${r2(ex)} ${r2(ey - h * 0.78)} C ${r2(ex + len * 0.22)} ${r2(ey - h * 1.04)}, ${r2(ex + len * 0.72)} ${r2(ey - h * 0.96)}, ${r2(ex + len)} ${r2(ey - h * 0.56)} L ${r2(ex + len)} ${r2(ey + h * 0.56)} C ${r2(ex + len * 0.72)} ${r2(ey + h * 0.96)}, ${r2(ex + len * 0.22)} ${r2(ey + h * 1.04)}, ${r2(ex)} ${r2(ey + h * 0.78)} Q ${r2(ex - h * 0.26)} ${r2(ey)}, ${r2(ex)} ${r2(ey - h * 0.78)} Z`,
      lip: `M ${r2(ex + len * 0.08)} ${r2(ey - h * 0.8)} V ${r2(ey + h * 0.8)}`,
      seam: `M ${r2(ex + len * 0.26)} ${r2(ey - h * 0.9)} V ${r2(ey + h * 0.9)} M ${r2(ex + len * 0.72)} ${r2(ey - h * 0.86)} V ${r2(ey + h * 0.86)}`,
      core: `M ${r2(ex + len)} ${r2(ey - h * 0.38)} L ${r2(ex + len + h * 0.85)} ${r2(ey)} L ${r2(ex + len)} ${r2(ey + h * 0.38)} Z`,
      intake: `M ${r2(ex)} ${r2(ey - h * 0.72)} Q ${r2(ex - h * 0.22)} ${r2(ey)}, ${r2(ex)} ${r2(ey + h * 0.72)}`,
    };
  } else if (engineMount === "underwing" && !isCanopy && pressPx > 100) {
    const wbAnchor = ir.wing_box
      ? (px(ir.wing_box.start_x_m) + px(ir.wing_box.end_x_m)) * 0.5
      : xPress0 + pressPx * 0.44;
    const len = clamp(R * 1.75, 28, 56);
    const h = clamp(R * 0.4, 8, 14);
    const ex = wbAnchor - len * 0.72;
    const ey = barrelBellyY + h * 0.65;
    nacelle = {
      mount: "underwing",
      x: ex,
      y: ey,
      len,
      h,
      pylon: `M ${r2(ex + len * 0.22)} ${r2(ey - h * 0.84)} L ${r2(ex + len * 0.42)} ${r2(barrelBellyY - R * 0.08)} H ${r2(ex + len * 0.84)} L ${r2(ex + len * 0.72)} ${r2(ey - h * 0.76)} Z`,
      body: `M ${r2(ex)} ${r2(ey - h * 0.78)} C ${r2(ex + len * 0.22)} ${r2(ey - h * 1.04)}, ${r2(ex + len * 0.7)} ${r2(ey - h * 0.96)}, ${r2(ex + len)} ${r2(ey - h * 0.58)} L ${r2(ex + len)} ${r2(ey + h * 0.56)} C ${r2(ex + len * 0.7)} ${r2(ey + h * 0.96)}, ${r2(ex + len * 0.22)} ${r2(ey + h * 1.04)}, ${r2(ex)} ${r2(ey + h * 0.78)} Q ${r2(ex - h * 0.26)} ${r2(ey)}, ${r2(ex)} ${r2(ey - h * 0.78)} Z`,
      lip: `M ${r2(ex + len * 0.08)} ${r2(ey - h * 0.8)} V ${r2(ey + h * 0.8)}`,
      seam: `M ${r2(ex + len * 0.24)} ${r2(ey - h * 0.9)} V ${r2(ey + h * 0.9)} M ${r2(ex + len * 0.74)} ${r2(ey - h * 0.84)} V ${r2(ey + h * 0.84)}`,
      core: `M ${r2(ex + len)} ${r2(ey - h * 0.38)} L ${r2(ex + len + h * 0.72)} ${r2(ey)} L ${r2(ex + len)} ${r2(ey + h * 0.38)} Z`,
      intake: `M ${r2(ex)} ${r2(ey - h * 0.72)} Q ${r2(ex - h * 0.22)} ${r2(ey)}, ${r2(ex)} ${r2(ey + h * 0.72)}`,
    };
  }

  // Belly wing-to-body fairing, swept supercritical wing + upturned winglet, and amber wingbox seat.
  const wb = ir.wing_box;
  const wbX0 = wb ? px(wb.start_x_m) : xPress0 + pressPx * 0.38;
  const wbX1 = wb ? px(wb.end_x_m) : xPress0 + pressPx * 0.62;
  const wbCx = (wbX0 + wbX1) * 0.5;
  const wbSpan = Math.max(R * 1.2, wbX1 - wbX0);
  const fairingPadL = clamp(wbSpan * 0.45, R * 0.8, 48);
  const fairingPadR = clamp(wbSpan * 0.4, R * 0.7, 42);
  const fairX0 = Math.max(xPress0 + R * 0.5, wbX0 - fairingPadL);
  const fairX1 = Math.min(xPress1 - R * 0.1, wbX1 + fairingPadR);
  const fairDrop = clamp(R * (isCanopy ? 0.16 : 0.24), 5, 11);
  const fairTopY = barrelBellyY - R * 0.32;
  const fairBotY = barrelBellyY + fairDrop;

  const wingFairing = !isCanopy ? {
    fairing: [
      `M ${r2(fairX0)} ${r2(barrelBellyY - R * 0.06)}`,
      `C ${r2(fairX0 + (wbX0 - fairX0) * 0.35)} ${r2(fairTopY - 1)}, ${r2(wbX0 - (wbX0 - fairX0) * 0.15)} ${r2(fairTopY)}, ${r2(wbX0)} ${r2(fairTopY)}`,
      `H ${r2(wbX1)}`,
      `C ${r2(wbX1 + (fairX1 - wbX1) * 0.28)} ${r2(fairTopY)}, ${r2(fairX1 - (fairX1 - wbX1) * 0.18)} ${r2(barrelBellyY - R * 0.14)}, ${r2(fairX1)} ${r2(barrelBellyY - R * 0.02)}`,
      `C ${r2(fairX1 - (fairX1 - wbX1) * 0.28)} ${r2(fairBotY)}, ${r2(wbX1 + (fairX1 - wbX1) * 0.1)} ${r2(fairBotY)}, ${r2(wbX1)} ${r2(fairBotY)}`,
      `H ${r2(wbX0)}`,
      `C ${r2(wbX0 - (wbX0 - fairX0) * 0.25)} ${r2(fairBotY)}, ${r2(fairX0 + (wbX0 - fairX0) * 0.18)} ${r2(barrelBellyY + fairDrop * 0.4)}, ${r2(fairX0)} ${r2(barrelBellyY - R * 0.06)}`,
      "Z",
    ].join(" "),
    // Sleek swept supercritical wing emerging from fairing with graceful tapered upturned winglet.
    wing: [
      `M ${r2(wbX0 + wbSpan * 0.02)} ${r2(fairTopY + fairDrop * 0.22)}`,
      `L ${r2(wbX1 + wbSpan * 0.16)} ${r2(fairTopY - R * 0.28)}`,
      // Upturned tapered winglet
      `L ${r2(wbX1 + wbSpan * 0.32)} ${r2(midY - R * 0.1)}`,
      `L ${r2(wbX1 + wbSpan * 0.39)} ${r2(midY - R * 0.1)}`,
      `L ${r2(wbX1 + wbSpan * 0.28)} ${r2(fairTopY + fairDrop * 0.2)}`,
      `Q ${r2(wbX1 + wbSpan * 0.12)} ${r2(fairTopY + fairDrop * 0.42)}, ${r2(wbX1 - wbSpan * 0.14)} ${r2(fairTopY + fairDrop * 0.38)}`,
      `L ${r2(wbX0 + wbSpan * 0.02)} ${r2(fairTopY + fairDrop * 0.22)}`,
      "Z",
    ].join(" "),
    flapLine: `M ${r2(wbX0 + wbSpan * 0.22)} ${r2(fairTopY + fairDrop * 0.18)} L ${r2(wbX1 + wbSpan * 0.16)} ${r2(fairTopY - R * 0.12)}`,
    wingletSeam: `M ${r2(wbX1 + wbSpan * 0.16)} ${r2(fairTopY - R * 0.28)} L ${r2(wbX1 + wbSpan * 0.28)} ${r2(fairTopY + fairDrop * 0.2)}`,
    labelX: nacelle?.mount === "underwing"
      ? Math.max(wbCx + 14, nacelle.x + nacelle.len + nacelle.h * 0.72 + 36)
      : wbCx,
    labelY: nacelle?.mount === "underwing"
      ? Math.max(fairBotY + 12, nacelle.y + nacelle.h + 2)
      : fairBotY + 11.5,
    boxX: wbX0,
    boxY: fairTopY + fairDrop * 0.28,
    boxW: Math.max(20, wbX1 - wbX0),
    boxH: Math.max(6.5, fairBotY - (fairTopY + fairDrop * 0.28) - 1),
  } : null;

  // Empennage: curved dorsal fin fillet + swept vertical stabilizer + rudder hinge + h-stab.
  let empennage = null;
  if (vtail || htail) {
    const finRootStartX = vtail
      ? clamp(px(vtail.root_le_x_m ?? pressEndX), xPress1 - tailPx * 0.28, xPress1 + tailPx * 0.25)
      : xPress1 - tailPx * 0.08;
    const dorsalStartX = Math.max(xPress0 + pressPx * 0.62, finRootStartX - R * (isCanopy ? 0.9 : 1.35));
    const finRootEndX = tail ? Math.min(tailTipX - tailPx * 0.08, xPress1 + tailPx * 0.92) : xPress1 + R * 0.5;
    const finTopY = vtail
      ? Math.max(18, Math.min(pz(vtail.tip_z_m), barrelCrownY - R * (isTTail ? 1.85 : isCanopy ? 1.55 : 2.0)))
      : barrelCrownY - R * 1.75;
    const finTipLeX = Math.min(W - 34, finRootEndX - Math.max(14, R * 0.35));
    const finTipTeX = Math.min(W - 14, finTipLeX + Math.max(22, R * 0.96));
    const finBaseY = lastTopY + R * 0.14;
    const finRearY = tailTipUpperY + R * 0.04;

    const finPath = vtail ? [
      `M ${r2(dorsalStartX)} ${r2(lastTopY + 1)}`,
      `Q ${r2(finRootStartX + (finTipLeX - finRootStartX) * 0.18)} ${r2(lastTopY - R * 0.08)}, ${r2(finRootStartX + (finTipLeX - finRootStartX) * 0.32)} ${r2(lastTopY - R * 0.48)}`,
      `L ${r2(finTipLeX)} ${r2(finTopY)}`,
      `L ${r2(finTipTeX)} ${r2(finTopY)}`,
      `L ${r2(finRootEndX)} ${r2(finRearY)}`,
      `L ${r2(dorsalStartX)} ${r2(finBaseY)}`,
      "Z",
    ].join(" ") : "";

    const rudderLine = vtail
      ? `M ${r2(finTipLeX + (finTipTeX - finTipLeX) * 0.72)} ${r2(finTopY)} L ${r2(finRootStartX + (finRootEndX - finRootStartX) * 0.8)} ${r2(finRearY - 1)}`
      : "";

    let hstabPath = "";
    let hstabBullet = "";
    if (htail) {
      if (isTTail && vtail) {
        const by = finTopY + 1;
        const bx0 = finTipLeX - R * 0.52;
        const bx1 = Math.min(W - 10, finTipTeX + R * 0.58);
        const bh = Math.max(3, R * 0.16);
        hstabBullet = `M ${r2(bx0)} ${r2(by)} Q ${r2((bx0 + bx1) * 0.5)} ${r2(by - bh)}, ${r2(bx1)} ${r2(by)} Q ${r2((bx0 + bx1) * 0.5)} ${r2(by + bh)}, ${r2(bx0)} ${r2(by)} Z`;
        hstabPath = `M ${r2(bx0 + 6)} ${r2(by - bh * 0.25)} L ${r2(Math.min(W - 6, bx1 + 8))} ${r2(by + bh * 0.35)} L ${r2(bx1 - 6)} ${r2(by + bh * 0.9)} L ${r2(bx0 + 10)} ${r2(by + bh * 0.3)} Z`;
      } else {
        const hx0 = tail ? xPress1 + tailPx * 0.22 : xPress1 - R * 0.3;
        const hy = tail ? tailTipCenterY - apuHalfH * 0.35 : tailEndMidY;
        const hx1 = Math.min(W - 8, (tail ? tailTipX : xPress1) + R * 0.65);
        hstabPath = [
          `M ${r2(hx0)} ${r2(hy)}`,
          `C ${r2(hx0 + (hx1 - hx0) * 0.25)} ${r2(hy - R * 0.22)}, ${r2(hx0 + (hx1 - hx0) * 0.65)} ${r2(hy - R * 0.18)}, ${r2(hx1)} ${r2(hy - R * 0.04)}`,
          `L ${r2(hx1 - 6)} ${r2(hy + R * 0.12)}`,
          `Q ${r2(hx0 + (hx1 - hx0) * 0.42)} ${r2(hy + R * 0.18)}, ${r2(hx0)} ${r2(hy)}`,
          "Z",
        ].join(" ");
      }
    }

    empennage = {
      finPath,
      rudderLine,
      hstabPath,
      hstabBullet,
      labelX: (finTipLeX + finTipTeX + finRootStartX + finRootEndX) * 0.25 + 6,
      labelY: (finTopY + lastTopY) * 0.5 + 3,
      showLabel: Boolean(vtail && lastTopY - finTopY >= 26),
    };
  }

  // Stadium cabin window layout (cleanly avoiding doors and aft nacelle, upper track above heat pills).
  const winBeltY = midY - R * 0.24;
  const winH = clamp(R * 0.26, 5.2, 10.5);
  const winW = clamp(winH * 0.62, 3.2, 5.8);
  const winGroups = [];
  const decorativeWindows = [];
  if (!isCanopy) {
    const fwdClearX = doors.length ? doors[0].x + doors[0].w + 7 : xPress0 + 10;
    const aftDoor = doors.find(d => d.side === "aft");
    const aftClearX = Math.min(
      aftDoor ? aftDoor.x - 7 : xPress1 - 8,
      nacelle?.mount === "aft-fuselage" ? aftEngineXMin : Infinity,
    );
    const cabinWins = (ir.windows ?? []).filter(w => w.kind === "cabin" || w.kind === "obs");
    const minPitch = winW + (isAirliner ? 3.2 : 4.2);

    for (const w of cabinWins) {
      const seg = ir.segments.find(s => s.id === w.segment_id);
      const sx1 = Math.max(seg ? px(seg.start_x_m) + 4 : fwdClearX, fwdClearX);
      const sx2 = Math.min(seg ? px(seg.end_x_m) - 4 : aftClearX, aftClearX);
      const avail = sx2 - sx1;
      if (avail < winW + 2) continue;
      const perSide = Math.max(1, Math.ceil((w.count || 0) / 2));
      const maxFit = Math.max(1, Math.floor(avail / minPitch));
      const drawCount = Math.min(perSide, maxFit);
      const pitch = avail / drawCount;
      const rects = Array.from({length: drawCount}, (_, i) => ({
        x: sx1 + (i + 0.5) * pitch - winW * 0.5,
        y: winBeltY - winH * 0.5,
        w: winW,
        h: winH,
        rx: winW * 0.48,
      }));
      winGroups.push({win: w, rects});
    }
    // When sparse/unmerged models omit glazing_conduction rows, render subtle non-interactive cabin belt windows
    // so jets & airliners always retain authentic blueprint proportions without fabricating pick IDs.
    if (!winGroups.length && aftClearX - fwdClearX >= 36) {
      const avail = aftClearX - fwdClearX;
      const pitchTarget = winW + (isAirliner ? 4.4 : 6.2);
      const count = Math.min(24, Math.max(3, Math.floor(avail / pitchTarget)));
      const pitch = avail / count;
      for (let i = 0; i < count; i++) {
        decorativeWindows.push({
          x: fwdClearX + (i + 0.5) * pitch - winW * 0.5,
          y: winBeltY - winH * 0.5,
          w: winW,
          h: winH,
          rx: winW * 0.48,
        });
      }
    }
  }

  return {
    W,
    H,
    traits,
    px,
    pz,
    xPress0,
    xPress1,
    pressPx,
    noseTipX,
    tailTipX,
    nosePx,
    tailPx,
    barrelCrownY,
    barrelBellyY,
    midY,
    R,
    lastTopY,
    lastBotY,
    tailTipUpperY,
    tailTipLowerY,
    omlPath,
    radomeCutX,
    radomeSeamPath,
    tailConeCapX,
    windshieldPanes,
    canopyDetail,
    doors,
    nacelle,
    wingFairing,
    empennage,
    winGroups,
    decorativeWindows,
    rulerLeftX: nose ? noseTipX : xPress0,
    rulerRightX: tail ? tailTipX : xPress1,
  };
}
