/** Exercise the local workbench in headless Chrome and capture verified desktop/mobile views. */

import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {delimiter, dirname, resolve} from "node:path";
import {setTimeout} from "node:timers/promises";
import {fileURLToPath} from "node:url";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (args.includes('--help')) {
  console.log('Usage: node scripts/check_web.mjs [--url http://127.0.0.1:PORT/]');
  console.log('Set CHROME_PATH to override the default local Chromium executable. Build the frontend first.');
  process.exit(0);
}
if (args.length && (args.length !== 2 || args[0] !== '--url')) {
  throw new Error('Use --url with a local workbench URL or omit it to start the CLI server.');
}
const urlOverride = args[1];
const browserNames = process.platform === "win32"
  ? ["chrome.exe", "msedge.exe", "chromium.exe"]
  : ["google-chrome", "chromium", "chromium-browser", "microsoft-edge"];
const pathBrowsers = (process.env.PATH || "")
  .split(delimiter)
  .filter(Boolean)
  .flatMap((directory) => browserNames.map((name) => resolve(directory, name)));
const chromiumPath = process.env.CHROME_PATH || [
  process.env.ProgramFiles && resolve(process.env.ProgramFiles, 'Google/Chrome/Application/chrome.exe'),
  process.env['ProgramFiles(x86)'] && resolve(process.env['ProgramFiles(x86)'], 'Microsoft/Edge/Application/msedge.exe'),
  ...pathBrowsers,
].find((candidate) => candidate && existsSync(candidate));
if (!chromiumPath) throw new Error("Set CHROME_PATH to an installed Chromium browser.");
mkdirSync(resolve(repository, 'tmp'), {recursive: true});
const scratch = mkdtempSync(resolve(repository, 'tmp', 'browser-'));
const downloadDir = resolve(scratch, 'downloads');
mkdirSync(downloadDir);
const browser = spawn(chromiumPath, [
  '--headless=new', '--remote-debugging-port=0', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--window-size=1480,970', '--user-data-dir=' + scratch, 'about:blank',
], {windowsHide: true, stdio: 'ignore'});
const serverArgs = ['-m', 'temperature_load', 'serve', '--port', '0', '--no-browser'];
const projectPython = resolve(repository, '.venv', process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python');
const server = urlOverride ? null : spawn(
  existsSync(projectPython) ? projectPython : 'uv',
  existsSync(projectPython) ? serverArgs : ['run', '--no-sync', 'python', ...serverArgs],
  {cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe']},
);
let serverUrl = urlOverride;
let serverError = "";
server?.stdout.on("data", (chunk) => {
  serverUrl = String(chunk).match(/http:\/\/127\.0\.0\.1:\d+\//)?.[0] || serverUrl;
});
server?.stderr.on("data", (chunk) => { serverError += chunk; });

/**
 * Wait for a condition and retain its identity in the error.
 * @template T
 * @param {() => T | Promise<T>} action The condition evaluated repeatedly.
 * @param {string} description The invariant in timeout diagnostics.
 * @param {number} [timeout] Timeout in milliseconds.
 * @returns {Promise<T>} The first truthy result.
 */
async function eventually(action, description, timeout = 12000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    const value = await action();
    if (value) return value;
    await setTimeout(100);
  }
  throw new Error("Timed out: " + description);
}

/**
 * Connect to a DevTools endpoint and send method calls by ID.
 * @param {string} url The browser or page WebSocket endpoint.
 * @param {(event: {method: string, params: object}) => void} [onEvent] The event consumer.
 * @returns {Promise<{request: (method: string, params?: object) => Promise<any>, close: () => void}>}
 */
async function devtools(url, onEvent = () => {}) {
  const socket = new WebSocket(url);
  const pending = new Map();
  let sequence = 0;
  socket.addEventListener("message", ({data}) => {
    const message = JSON.parse(data);
    if (message.id) {
      const {resolve, reject} = pending.get(message.id);
      pending.delete(message.id);
      if (message.error) reject(new Error(JSON.stringify(message.error)));
      else resolve(message.result);
    } else onEvent(message);
  });
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, {once: true});
    socket.addEventListener("error", reject, {once: true});
  });
  return {
    /**
     * Invoke a DevTools method and resolve its response.
     * @param {string} method The protocol's method name.
     * @param {object} [params] The method's payload.
     * @returns {Promise<any>}
     */
    request(method, params = {}) {
      const id = ++sequence;
      return new Promise((resolve, reject) => {
        pending.set(id, {resolve, reject});
        socket.send(JSON.stringify({id, method, params}));
      });
    },
    /** @returns {void} Close the connection after the smoke test. */
    close() { socket.close(); },
  };
}

