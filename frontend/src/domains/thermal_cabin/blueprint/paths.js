import {clamp} from "./geometry.js";

/** Round a number cleanly for compact, NaN-free SVG path output.
 * @param {number} n
 * @returns {string} */
export function r2(n) {
  if (!Number.isFinite(n)) return "0";
  const rounded = Math.round(n * 100) / 100;
  return rounded === 0 ? "0" : String(rounded);
}

/** Generate G1/G2 continuous outer mold line (OML) path for fuselage, radome,
 * 38–42° stepped cockpit windshield, and 12–15° upswept aft tailcone.
 * @param {object} layout
 * @returns {string} */
export function buildFuselageOML(layout) {
  const {airframe, cy, radius, top, bottom, start, end, noseTipX, tailTipX} = layout;
  const noseLen = Math.max(8, start - noseTipX);
  const tailLen = Math.max(10, tailTipX - end);

  if (airframe === "canopy") {
    const canopyStart = start + (end - start) * 0.04;
    const canopyPeak = start + (end - start) * 0.34;
    const canopyEnd = start + (end - start) * 0.72;
    const peakY = Math.max(layout.box.height * 0.14, top - radius * 0.62);
    const noseY = cy + radius * 0.16;
    const tailUpperY = cy - radius * 0.24;
    const tailLowerY = cy + radius * 0.32;
    return [
      `M ${r2(noseTipX)} ${r2(noseY)}`,
      `C ${r2(noseTipX + noseLen * 0.26)} ${r2(noseY - radius * 0.28)}, ${r2(start - noseLen * 0.28)} ${r2(top + radius * 0.1)}, ${r2(canopyStart)} ${r2(top + radius * 0.08)}`,
      `C ${r2(canopyStart + (canopyPeak - canopyStart) * 0.34)} ${r2(peakY)}, ${r2(canopyPeak - (canopyPeak - canopyStart) * 0.26)} ${r2(peakY)}, ${r2(canopyPeak)} ${r2(peakY)}`,
      `C ${r2(canopyPeak + (canopyEnd - canopyPeak) * 0.38)} ${r2(peakY)}, ${r2(canopyEnd - (canopyEnd - canopyPeak) * 0.24)} ${r2(top + radius * 0.02)}, ${r2(canopyEnd)} ${r2(top)}`,
      `L ${r2(end - tailLen * 0.06)} ${r2(top)}`,
      `L ${r2(tailTipX)} ${r2(tailUpperY)}`,
      `L ${r2(tailTipX)} ${r2(tailLowerY)}`,
      `C ${r2(end + tailLen * 0.45)} ${r2(bottom - radius * 0.18)}, ${r2(end + tailLen * 0.15)} ${r2(bottom)}, ${r2(end - radius * 0.4)} ${r2(bottom)}`,
      `H ${r2(start + radius * 0.6)}`,
      `C ${r2(start - noseLen * 0.35)} ${r2(bottom)}, ${r2(noseTipX + noseLen * 0.24)} ${r2(noseY + radius * 0.56)}, ${r2(noseTipX)} ${r2(noseY)}`,
      "Z",
    ].join(" ");
  }

  // Transport / business jet: sleek G1/G2 radome -> 40° stepped windshield -> barrel -> 13° upswept tailcone.
  const noseStagY = cy + radius * 0.16;
  const browBaseX = noseTipX + noseLen * 0.44;
  const browBaseY = top + radius * 0.56;
  // tan(40°) ≈ 0.839 → horizontal run for the stepped windshield ramp.
  const wsRise = browBaseY - top;
  const wsRun = clamp(wsRise / 0.84, radius * 0.38, noseLen * 0.46);
  const browTopX = browBaseX + wsRun;
  const barrelJoinX = Math.min(start + radius * 0.72, browTopX + radius * 0.62);

  // Upswept aft tailcone lower angle ~13° (tan ≈ 0.23).
  const tailTipUpperY = cy - radius * 0.36;
  const tailTipLowerY = cy - radius * 0.08;
  const tailJoinX = end - Math.min(radius * 0.5, (end - start) * 0.07);

  return [
    `M ${r2(noseTipX)} ${r2(noseStagY)}`,
    // Radome upper tangent curve
    `C ${r2(noseTipX)} ${r2(noseStagY - radius * 0.42)}, ${r2(browBaseX - noseLen * 0.2)} ${r2(browBaseY + radius * 0.02)}, ${r2(browBaseX)} ${r2(browBaseY)}`,
    // 38–42° stepped cockpit windshield ramp
    `L ${r2(browTopX)} ${r2(top + radius * 0.05)}`,
    // Smooth crown blend into constant barrel
    `Q ${r2(browTopX + radius * 0.2)} ${r2(top)}, ${r2(barrelJoinX)} ${r2(top)}`,
    `H ${r2(end - radius * 0.2)}`,
    // Aft dorsal spine tapering cleanly into APU tip
    `C ${r2(end + tailLen * 0.36)} ${r2(top)}, ${r2(tailTipX - tailLen * 0.2)} ${r2(tailTipUpperY - radius * 0.04)}, ${r2(tailTipX)} ${r2(tailTipUpperY)}`,
    `L ${r2(tailTipX)} ${r2(tailTipLowerY)}`,
    // 12–15° upswept aft lower belly tailcone
    `C ${r2(end + tailLen * 0.48)} ${r2(bottom - radius * 0.38)}, ${r2(end + tailLen * 0.16)} ${r2(bottom)}, ${r2(tailJoinX)} ${r2(bottom)}`,
    `H ${r2(start + radius * 0.45)}`,
    // Lower chin radome G2 curve returning to nose tip
    `C ${r2(start - noseLen * 0.42)} ${r2(bottom)}, ${r2(noseTipX)} ${r2(noseStagY + radius * 0.52)}, ${r2(noseTipX)} ${r2(noseStagY)}`,
    "Z",
  ].join(" ");
}

