/** Verify TNO CAD Production-Line Rail static invariants, isolation & multi-domain behavior. */

import assert from "node:assert/strict";
import {readdirSync, readFileSync, statSync} from "node:fs";
import {join, resolve} from "node:path";
import {fileURLToPath} from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));

/** Recursively collect source files under a directory. @param {string} dir */
function walk(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.(jsx?|tsx?|css)$/.test(name)) out.push(full);
  }
  return out;
}

const productionDir = resolve(root, "frontend/src/workbench/production");
const thermalProdDir = resolve(root, "frontend/src/domains/thermal_cabin/production");
const hoverCardFile = resolve(root, "frontend/src/components/ui/hover-card.tsx");

const genericFiles = walk(productionDir);
const thermalFiles = walk(thermalProdDir);
const allFiles = [...genericFiles, ...thermalFiles, hoverCardFile];

assert.ok(genericFiles.length >= 8, "generic production rail modules exist");
assert.ok(thermalFiles.length >= 1, "thermal production line plugin exists");

for (const file of allFiles) {
  const text = readFileSync(file, "utf8");
  assert.equal(text.includes("\u00b7"), false, `U+00B7 middle dot forbidden in ${file}`);
  assert.equal(/<select[\s>]/i.test(text), false, `native <select> forbidden in ${file}`);
  assert.equal(/<input[^>]+type=["']checkbox["']/i.test(text), false, `native checkbox forbidden in ${file}`);
  assert.equal(/◆ 非默认|固定方法|交接默认值|关联高亮/.test(text), false, `AI kicker text forbidden in ${file}`);
}

// Anti-overfitting & cross-domain isolation scan on generic workbench/production/
for (const file of genericFiles) {
  const text = readFileSync(file, "utf8");
  assert.equal(/驾驶舱|客舱|座舱|机身|隔框|airliner-78|thermal_cabin|handoff_20261220/i.test(text), false,
    `domain-specific cabin or aircraft term leaked into generic workbench file ${file}`);
}

// Verify thermal_cabin plugin has zero hardcoded preset IDs
for (const file of thermalFiles) {
  const text = readFileSync(file, "utf8");
  assert.equal(/preset:airliner-78|example-3-1|regional-4-zone/i.test(text), false,
    `hardcoded preset ID forbidden in ${file}`);
}

// Verify HoverCard uses installed radix-ui primitive
const hoverSrc = readFileSync(hoverCardFile, "utf8");
assert.match(hoverSrc, /from\s+"radix-ui"/);
assert.match(hoverSrc, /HoverCardContent/);

console.log(`production_rail.mjs passed (${allFiles.length} files scanned: zero native controls, zero U+00B7, zero domain leakage).`);