let page;
let processSession;
try {
  const url = await eventually(() => serverUrl, "local HTTP address");
  const activePort = resolve(scratch, "DevToolsActivePort");
  const port = await eventually(
    () => existsSync(activePort) && readFileSync(activePort, "utf8").split("\n")[0],
    "Chrome DevTools port",
  );
  const inspection = "http://127.0.0.1:" + port;
  const tabs = await (await fetch(inspection + "/json/list")).json();
  const browserTarget = await (await fetch(inspection + "/json/version")).json();
  const uncaught = [];
  processSession = await devtools(browserTarget.webSocketDebuggerUrl);
  await processSession.request("Browser.setDownloadBehavior", {behavior: "allow", downloadPath: downloadDir});
  page = await devtools(tabs.find((tab) => tab.type === "page").webSocketDebuggerUrl, (event) => {
    if (event.method === "Runtime.exceptionThrown") uncaught.push(event.params.exceptionDetails);
  });
  await page.request("Page.enable");
  await page.request("Runtime.enable");
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1440, height: 940, deviceScaleFactor: 1, mobile: false});
  await page.request("Page.navigate", {url});

  /**
   * Evaluate an expression in the real page and propagate application exceptions.
   * @param {string} expression JavaScript to execute in the browser.
   * @returns {Promise<any>} The serialized value.
   */
  async function evaluate(expression) {
    const result = await page.request("Runtime.evaluate", {expression, returnByValue: true, awaitPromise: true});
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description || JSON.stringify(result.exceptionDetails));
    }
    return result.result.value;
  }

  /**
   * Persist the visible browser pixels for visual review.
   * @param {string} name PNG filename under the ignored scratch directory.
   * @returns {Promise<void>}
   */
  async function capture(name) {
    const {data} = await page.request("Page.captureScreenshot", {format: "png", fromSurface: true});
    writeFileSync(resolve(scratch, name), Buffer.from(data, "base64"));
  }

  /**
   * Click one CSS selector in the live workbench.
   * @param {string} selector The target selector.
   * @returns {Promise<void>}
   */
  async function click(selector) {
    await evaluate("(() => { const element = document.querySelector(" + JSON.stringify(selector) + "); " +
      "element.dispatchEvent(new MouseEvent('mousedown',{bubbles:true,button:0})); element.click(); })()");
  }

  /**
   * Set a visible input and dispatch its native events.
   * @param {string} selector The input selector.
   * @param {string} value The input value to behave like a typed string.
   * @returns {Promise<void>}
   */
  async function fill(selector, value) {
    await evaluate("(() => { const node = document.querySelector(" + JSON.stringify(selector) + "); " +
      "Object.getOwnPropertyDescriptor(Object.getPrototypeOf(node),'value').set.call(node," +
      JSON.stringify(value) + "); node.dispatchEvent(new Event('input',{bubbles:true})); node.dispatchEvent(new Event('change',{bubbles:true})); })()");
  }

  /**
   * Operate a shadcn select through its trigger and the rendered listbox.
   * @param {string} selector The Select trigger.
   * @param {string} text Distinctive text of the desired option.
   * @returns {Promise<void>}
   */
  async function choose(selector, text) {
    await evaluate("(() => { const node = document.querySelector(" + JSON.stringify(selector) +
      "); node.focus(); node.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowDown',bubbles:true})); })()");
    await eventually(() => evaluate("Boolean(document.querySelector('[role=listbox] [role=option]'))"), "shadcn choices " + selector);
    const chosen = await evaluate("(() => { const option = [...document.querySelectorAll('[role=listbox] [role=option]')]" +
      ".find((item) => item.textContent.includes(" + JSON.stringify(text) + ")); if (!option) return false; option.click(); return true; })()");
    assert.equal(chosen, true, text);
    await eventually(() => evaluate("document.querySelector(" + JSON.stringify(selector) + ").textContent.includes(" + JSON.stringify(text) + ")"), "selected " + text);
  }

  /**
   * Wait for the result of the most recent requested calculation.
   * @param {number} size The expected number of calculated scenarios.
   * @returns {Promise<void>}
   */
  async function calculated(size) {
    await eventually(() => evaluate(
      "document.querySelector('#status')?.textContent.includes('计算完成 · " + size + " 个工况')"
    ), "calculated " + size + " zone rows");
  }

  await calculated(6);
  await click('[data-view="environment"]');
  assert.equal(await evaluate("document.querySelector('input[name=h_outside_w_m2_k]') !== null"), true);
  assert.equal(await evaluate("document.querySelector('input[name=mach]') === null"), true);
  await choose('#skin-source', '实测或指定温度');
  assert.equal(await evaluate("document.querySelector('input[name=skin_c]') !== null && !document.querySelector('input[name=h_outside_w_m2_k]')"), true);
  await click('#validate-version');
  await eventually(() => evaluate("document.querySelector('#status').dataset.state === 'error'"), 'show missing temperature');
  await fill('input[name=skin_c]', '35');
  await click('#validate-version');
  await eventually(() => evaluate("document.querySelector('#status').textContent.includes('参数校验通过')"), 'valid version');
  await click('#download-version');
  await eventually(() => existsSync(resolve(downloadDir, 'design-envelope-input.json')), 'version input JSON');
  const version = JSON.parse(readFileSync(resolve(downloadDir, 'design-envelope-input.json'), 'utf8'));
  assert.equal(version.scenario_sets.length, 1);
  assert.equal(version.scenario_sets[0].scenarios[0].skin_c, 35);
  await click('[data-scenario-id="flight-hot"]');
  assert.equal(await evaluate("document.querySelector('input[name=mach]') !== null && !document.querySelector('input[name=true_airspeed_m_s]') && !document.querySelector('input[name=h_outside_w_m2_k]')"), true);
  await choose('#flight-speed-source', '真空速');
  assert.equal(await evaluate("document.querySelector('input[name=true_airspeed_m_s]') !== null && !document.querySelector('input[name=mach]')"), true);
  await fill('input[name=true_airspeed_m_s]', '270');
  await click('#calculate');
  await calculated(6);
  await click('[data-view="wall"]');
  assert.equal(await evaluate("document.querySelector('input[name=length_m]').value"), '1.9');
  await choose('#trace-step', '舱外壁传热合计');
  await eventually(() => evaluate("document.activeElement?.matches('[data-step-id=\"wall.total\"]')"), 'step focus');
  await click('[data-view="glazing"]');
  const windowDisclosure = await evaluate("[...document.querySelectorAll('main button[aria-label^=查看参数]')].find((item) => item.getAttribute('aria-label').includes('风挡')).getAttribute('aria-label')");
  await click('button[aria-label="' + windowDisclosure + '"]');
  await choose('[id^=glazing-optical]', '输入分层光学参数');
  assert.equal(await evaluate("document.querySelector('input[id$=-glazing-0-transmittance]') === null"), true);
  assert.equal(await evaluate("document.querySelector('[id$=-glazing-0-transmittance]') === null && [...document.querySelectorAll('fieldset legend')].some((node) => node.textContent.includes('各层光学参数'))"), true);
  await choose('[id^=glazing-optical]', '给定整体透射率');
  await fill('input[id$=-glazing-0-transmittance]', '0.62');
  await click('[data-view="project"]');
  await click('button[aria-label="查看参数 · 驾驶舱"]');
  await fill('[id^=zone-id-]', 'pilots');
  await evaluate("[...document.querySelectorAll('main button')].find((item) => item.textContent === '应用').click()");
  await click('[data-view="floor"]');
  await evaluate("[...document.querySelectorAll('main button')].filter((item) => (item.getAttribute('aria-label') || '').startsWith('查看参数')).forEach((item) => item.click())");
  assert.equal(await evaluate("document.querySelector('[id^=partition-][id$=from_zone]') !== null"), true);
  await click('#validate-version');
  await eventually(() => evaluate("document.querySelector('#status').textContent.includes('参数校验通过')"), 'renamed version stays valid');
  rmSync(resolve(downloadDir, 'design-envelope-input.json'), {force: true});
  await click('#download-version');
  await eventually(() => existsSync(resolve(downloadDir, 'design-envelope-input.json')), 'renamed input JSON');
  const renamed = JSON.parse(readFileSync(resolve(downloadDir, 'design-envelope-input.json'), 'utf8'));
  const sides = (renamed.aircraft.partitions ?? []).map((item) => item.from_zone + '>' + item.to_zone);
  assert.ok(sides.includes('pilots>ambient'), 'partition follows renamed zone: ' + sides.join(', '));
  for (const width of [1096, 390]) {
    await page.request('Emulation.setDeviceMetricsOverride', {width, height: 860, deviceScaleFactor: 1, mobile: width < 600});
    await choose('#method-picker', '工况与蒙皮');
    assert.equal(await evaluate('document.documentElement.scrollWidth'), width);
    await eventually(() => evaluate('!document.querySelector(\"[data-slot=select-content]")'), 'select closes');
    await capture('guided-workspace-' + width + '.png');
  }
  await page.request('Emulation.setDeviceMetricsOverride', {width: 1440, height: 940, deviceScaleFactor: 1, mobile: false});
  await page.request('Page.reload');
  await calculated(6);
  const previousFirst = await evaluate("document.querySelector('#case-table tbody tr').lastElementChild.previousElementSibling.textContent");
  await capture("workbench-shadcn-overview.png");
  for (const method of ["environment", "wall", "glazing", "floor", "radiation", "internal"]) {
    await click('[data-view="' + method + '"]');
    if (method === "internal") await choose("#zone", "客舱");
    const original = await evaluate("document.querySelector('[data-testid=method-metrics]').textContent");
    assert.ok(original);
    await click('[data-scenario-id="flight-cold"]');
    await eventually(() => evaluate("document.querySelector('[data-testid=method-context]').textContent.includes('冷天巡航')"), "case trace " + method);
    const updated = await evaluate("document.querySelector('[data-testid=method-metrics]').textContent");
    assert.notEqual(original, updated, method);
    assert.ok(await evaluate("document.querySelector('#method-results math')?.namespaceURI === 'http://www.w3.org/1998/Math/MathML'"));
    assert.ok(await evaluate("document.querySelector('#method-results msub') !== null"));
    if (method === "environment") assert.equal(await evaluate("document.querySelector('input[name=ambient_c]').value"), "-65");
    if (method === "wall") {
      assert.ok(await evaluate("document.querySelector('#method-results mfrac') !== null"));
      assert.ok(await evaluate("document.querySelector('[data-step-id=\"wall.band.above\"]') !== null"));
      assert.ok(await evaluate("[...document.querySelectorAll('#method-results math')].every((node) => !/[；;]/.test(node.textContent))"));
      assert.ok(await evaluate("[...document.querySelectorAll('button')].some((node) => node.getAttribute('aria-label')?.startsWith('打开结构参数'))"));
      assert.equal(await evaluate("document.querySelectorAll('input[name=name]').length"), 0);
      assert.equal(await evaluate("document.querySelectorAll('details, summary').length"), 0);
      await capture("workbench-polished-wall.png");
      await click('button[aria-label="查看记录 · 迭代记录"]');
      assert.ok(await evaluate("document.querySelector('#method-results table')?.rows.length > 1"));
    }
    await click('[data-scenario-id="ground-hot"]');
    if (method === "internal") await choose("#zone", "驾驶舱");
  }
  await click('[data-view="wall"]');
  const wallBefore = await evaluate("document.querySelector('[data-testid=method-metrics]').textContent");
  const closeStructure = "[...document.querySelectorAll('[role=dialog] button')].find((node) => node.textContent.trim() === '完成').click()";
  await click('button[aria-label^="打开结构参数"]');
  await eventually(() => evaluate("document.querySelector('[role=dialog] input[name=\"frame-count-0\"]') !== null"), "structure dialog");
  await fill('[role=dialog] input[name="frame-count-0"]', "2");
  await evaluate(closeStructure);
  await click("#calculate");
  await calculated(6);
  assert.notEqual(await evaluate("document.querySelector('[data-testid=method-metrics]').textContent"), wallBefore);
  await click('button[aria-label^="打开结构参数"]');
  await eventually(() => evaluate("document.querySelector('[role=dialog] input[name=\"frame-count-0\"]') !== null"), "structure dialog again");
  await fill('[role=dialog] input[name="frame-count-0"]', "1");
  await evaluate(closeStructure);
  await click("#calculate");
  await calculated(6);
  assert.equal(await evaluate("document.querySelector('[data-testid=method-metrics]').textContent"), wallBefore);
  await click('[data-view="environment"]');
  await fill('input[name="ambient_c"]', "47");
  assert.equal(await evaluate("document.querySelector('#status').dataset.state"), "dirty");
  await click("#new-version");
  await fill('#version-form input[name="id"]', "hotter");
  await fill('#version-form input[name="name"]', "热天修订");
  await click('#version-form [type="submit"]');
  await calculated(6);
  assert.ok(await evaluate("document.querySelector('#version').textContent.includes('热天修订')"));
  const updatedFirst = await evaluate("document.querySelector('#case-table tbody tr').lastElementChild.previousElementSibling.textContent");
  assert.notEqual(updatedFirst, previousFirst);
  await choose("#version", "冷热稳态包线");
  await click('[data-view="environment"]');
  assert.equal(await evaluate('document.querySelector(\'input[name="ambient_c"]\').value'), "40");
  await click("#calculate");
  await calculated(6);
  await click('[data-view="overview"]');
  assert.equal(await evaluate("document.querySelector('#case-table tbody tr').lastElementChild.previousElementSibling.textContent"), previousFirst);
  assert.equal(await evaluate("document.querySelectorAll('#case-table tbody tr').length"), 2);
  await click('[role=tab][data-state=inactive]');
  await eventually(() => evaluate("document.querySelectorAll('#result-table tbody tr').length === 12"), "batch table");
  await click('[data-export="docx"]');
  await eventually(() => existsSync(resolve(downloadDir, "thermal-load-report.docx")), "downloaded Word report");
  assert.equal(readFileSync(resolve(downloadDir, "thermal-load-report.docx")).subarray(0, 2).toString(), "PK");
  await click('[data-export="csv"]');
  await eventually(() => existsSync(resolve(downloadDir, "thermal-load-results.csv")), "downloaded results CSV");
  assert.equal(readFileSync(resolve(downloadDir, "thermal-load-results.csv"), "utf8").trim().split(/\r?\n/).length, 13);
  await click('[data-export="html"]');
  await eventually(() => existsSync(resolve(downloadDir, "thermal-load-calculation.html")), "downloaded calculation book");
  assert.match(readFileSync(resolve(downloadDir, "thermal-load-calculation.html"), "utf8"), /<math[ >]/);
  await click("#import-csv");
  await fill('#version-form input[name="id"]', "batch");
  await fill('#version-form input[name="name"]', "批量测试");
  await evaluate("(() => { const transfer = new DataTransfer(); transfer.items.add(new File(['id,label,mode,altitude_m,ambient_c,cabin_c,skin_c\\nimported,导入工况,ground,0,34,24,48\\n'], 'test.csv', {type:'text/csv'})); document.querySelector('#csv-picker input').files = transfer.files; })()");
  await click('#version-form [type="submit"]');
  await calculated(1);
  assert.ok(await evaluate("document.querySelector('#version').textContent.includes('批量测试')"));
  await click('[data-view="project"]');
  await evaluate("[...document.querySelectorAll('main button')].find((item) => item.textContent === '导入辐照 CSV').click()");
  await fill('#version-form input[name="id"]', "solar-smoke");
  await fill('#version-form input[name="source"]', "试验晴空廓线");
  await evaluate("(() => { const transfer = new DataTransfer(); transfer.items.add(new File(['altitude_m,solar_w_m2\\n0,800\\n1000,900\\n'], 'sun.csv', {type:'text/csv'})); document.querySelector('#csv-picker input').files = transfer.files; })()");
  await click('#version-form [type="submit"]');
  await eventually(() => evaluate("document.querySelector('#status').dataset.state === 'dirty' && document.querySelector('main').textContent.includes('solar-smoke')"), "solar CSV profile");
  await click('[data-view="environment"]');
  await choose("#irradiance-source", "引用本版本辐照廓线");
  await choose("#irradiance-profile", "solar-smoke");
  await click("#calculate");
  await calculated(1);
  await click('[data-view="glazing"]');
  await click('button[aria-label="查看过程 · 太阳辐射"]');
  assert.ok(await evaluate("document.querySelector('#method-results').textContent.includes('试验晴空廓线')"));
  assert.ok(await evaluate("document.querySelector('[data-testid=method-metrics]').textContent.includes('太阳透射')"));
  await evaluate("(() => { const transfer = new DataTransfer(); transfer.items.add(new File([JSON.stringify(JSON.parse(localStorage.getItem('temperature-load-project-v1')))], 'saved.json', {type:'application/json'})); const input = document.querySelector('#project-file'); input.files = transfer.files; input.dispatchEvent(new Event('change', {bubbles:true})); })()");
  await calculated(6);
  await choose("#version", "冷热稳态包线");
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1096, height: 920, deviceScaleFactor: 1, mobile: false});
  await choose("#case-picker", "冷天巡航");
  await choose("#method-picker", "外壁与框桁");
  assert.equal(await evaluate("document.querySelector('#case-nav').getBoundingClientRect().width"), 0);
  assert.equal(await evaluate("document.documentElement.scrollWidth"), 1096);
  assert.equal(await evaluate("document.querySelectorAll('aside select').length"), 0);
  await eventually(() => evaluate("!document.querySelector('[data-slot=select-content]')"), "tablet select closed");
  await capture("workbench-polished-tablet.png");
  await page.request("Emulation.setDeviceMetricsOverride", {width: 390, height: 860, deviceScaleFactor: 1, mobile: true});
  await choose("#method-picker", "人员与设备");
  await eventually(() => evaluate("[...document.querySelectorAll('[role=tab]')].some((tab) => tab.textContent === '参数' && tab.getAttribute('aria-selected') === 'true')"), "mobile input tab");
  await click('[role=tab][data-state=inactive]');
  await eventually(() => evaluate("document.querySelector('[data-testid=method-context]')?.textContent.includes('冷天巡航')"), "mobile results tab");
  await eventually(() => evaluate("!document.querySelector('[data-slot=select-content]')"), "mobile select closed");
  await capture("workbench-polished-mobile.png");
  assert.equal(await evaluate("document.documentElement.scrollWidth"), 390);
  assert.deepEqual(uncaught, []);
  console.log("Chrome passed: scenario branches, zone references, version snapshots, load checks, equation navigation, imports and exports, and narrow viewports.");
  console.log("Screenshots and downloads: " + scratch);
} catch (error) {
  if (page) {
    const state = await page.request("Runtime.evaluate", {
      expression: "({status:document.querySelector('#status')?.textContent, dialog:document.querySelector('#dialog-error')?.textContent, location:location.href})",
      returnByValue: true,
    });
    console.error(state.result.value);
  }
  console.error(serverError.slice(-3000));
  throw error;
} finally {
  page?.close();
  if (processSession) {
    await Promise.race([processSession.request("Browser.close"), setTimeout(700)]);
    processSession.close();
  } else browser.kill();
  server?.kill();
}