/** Build 3-pane slanted cockpit windshield matching the 38–42° ramp angle.
 * @param {object} layout
 * @returns {Array<{d: string, glint: string}>} */
export function buildWindshieldPanes(layout) {
  const {airframe, top, cy, radius, start, noseTipX} = layout;
  if (airframe === "canopy") return [];
  const noseLen = Math.max(8, start - noseTipX);
  const browBaseX = noseTipX + noseLen * 0.44;
  const browBaseY = top + radius * 0.56;
  const wsRise = browBaseY - top;
  const wsRun = clamp(wsRise / 0.84, radius * 0.38, noseLen * 0.46);
  const browTopX = browBaseX + wsRun;

  const h = Math.max(2.6, radius * 0.34);
  const sillY = Math.min(cy - radius * 0.08, browBaseY + radius * 0.04);
  const topY = top + radius * 0.14;
  const w1 = wsRun * 0.92;
  const p2 = clamp(radius * 0.4, 4.0, 11);
  const p3 = clamp(radius * 0.38, 3.6, 10);
  const gap = clamp(radius * 0.075, 0.75, 1.7);

  const pane1 = `M ${r2(browBaseX + gap * 0.4)} ${r2(sillY - h * 0.12)} L ${r2(browTopX + gap * 0.15)} ${r2(topY)} L ${r2(browTopX + w1 * 0.52)} ${r2(topY + 0.3)} L ${r2(browBaseX + w1 * 0.86)} ${r2(sillY - 0.1)} Z`;
  const pane2X = browBaseX + w1 * 0.86 + gap;
  const pane2TopX = browTopX + w1 * 0.52 + gap;
  const pane2 = `M ${r2(pane2X)} ${r2(sillY)} L ${r2(pane2TopX)} ${r2(topY + 0.35)} L ${r2(pane2TopX + p2)} ${r2(topY + 0.55)} L ${r2(pane2X + p2)} ${r2(sillY)} Z`;
  const pane3X = pane2X + p2 + gap;
  const pane3TopX = pane2TopX + p2 + gap;
  const pane3 = `M ${r2(pane3X)} ${r2(sillY)} L ${r2(pane3TopX)} ${r2(topY + 0.75)} L ${r2(pane3TopX + p3)} ${r2(topY + radius * 0.18)} L ${r2(pane3X + p3 * 0.76)} ${r2(sillY)} Z`;

  return [
    {d: pane1, glint: `M ${r2(browTopX + 1)} ${r2(topY + 1)} L ${r2(browBaseX + w1 * 0.5)} ${r2(sillY - 1)}`},
    {d: pane2, glint: `M ${r2(pane2TopX + 1)} ${r2(topY + 1)} L ${r2(pane2X + p2 * 0.45)} ${r2(sillY - 1)}`},
    {d: pane3, glint: `M ${r2(pane3TopX + 0.8)} ${r2(topY + 1.4)} L ${r2(pane3X + p3 * 0.4)} ${r2(sillY - 1)}`},
  ];
}

/** Build canopy glass frame ribs for single-canopy aircraft.
 * @param {object} layout
 * @returns {{glass: string, ribs: string}} */
export function buildCanopyDetail(layout) {
  const {cy, radius, top, start, end, box} = layout;
  const c0 = start + (end - start) * 0.06;
  const cp = start + (end - start) * 0.34;
  const c1 = start + (end - start) * 0.68;
  const peakY = Math.max(box.height * 0.155, top - radius * 0.56);
  const sillY = top + radius * 0.48;
  const glass = [
    `M ${r2(c0)} ${r2(sillY)}`,
    `C ${r2(c0 + (cp - c0) * 0.32)} ${r2(peakY)}, ${r2(cp - (cp - c0) * 0.24)} ${r2(peakY)}, ${r2(cp)} ${r2(peakY)}`,
    `C ${r2(cp + (c1 - cp) * 0.36)} ${r2(peakY)}, ${r2(c1 - (c1 - cp) * 0.22)} ${r2(top + radius * 0.05)}, ${r2(c1)} ${r2(sillY - radius * 0.08)}`,
    `Q ${r2(cp)} ${r2(sillY + radius * 0.1)}, ${r2(c0)} ${r2(sillY)}`,
    "Z",
  ].join(" ");
  const rib1X = c0 + (cp - c0) * 0.58;
  const rib2X = cp + (c1 - cp) * 0.46;
  const ribs = [
    `M ${r2(rib1X)} ${r2(peakY + radius * 0.12)} L ${r2(rib1X + radius * 0.18)} ${r2(sillY)}`,
    `M ${r2(rib2X)} ${r2(peakY + radius * 0.06)} L ${r2(rib2X - radius * 0.12)} ${r2(sillY)}`,
    `M ${r2(c0 + radius * 0.15)} ${r2(cy - radius * 0.16)} H ${r2(c1 - radius * 0.1)}`,
  ].join(" ");
  return {glass, ribs};
}

/** Build swept vertical stabilizer with curved dorsal fin fillet and matching horizontal tailplane.
 * @param {object} layout
 * @returns {{fin: string, rudderLine: string, hstab: string, bullet: string|null}} */
export function buildEmpennagePaths(layout) {
  const {tail, airframe, top, cy, radius, end, tailTipX, box} = layout;
  const tailLen = Math.max(10, tailTipX - end);
  const finRootStart = end - tailLen * (airframe === "canopy" ? 0.18 : 0.28);
  const dorsalStart = finRootStart - radius * (airframe === "canopy" ? 0.8 : 1.15);
  const finTipTopY = Math.max(3.5, top - radius * (tail === "t-tail" ? 1.55 : airframe === "canopy" ? 1.45 : 1.72));
  const finRootEnd = tailTipX - tailLen * 0.12;
  const finTipFront = tailTipX - tailLen * (tail === "t-tail" ? 0.22 : 0.18);
  const finTipRear = Math.min(box.width - 4, finTipFront + Math.max(6, radius * 0.72));
  const finBaseY = top + radius * 0.26;
  const finRearY = cy - radius * 0.22;

  // Dorsal fin fillet curves gracefully out of the aft upper spine into the swept leading edge.
  const fin = [
    `M ${r2(dorsalStart)} ${r2(top + 0.3)}`,
    `Q ${r2(finRootStart + tailLen * 0.08)} ${r2(top - radius * 0.12)}, ${r2(finRootStart + tailLen * 0.28)} ${r2(top - radius * 0.42)}`,
    `L ${r2(finTipFront)} ${r2(finTipTopY)}`,
    `L ${r2(finTipRear)} ${r2(finTipTopY)}`,
    `L ${r2(finRootEnd)} ${r2(finRearY)}`,
    `L ${r2(dorsalStart)} ${r2(finBaseY)}`,
    "Z",
  ].join(" ");

  const rudderTopX = finTipFront + (finTipRear - finTipFront) * 0.68;
  const rudderBotX = finRootStart + (finRootEnd - finRootStart) * 0.82;
  const rudderLine = `M ${r2(rudderTopX)} ${r2(finTipTopY)} L ${r2(rudderBotX)} ${r2(finRearY - radius * 0.06)}`;

  if (tail === "t-tail") {
    const bulletY = finTipTopY + 0.5;
    const hLen = Math.max(14, radius * 1.6);
    const hHalf = Math.max(1.8, radius * 0.17);
    const bx0 = finTipFront - hLen * 0.38;
    const bx1 = finTipRear + hLen * 0.22;
    const bullet = `M ${r2(bx0)} ${r2(bulletY)} Q ${r2((bx0 + bx1) / 2)} ${r2(bulletY - hHalf)}, ${r2(bx1)} ${r2(bulletY)} Q ${r2((bx0 + bx1) / 2)} ${r2(bulletY + hHalf)}, ${r2(bx0)} ${r2(bulletY)} Z`;
    const hstab = `M ${r2(bx0 + hLen * 0.12)} ${r2(bulletY - hHalf * 0.35)} L ${r2(bx1 + hLen * 0.16)} ${r2(bulletY + hHalf * 0.45)} L ${r2(bx1 - hLen * 0.08)} ${r2(bulletY + hHalf * 0.82)} L ${r2(bx0 + hLen * 0.28)} ${r2(bulletY + hHalf * 0.18)} Z`;
    return {fin, rudderLine, hstab, bullet};
  }

  // Conventional aft-fuselage horizontal stabilizer airfoil hint.
  const hx0 = end + tailLen * 0.12;
  const hy0 = cy - radius * 0.22;
  const hx1 = Math.min(box.width - 3, tailTipX + radius * 0.26);
  const hstab = [
    `M ${r2(hx0)} ${r2(hy0)}`,
    `C ${r2(hx0 + (hx1 - hx0) * 0.28)} ${r2(hy0 - radius * 0.24)}, ${r2(hx0 + (hx1 - hx0) * 0.65)} ${r2(hy0 - radius * 0.14)}, ${r2(hx1)} ${r2(hy0 + radius * 0.06)}`,
    `C ${r2(hx0 + (hx1 - hx0) * 0.65)} ${r2(hy0 + radius * 0.12)}, ${r2(hx0 + (hx1 - hx0) * 0.26)} ${r2(hy0 + radius * 0.1)}, ${r2(hx0)} ${r2(hy0)}`,
    "Z",
  ].join(" ");
  return {fin, rudderLine, hstab, bullet: null};
}

/** Build belly wing-to-body fairing, supercritical airfoil root section, and trailing wing hint.
 * @param {object} layout
 * @returns {{fairing: string, airfoil: string, wingHint: string}} */
export function buildWingFairingPaths(layout) {
  const {pressFront, pressAft, bottom, radius, airframe} = layout;
  const span = Math.max(24, pressAft - pressFront);
  const wingCenter = pressFront + span * (airframe === "canopy" ? 0.44 : 0.42);
  const fairingHalf = clamp(span * (airframe === "canopy" ? 0.22 : 0.19), radius * 1.15, span * 0.34);
  const fx0 = wingCenter - fairingHalf;
  const fx1 = wingCenter + fairingHalf;
  const drop = radius * (airframe === "canopy" ? 0.22 : 0.34);

  const fairing = [
    `M ${r2(fx0)} ${r2(bottom - radius * 0.12)}`,
    `C ${r2(fx0 + fairingHalf * 0.25)} ${r2(bottom + drop)}, ${r2(fx1 - fairingHalf * 0.28)} ${r2(bottom + drop * 1.05)}, ${r2(fx1)} ${r2(bottom - radius * 0.1)}`,
    `L ${r2(fx0)} ${r2(bottom - radius * 0.12)}`,
    "Z",
  ].join(" ");

  // Supercritical airfoil root cross-section inside the fairing (blunt LE, flat upper deck, aft reflex cusp).
  const chord = fairingHalf * 1.25;
  const ax0 = wingCenter - chord * 0.48;
  const ax1 = ax0 + chord;
  const ay = bottom + drop * 0.2;
  const tc = drop * 0.62;
  const airfoil = [
    `M ${r2(ax0)} ${r2(ay)}`,
    `C ${r2(ax0 + chord * 0.04)} ${r2(ay - tc * 0.85)}, ${r2(ax0 + chord * 0.32)} ${r2(ay - tc * 0.78)}, ${r2(ax0 + chord * 0.62)} ${r2(ay - tc * 0.54)}`,
    `C ${r2(ax0 + chord * 0.82)} ${r2(ay - tc * 0.34)}, ${r2(ax0 + chord * 0.94)} ${r2(ay - tc * 0.12)}, ${r2(ax1)} ${r2(ay + tc * 0.06)}`,
    `C ${r2(ax0 + chord * 0.85)} ${r2(ay + tc * 0.22)}, ${r2(ax0 + chord * 0.66)} ${r2(ay + tc * 0.52)}, ${r2(ax0 + chord * 0.36)} ${r2(ay + tc * 0.48)}`,
    `C ${r2(ax0 + chord * 0.12)} ${r2(ay + tc * 0.46)}, ${r2(ax0 + chord * 0.02)} ${r2(ay + tc * 0.32)}, ${r2(ax0)} ${r2(ay)}`,
    "Z",
  ].join(" ");

  // Projected swept supercritical wing + upturned winglet.
  const wingHint = airframe === "canopy"
    ? ""
    : `M ${r2(ax0 + chord * 0.48)} ${r2(ay - tc * 0.36)} L ${r2(ax1 + chord * 0.16)} ${r2(ay - tc * 0.62)} L ${r2(ax1 + chord * 0.46)} ${r2(ay - tc * 1.48)} L ${r2(ax1 + chord * 0.56)} ${r2(ay - tc * 1.46)} L ${r2(ax1 + chord * 0.34)} ${r2(ay - tc * 0.18)} L ${r2(ax0 + chord * 0.34)} ${r2(ay + tc * 0.24)}`;

  return {fairing, airfoil, wingHint};
}

/** Build turbofan nacelle + pylon paths according to geometric engine layout.
 * @param {object} layout
 * @returns {{nacelle: string, cowlSeam: string, nozzle: string, pylon: string}|null} */
export function buildEngineNacellePaths(layout) {
  const {engine, pressFront, pressAft, top, bottom, radius} = layout;
  if (engine === "none") return null;

  const span = Math.max(24, pressAft - pressFront);
  if (engine === "aft-fuselage") {
    const ex = pressAft - Math.max(radius * 0.55, span * 0.06);
    const ey = top + radius * 0.16;
    const len = clamp(radius * 1.65, 14, 34);
    const h = clamp(radius * 0.34, 3.0, 7.2);
    const nacelle = `M ${r2(ex)} ${r2(ey - h * 0.85)} C ${r2(ex + len * 0.25)} ${r2(ey - h * 1.1)}, ${r2(ex + len * 0.72)} ${r2(ey - h * 0.95)}, ${r2(ex + len)} ${r2(ey - h * 0.6)} V ${r2(ey + h * 0.6)} C ${r2(ex + len * 0.72)} ${r2(ey + h * 0.95)}, ${r2(ex + len * 0.25)} ${r2(ey + h * 1.1)}, ${r2(ex)} ${r2(ey + h * 0.85)} Q ${r2(ex - h * 0.32)} ${r2(ey)}, ${r2(ex)} ${r2(ey - h * 0.85)} Z`;
    const cowlSeam = `M ${r2(ex + len * 0.18)} ${r2(ey - h * 0.9)} V ${r2(ey + h * 0.9)} M ${r2(ex + len * 0.74)} ${r2(ey - h * 0.8)} V ${r2(ey + h * 0.8)}`;
    const nozzle = `M ${r2(ex + len)} ${r2(ey - h * 0.42)} L ${r2(ex + len + h * 0.85)} ${r2(ey)} L ${r2(ex + len)} ${r2(ey + h * 0.42)}`;
    const pylon = `M ${r2(ex + len * 0.25)} ${r2(ey + h * 0.88)} L ${r2(ex + len * 0.38)} ${r2(top + radius * 0.56)} H ${r2(ex + len * 0.72)} L ${r2(ex + len * 0.68)} ${r2(ey + h * 0.82)}`;
    return {nacelle, cowlSeam, nozzle, pylon};
  }

  // Underwing high-bypass turbofan nacelle positioned slightly forward of wing root.
  const ex = pressFront + span * 0.31;
  const ey = bottom + radius * 0.52;
  const len = clamp(radius * 1.55, 14, 34);
  const h = clamp(radius * 0.36, 3.2, 8.2);
  const nacelle = `M ${r2(ex)} ${r2(ey - h * 0.82)} C ${r2(ex + len * 0.28)} ${r2(ey - h * 1.12)}, ${r2(ex + len * 0.68)} ${r2(ey - h * 1.0)}, ${r2(ex + len)} ${r2(ey - h * 0.64)} V ${r2(ey + h * 0.56)} C ${r2(ex + len * 0.68)} ${r2(ey + h * 0.96)}, ${r2(ex + len * 0.28)} ${r2(ey + h * 1.08)}, ${r2(ex)} ${r2(ey + h * 0.82)} Q ${r2(ex - h * 0.35)} ${r2(ey)}, ${r2(ex)} ${r2(ey - h * 0.82)} Z`;
  const cowlSeam = `M ${r2(ex + len * 0.16)} ${r2(ey - h * 0.9)} V ${r2(ey + h * 0.9)} M ${r2(ex + len * 0.76)} ${r2(ey - h * 0.78)} V ${r2(ey + h * 0.72)}`;
  const nozzle = `M ${r2(ex + len)} ${r2(ey - h * 0.4)} L ${r2(ex + len + h * 0.75)} ${r2(ey)} L ${r2(ex + len)} ${r2(ey + h * 0.4)}`;
  const pylon = `M ${r2(ex + len * 0.22)} ${r2(ey - h * 0.88)} L ${r2(ex + len * 0.38)} ${r2(bottom - radius * 0.08)} H ${r2(ex + len * 0.78)} L ${r2(ex + len * 0.72)} ${r2(ey - h * 0.78)}`;
  return {nacelle, cowlSeam, nozzle, pylon};
}

/** Build a spherical dome pressure bulkhead path with 4/3 sagitta proportion.
 * @param {number} x
 * @param {number} top
 * @param {number} bottom
 * @param {1|-1} dir  -1 bulges forward (left), +1 bulges aft (right)
 * @returns {{dome: string, arc: string}} */
export function buildBulkheadDomePath(x, top, bottom, dir) {
  const cy = (top + bottom) / 2;
  const r = (bottom - top) / 2;
  // 4/3 sagitta rule scaled proportionally for crisp engineering dome curvature.
  const sag = Math.min(r * 0.48, (4 / 3) * r * 0.28) * dir;
  const cap = 2.2 * dir;
  const dome = `M ${r2(x)} ${r2(top)} H ${r2(x + cap)} Q ${r2(x + sag * 1.45)} ${r2(cy)}, ${r2(x + cap)} ${r2(bottom)} H ${r2(x)} Z`;
  const arc = `M ${r2(x)} ${r2(top)} Q ${r2(x + sag * 1.3)} ${r2(cy)}, ${r2(x)} ${r2(bottom)}`;
  return {dome, arc};
}

/** Build real-count stadium (racetrack) cabin windows with narrow-viewport anti-smudge decimation.
 * @param {object} layout
 * @returns {Array<{key: string, segmentId: string|null, totalPanes: number, rx: number, ry: number, cy: number, positions: number[]}>} */
export function buildCabinWindows(layout) {
  const {spans, spec, pressFront, pressAft, cy, radius, variant} = layout;
  const groups = [];
  const cabinWinCy = cy - radius * 0.16;
  const doorPad = clamp(radius * 0.58, 6.5, 16);

  for (const s of spans) {
    const panes = (s.windows ?? [])
      .filter(w => w.kind === "cabin")
      .reduce((sum, w) => sum + (w.count || 0), 0);
    if (panes > 0) {
      groups.push({key: s.id, segmentId: s.id, left: s.x1, right: s.x2, panes});
    }
  }
  const unbound = (spec.windows ?? []).filter(w => !w.segment_id && w.kind === "cabin");
  if (unbound.length) {
    groups.push({
      key: "unbound",
      segmentId: null,
      left: pressFront,
      right: pressAft,
      panes: unbound.reduce((sum, w) => sum + (w.count || 0), 0),
    });
  }

  const minPitch = variant === "detail" ? 5.2 : variant === "card" ? 3.5 : 2.7;
  const result = [];
  for (const g of groups) {
    const x1 = Math.max(g.left, pressFront + doorPad);
    const x2 = Math.min(g.right, pressAft - doorPad);
    const width = x2 - x1;
    if (width <= 2) continue;
    const perSide = Math.ceil(g.panes / 2);
    const maxFit = Math.max(1, Math.floor(width / minPitch));
    const count = Math.min(perSide, maxFit);
    if (count <= 0) continue;
    const pitch = width / count;
    const rx = clamp(pitch * 0.25, 0.9, variant === "detail" ? 2.5 : 1.7);
    const ry = clamp(rx * 1.48, 1.35, radius * 0.24);
    const positions = Array.from({length: count}, (_, i) => x1 + (i + 0.5) * pitch);
    result.push({
      key: g.key,
      segmentId: g.segmentId,
      totalPanes: g.panes,
      rx,
      ry,
      cy: cabinWinCy,
      positions,
    });
  }
  return result;
}
