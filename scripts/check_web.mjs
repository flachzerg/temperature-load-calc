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
const uncaught = [];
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
async function eventually(action, description, timeout = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (uncaught.length) throw new Error(uncaught[0].exception?.description || JSON.stringify(uncaught[0]));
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

/** Wait until a child process exits, returning false when the timeout expires. */
async function waitForExit(child, timeout = 5000) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return true;
  return Promise.race([
    new Promise((resolveExit) => child.once("exit", () => resolveExit(true))),
    setTimeout(timeout, false, {ref: false}),
  ]);
}

/** Terminate a child process and wait for its operating-system handle to close. */
async function stopChild(child, label) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill();
  if (await waitForExit(child)) return;
  child.kill("SIGKILL");
  if (!(await waitForExit(child, 2000))) throw new Error(`${label} did not exit after forced termination`);
}

/** Delete only the directly-created browser scratch directory under this repository's tmp root. */
function removeScratchDirectory(scratchPath) {
  if (process.env.KEEP_BROWSER_TMP === "1") {
    console.log("Browser tmp retained for diagnostics: " + scratchPath);
    return;
  }
  const tmpRoot = resolve(repository, "tmp");
  const target = resolve(scratchPath);
  if (dirname(target) !== tmpRoot || !target.startsWith(tmpRoot + (process.platform === "win32" ? "\\" : "/"))) {
    throw new Error(`Refusing to remove scratch outside repository tmp: ${target}`);
  }
  rmSync(target, {recursive: true, force: true, maxRetries: 6, retryDelay: 150});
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
  const workflowResponses = [];
  const completed = new Set();
  processSession = await devtools(browserTarget.webSocketDebuggerUrl);
  await processSession.request("Browser.setDownloadBehavior", {behavior: "allow", downloadPath: downloadDir});
  page = await devtools(tabs.find((tab) => tab.type === "page").webSocketDebuggerUrl, (event) => {
    if (event.method === "Runtime.exceptionThrown") uncaught.push(event.params.exceptionDetails);
    if (event.method === "Runtime.consoleAPICalled" && event.params.type === "error") uncaught.push(event.params);
    if (event.method === "Network.loadingFinished") completed.add(event.params.requestId);
    if (event.method === "Network.responseReceived" && event.params.response.url.includes("/api/workflow/")) {
      workflowResponses.push({requestId: event.params.requestId, url: event.params.response.url, status: event.params.response.status});
    }
  });
  await page.request("Page.enable");
  await page.request("Runtime.enable");
  await page.request("Network.enable", {maxTotalBufferSize: 100000000, maxResourceBufferSize: 20000000});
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
    const folder = process.env.WORKFLOW_SCREENSHOTS === "1" && name.startsWith("workflow-") ? resolve(repository, "tmp") : scratch;
    writeFileSync(resolve(folder, name), Buffer.from(data, "base64"));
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
      "document.querySelector('#status')?.textContent.includes('计算完成  |  " + size + " 个工况')"
    ), "calculated " + size + " zone rows");
  }

  /** Read the center of a visible DOM element in CSS pixels. @param {string} selector */
  async function center(selector) {
    return evaluate(`(() => {
      const element = document.querySelector(${JSON.stringify(selector)});
      if (!element) throw new Error("Missing control " + ${JSON.stringify(selector)});
      const r = element.getBoundingClientRect();
      return {x:r.left + r.width / 2, y:r.top + r.height / 2};
    })()`);
  }

  /** Deliver a native pointer event through Chrome hit testing. @param {string} type @param {object} point @param {number} buttons */
  async function mouse(type, point, buttons = 0) {
    await page.request("Input.dispatchMouseEvent", {type, ...point, buttons,
      button: type === "mouseMoved" && !buttons ? "none" : "left", clickCount: type === "mouseMoved" ? 0 : 1});
  }

  /** Click a physical target, accounting for animated containers. @param {string} selector */
  async function press(selector) {
    const point = await center(selector);
    await mouse("mouseMoved", point);
    const blockedBy = await evaluate(`new Promise(resolve => requestAnimationFrame(() => {
      const target = document.querySelector(${JSON.stringify(selector)});
      const hit = document.elementFromPoint(${point.x}, ${point.y});
      resolve(target?.contains(hit) ? "" : hit?.outerHTML.slice(0, 240) || "outside viewport");
    }))`);
    assert.equal(blockedBy, "", "unreachable " + selector + " at " + JSON.stringify(point) + ": " + blockedBy);
    await mouse("mousePressed", point, 1);
    await mouse("mouseReleased", point);
  }

  /** Drag through intermediate frames so React Flow receives a genuine gesture. @param {object} from @param {object} to */
  async function drag(from, to) {
    await mouse("mouseMoved", from);
    await mouse("mousePressed", from, 1);
    for (let i = 1; i <= 10; i++) {
      await mouse("mouseMoved", {x:from.x + (to.x - from.x) * i / 10, y:from.y + (to.y - from.y) * i / 10}, 1);
      await setTimeout(16);
    }
    await setTimeout(80);
    await mouse("mouseMoved", to, 1);
    await setTimeout(40);
    await mouse("mouseReleased", to);
  }

  /** Send a native keyboard command with optional Control and Shift flags. @param {string} key @param {number} modifiers */
  async function keypress(key, modifiers = 0) {
    const code = key.length === 1 ? "Key" + key.toUpperCase() : key;
    for (const type of ["keyDown", "keyUp"]) await page.request("Input.dispatchKeyEvent", {type, code, key, modifiers});
  }

  /** Wait for a selector and any entry animation on it or its parents. @param {string} selector */
  async function ready(selector) {
    const query = `document.querySelector(${JSON.stringify(selector)})`;
    await eventually(() => evaluate(`Boolean(${query})`), selector, 7000);
    await evaluate(`(async () => {
      let element = ${query};
      while (element) {
        await Promise.allSettled(element.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
        element = element.parentElement;
      }
    })()`);
  }

  /** Assert an edit has been durably applied to the visible canvas. @param {string} condition @param {string} message */
  async function expectGraph(condition, message) {
    await eventually(() => evaluate(condition), message, 7000);
  }

  /** Pick an option from a custom WorkflowSelect combobox. @param {string} selector @param {string} value */
  async function pickSelect(selector, value) {
    await ready(selector);
    await press(selector);
    await ready(`.wf-select-menu [role="option"][data-option-value=${JSON.stringify(value)}]`);
    await press(`.wf-select-menu [role="option"][data-option-value=${JSON.stringify(value)}]`);
    await expectGraph(`document.querySelector(${JSON.stringify(selector)})?.dataset.value === ${JSON.stringify(value)}`, "select " + selector + " = " + value);
  }

  /** Switch top-level project between v2 workflow and v1 classic. @param {string} value */
  async function switchProject(value) {
    await pickSelect('[data-testid="project-switcher"]', value);
  }

  /** Open or close the top-bar report export popover. @param {boolean} wantOpen */
  async function setExportPopover(wantOpen) {
    const isOpen = await evaluate("Boolean(document.querySelector('[data-testid=export-popover]'))");
    if (isOpen === wantOpen) return;
    await press('[data-workflow-action="export"]');
    await expectGraph(`Boolean(document.querySelector('[data-testid=export-popover]')) === ${wantOpen}`, wantOpen ? "export popover open" : "export popover closed");
  }

  /** Ensure a right sidebar tab is open (or collapsed when tab is null). @param {string | null} tab */
  async function setDockTab(tab) {
    await ready('[data-testid="workflow-dock"]');
    const currentOpen = await evaluate("document.querySelector('[data-dock-tab][aria-expanded=true]')?.dataset.dockTab || null");
    if (currentOpen === tab) return;
    if (tab === null) {
      await press(`[data-dock-tab="${currentOpen}"]`);
      await expectGraph("document.querySelector('[data-testid=workflow-dock]').dataset.expanded === 'false'", "dock collapsed");
    } else {
      await press(`[data-dock-tab="${tab}"]`);
      await expectGraph(`document.querySelector('[data-dock-tab="${tab}"]').getAttribute('aria-expanded') === 'true'`, "dock tab " + tab);
    }
  }

  /** Verify each physical download and, when supplied, its original formal run. @param {string} folder @param {string} [runId] */
  async function verifyReports(folder, runId) {
    await setExportPopover(true);
    await ready("[data-export-scope=envelope]");
    await press("[data-export-scope=envelope]");
    for (const [format, filename] of [["docx", "thermal-load-report.docx"], ["html", "thermal-load-calculation.html"],
      ["csv", "thermal-load-results.csv"], ["json", "workflow-result.json"]]) {
      await setExportPopover(true);
      const card = "[data-report-format=" + format + "]";
      await ready(card);
      assert.ok(await evaluate("document.querySelector(" + JSON.stringify(card) + ").getBoundingClientRect().width > 80"));
      const offset = workflowResponses.length;
      await press(card);
      const response = await nextResponse(offset, "export");
      assert.equal(response.status, 200, format);
      if (runId) assert.equal((await submitted(response)).run_id, runId, "export uses the preserved batch");
      const file = resolve(folder, filename);
      await eventually(() => existsSync(file), "workflow " + format + " export", 45000);
      const data = readFileSync(file);
      assert.ok(data.length > 0, format);
      if (format === "html" && !runId) assert.match(data.toString("utf8"), /max_projection_scan_1deg|side_independent|最大投影/);
      if (format === "json") {
        const result = JSON.parse(data.toString("utf8"));
        assert.equal(result.cases.length, 82);
        if (runId) assert.equal(result.run_id, runId);
      }
    }
    await setExportPopover(false);
  }

  const hotId = "air-ISAplus35-0";
  const runButton = '[data-workflow-action="run"]';
  const saveButton = "[data-ndv-action=save]";
  const cancelButton = "[data-ndv-action=cancel]";

  /** Read the JSON actually returned to the workbench, without issuing a second calculation. @param {object} response */
  async function responseBody(response) {
    await eventually(() => completed.has(response.requestId), "network completion " + response.url);
    const body = await page.request("Network.getResponseBody", {requestId: response.requestId});
    return JSON.parse(body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body);
  }

  /** Read the posted workflow, including positions that may have been redacted in the response. @param {object} response */
  async function submitted(response) {
    const data = await page.request("Network.getRequestPostData", {requestId: response.requestId});
    return JSON.parse(data.postData);
  }

  /** Wait for the next workflow API response from a specific action. @param {number} offset @param {string} route */
  async function nextResponse(offset, route) {
    return eventually(() => workflowResponses.slice(offset).find(item => item.url.endsWith("/api/workflow/" + route)),
      "workflow response for " + route, 20000);
  }

  /** Run a full batch from the visible pipeline button and retain its raw physical data. @param {number} [expectedCases] */
  async function runBatch(expectedCases = 82) {
    const offset = workflowResponses.length;
    await press(runButton);
    const entry = await nextResponse(offset, "calculate");
    const run = await responseBody(entry);
    assert.equal(entry.status, 200, run.error);
    assert.equal(run.cases.length, expectedCases);
    assert.ok(run.run_id && !run.run_id.startsWith("preview-"));
    await expectGraph("document.querySelector('#status').dataset.state === 'ok'", "calculation rendered");
    return {run, point: run.active_case_detail, request: await submitted(entry)};
  }

  /** Compare unrounded backend scalars without relying on card text. @param {number} actual @param {number} expected @param {string} label */
  function closeWatts(actual, expected, label) {
    assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-7, `${label}: ${actual} vs ${expected} W`);
  }

  // 1. Default startup: 82 cases, 4-stage 7-module ReactFlow canvas with CAD BlueprintMini icons, sliding tabs, zero native <select>, zero forbidden text.
  await eventually(() => evaluate("document.querySelector('#status')?.dataset.state === 'ok' && document.querySelector('#status').textContent.includes('82')"), "real workflow 82-case calculation");
  assert.equal(workflowResponses.some((item) => item.url.includes("/api/workflow/calculate") && item.status === 200), true);
  await ready('[data-testid="workflow-canvas"] .react-flow');
  assert.equal(await evaluate("document.querySelector('[data-testid=project-switcher]').dataset.value"), "v2");
  assert.equal(await evaluate("document.querySelectorAll('[data-workflow-mode]').length"), 2);
  assert.equal(await evaluate("document.querySelectorAll('.workflow-module-node[data-module-id]').length"), 7, "7 modular ReactFlow nodes rendered by default");
  assert.equal(await evaluate("document.querySelectorAll('.workflow-module-node .blueprint-mini').length"), 7, "CAD BlueprintMini icons rendered on all 7 modular cards");
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-flow-summary]')"), null, "standard 7-module flow summary pill removed");
  assert.equal(await evaluate("document.querySelectorAll('[data-node-badge]').length"), 0, "no ugly text badges above nodes");
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=workflow-workbench] select').length"), 0, "zero native <select> in workflow workbench");
  assert.ok(await evaluate("document.querySelectorAll('.wf-sliding-indicator').length >= 4"), "animated sliding tab indicators active");
  assert.equal(await evaluate("!document.body.textContent.includes(String.fromCodePoint(0x00b7))"), true, "zero U+00B7 middle dots");
  assert.equal(await evaluate("!/CAD-26F|交接默认值|关联高亮|\\bn(?:0[1-9]|1[0-9]|2[0-2])\\b/.test(document.body.textContent)"), true, "zero AI kickers or raw internal IDs");

  const initial = await responseBody(workflowResponses.find(item => item.url.endsWith("/calculate")));
  const baselineCase = initial.cases.find(item => item.scenario_id === hotId);
  const baseline = baselineCase.total_w;
  assert.equal(baseline.toFixed(2), "6946.85", "baseline air-ISAplus35-0 anchor");
  await capture("workflow-v4-studio.png");

  // Test dragging a modular card in Engineering mode moves it without marking workspace dirty!
  const beforeModRect = await evaluate("document.querySelector('[data-module-id=mod_boundary]').getBoundingClientRect().toJSON()");
  const modCenter = await center('[data-module-id="mod_boundary"]');
  await drag(modCenter, {x: modCenter.x, y: modCenter.y - 36});
  await expectGraph(`Math.abs(document.querySelector('[data-module-id=mod_boundary]').getBoundingClientRect().top - ${beforeModRect.top}) >= 10`, "modular card moves freely when dragged in engineering mode");
  assert.equal(await evaluate("document.querySelector('#status')?.dataset.state"), "ok", "dragging a modular card does not trigger stale");
  await press('[data-canvas-action="reset-layout"]');
  await expectGraph(`Math.abs(document.querySelector('[data-module-id=mod_boundary]').getBoundingClientRect().top - ${beforeModRect.top}) <= 12`, "reset layout restores modular card position");

  // Test TNO CAD Production-Line Left Rail: Line 01 blueprint, HOI4 Hover Breakdown, x5 stepper + undo, and Cases tab 3-column sorting!
  await ready('[data-testid="tno-production-rail"]');
  await ready('[data-tno-line="airframe"]');
  await ready('[data-tno-line="wall-stack"]');
  await evaluate("document.querySelector('[data-tno-line=\"wall-stack\"]')?.scrollIntoView({block: 'center'})");
  await mouse("mouseMoved", await center('[data-tno-line="wall-stack"]'));
  await ready('[data-testid="tno-hover-breakdown"]');
  assert.ok(await evaluate("document.querySelector('[data-testid=tno-hover-breakdown]').textContent.includes('隔热')"), "HOI4 hover breakdown displays real wall insulation resistance and heat rows");
  await capture("workflow-tno-handoff-hover.png");
  await mouse("mouseMoved", {x: 4, y: 4});
  await expectGraph("!document.querySelector('[data-testid=tno-hover-breakdown]')", "HOI4 hover breakdown dismisses cleanly");

  // Test x5 stepper on wall-stack line -> marks dirty -> Ctrl+Z restores ok cleanly!
  await press('[data-tno-line="wall-stack"] [data-tno-mult="5"]');
  await press('[data-tno-line="wall-stack"] [data-tno-step="inc"]');
  await expectGraph("document.querySelector('#status')?.dataset.state === 'dirty' && document.querySelector('[data-tno-line=\"wall-stack\"] [data-tno-value]')?.textContent.includes('55.8')", "x5 stepper increments wall insulation by 5 mm and marks workspace dirty");
  await keypress("z", 2);
  await expectGraph("document.querySelector('#status')?.dataset.state === 'ok' && document.querySelector('[data-tno-line=\"wall-stack\"] [data-tno-value]')?.textContent.includes('50.8')", "Ctrl+Z restores baseline 50.8 mm and ok status");

  // Switch to Cases tab to verify 3-column sorting (ascending -> descending -> reset), then return to Production Lines tab.
  await press('[data-rail-tab="cases"]');
  await ready('[data-case-sort="total_w"]');
  const firstCaseBefore = await evaluate("document.querySelector('.workflow-case-row')?.dataset.workflowCase");
  await press('[data-case-sort="total_w"]');
  await expectGraph("document.querySelector('[data-case-sort=total_w]').closest('[aria-sort]')?.getAttribute('aria-sort') === 'ascending'", "case rail sorts ascending by total_w");
  await press('[data-case-sort="total_w"]');
  await expectGraph("document.querySelector('[data-case-sort=total_w]').closest('[aria-sort]')?.getAttribute('aria-sort') === 'descending'", "case rail sorts descending by total_w");
  await press('[data-case-sort="total_w"]');
  await expectGraph(`document.querySelector('[data-case-sort=total_w]').closest('[aria-sort]')?.getAttribute('aria-sort') === 'none' && document.querySelector('.workflow-case-row')?.dataset.workflowCase === ${JSON.stringify(firstCaseBefore)}`, "3rd click restores original case order");
  await press('[data-rail-tab="lines"]');
  await evaluate("document.querySelector('[data-tno-line=\"airframe\"]')?.scrollIntoView({block: 'start'})");

  // 2. 5-category 4-column ParameterPanel (with column sorting & no symbol scrollbars!) + AircraftBlueprint hover-float & reverse click.
  await ready('[data-testid="parameter-panel"]');
  await ready('[data-testid="aircraft-blueprint"]');
  assert.equal(await evaluate("document.querySelectorAll('[data-group-tab]').length"), 0, "12-item vertical tab bar removed");
  assert.equal(await evaluate("![...document.querySelectorAll('[data-testid=parameter-panel] th')].some(th => th.textContent.includes('定位'))"), true, "redundant crosshair column removed");
  assert.ok(await evaluate("document.querySelectorAll('[data-testid=parameter-panel] math').length > 5"), "rendered MathML parameter symbols");
  assert.equal(await evaluate("[...document.querySelectorAll('[data-testid=parameter-panel] math')].every(el => getComputedStyle(el).overflowY === 'visible')"), true, "zero vertical scrollbars on parameter symbols");

  // Click 26-frame rear bulkhead on blueprint -> selects partition.endwall (n18) and updates parameter category to floor_bulkheads when on params tab.
  await press('[data-cad-part="partition-b26"]');
  await expectGraph("document.querySelector('[data-testid=parameter-category]')?.dataset.value === 'floor_bulkheads'", "clicking 26-frame bulkhead selects floor_bulkheads category");
  assert.ok(await evaluate("Boolean(document.querySelector('[data-param-id^=\"bulkheads.B26.\"]'))"), "rear bulkhead parameters visible");

  // Switch category via custom WorkflowSelect to envelope_wall, hover Fr.14 row and focus insulation thickness to verify blueprint + canvas highlight.
  await pickSelect('[data-testid="parameter-category"]', "envelope_wall");
  await ready('[data-param-id="frames.14.height_m"]');
  await evaluate("document.querySelector('[data-param-id=\"frames.14.height_m\"]')?.scrollIntoView({block: 'center'})");
  await mouse("mouseMoved", await center('[data-param-id="frames.14.height_m"]'));
  await expectGraph("document.querySelector('[data-testid=aircraft-blueprint]')?.dataset.activeFrame === '14'", "hovering Fr.14 row floats Fr.14 on blueprint");
  await capture("workflow-v4-blueprint-hover.png");

  // Verify ParameterPanel column sorting on both matrix (frames) and scalar (wall) tables.
  await evaluate("document.querySelector('[data-param-sort=\"frames:height_m\"]')?.scrollIntoView({block: 'center', inline: 'center'})");
  await press('[data-param-sort="frames:height_m"]');
  await expectGraph("document.querySelector('[data-param-sort=\"frames:height_m\"]').closest('th')?.getAttribute('aria-sort') === 'ascending'", "frames matrix table sorts ascending by height_m");
  await press('[data-param-sort="frames:height_m"]');
  await expectGraph("document.querySelector('[data-param-sort=\"frames:height_m\"]').closest('th')?.getAttribute('aria-sort') === 'descending'", "frames matrix table sorts descending by height_m");
  await press('[data-param-sort="frames:height_m"]');
  await expectGraph("document.querySelector('[data-param-sort=\"frames:height_m\"]').closest('th')?.getAttribute('aria-sort') === 'none'", "frames matrix table resets sort on 3rd click");
  await evaluate("document.querySelector('[data-param-sort=\"wall:value\"]')?.scrollIntoView({block: 'center'})");
  await press('[data-param-sort="wall:value"]');
  await expectGraph("document.querySelector('[data-param-sort=\"wall:value\"]').closest('th')?.getAttribute('aria-sort') === 'ascending'", "wall scalar table sorts ascending by value");
  await press('[data-param-sort="wall:value"]');
  await press('[data-param-sort="wall:value"]');
  await expectGraph("document.querySelector('[data-param-sort=\"wall:value\"]').closest('th')?.getAttribute('aria-sort') === 'none'", "wall scalar table resets sort on 3rd click");

  const insInput = '[data-param-id="insulation.nominal_thickness_m"]';
  const beforeWallMetric = await evaluate("document.querySelector('[data-module-id=mod_wall] .wf-node-text small')?.textContent");
  await evaluate(`document.querySelector(${JSON.stringify(insInput)})?.scrollIntoView({block: 'center'})`);
  await evaluate(`document.querySelector(${JSON.stringify(insInput)}).focus()`);
  await expectGraph("document.querySelector('[data-testid=aircraft-blueprint]')?.dataset.activeParts.includes('skin')", "focusing insulation thickness highlights skin on blueprint");
  await fill(insInput, "60");
  await evaluate(`document.querySelector(${JSON.stringify(insInput)}).blur()`);
  await expectGraph("document.querySelector('#status')?.dataset.state === 'dirty'", "parameter edit marks workspace dirty");
  // Node keeps last calculated value (NOT "待重算"), uses single unified corner icon (NO "已修改" text or double circles), and top-bar #status opens vertical pending-changes popover!
  assert.equal(await evaluate("document.querySelector('[data-module-id=mod_wall] .wf-node-text small')?.textContent"), beforeWallMetric, "node keeps previous calculated watt value until recalculation");
  assert.equal(await evaluate("![...document.querySelectorAll('.workflow-module-node')].some(el => el.textContent.includes('待重算') || el.textContent.includes('已修改') || el.textContent.includes('联动中'))"), true, "zero 待重算/已修改/联动中 text pills on module cards");
  assert.equal(await evaluate("document.querySelectorAll('[data-module-id=mod_wall] .wf-node-status[data-state=modified]').length"), 1, "single unified modified corner badge on mod_wall");
  assert.equal(await evaluate("document.querySelector('.workflow-canvas [data-testid=pending-changes-banner]')"), null, "pending changes banner does not occupy canvas space");
  assert.equal(await evaluate("!/\\(已改|节点保留上次计算值/.test(document.body.textContent)"), true, "zero parenthetical (已改 N) or AI kicker copy");
  await press("#status");
  await ready('[data-testid="pending-changes-banner"]');
  assert.ok(await evaluate("document.querySelector('[data-testid=pending-changes-banner]').textContent.includes('60')"), "top-bar vertical pending popover lists modified 60 mm insulation");
  await capture("workflow-v4-pending-changes.png");
  // Test bidirectional parameter sync between glazing_conduction and glazing_optical for windshield count!
  await pickSelect('[data-testid="parameter-category"]', "glazing_solar");
  await ready('[data-param-id="glazing_conduction.windshield.count"]');
  await evaluate("document.querySelector('[data-param-id=\"glazing_conduction.windshield.count\"]').focus()");
  await fill('[data-param-id="glazing_conduction.windshield.count"]', "10");
  await evaluate("document.querySelector('[data-param-id=\"glazing_conduction.windshield.count\"]').blur()");
  await expectGraph("document.querySelector('[data-param-id=\"glazing_optical.windshield.count\"]')?.value === '10'", "editing conduction windshield count syncs optical windshield count immediately");
  await keypress("z", 2);
  await expectGraph("document.querySelector('[data-param-id=\"glazing_conduction.windshield.count\"]')?.value === '2' && document.querySelector('[data-param-id=\"glazing_optical.windshield.count\"]')?.value === '2'", "undo restores both synced windshield counts");
  // Global Ctrl+Z undo restores exact baseline signature without needing recalc.
  await keypress("z", 2);
  await expectGraph("document.querySelector('#status')?.dataset.state === 'ok' && !document.querySelector('[data-testid=pending-changes-banner]')", "Ctrl+Z restores ok signature and clears pending changes popover");
  await keypress("y", 2);
  await expectGraph("document.querySelector('#status')?.dataset.state === 'dirty'", "Ctrl+Y reapplies edit");
  const insRun = await runBatch(82);
  assert.notEqual(insRun.point.total_w.toFixed(2), "6946.85", "60 mm insulation changes total load");
  assert.notEqual(await evaluate("document.querySelector('[data-module-id=mod_wall] .wf-node-text small')?.textContent"), beforeWallMetric, "node metric updates after recalculation");
  await keypress("z", 2);
  closeWatts((await runBatch(82)).point.total_w, baseline, "restored 50.8 mm baseline");

  // Parameter CSV export download.
  await press('[data-testid="parameter-panel"] button[aria-label="导出参数"]');
  await press('[data-param-export="csv"]');
  await eventually(() => existsSync(resolve(downloadDir, "thermal-parameters.csv")), "parameter CSV download");
  assert.match(readFileSync(resolve(downloadDir, "thermal-parameters.csv"), "utf8"), /insulation\.nominal_thickness_m,50\.8,mm/);

  // 3. Verify right-dock tab preservation: stay on Formula Trace tab when switching module cards on the ReactFlow Canvas!
  await setDockTab("trace");
  await press('[data-module-id="mod_glazing_solar"]');
  await expectGraph("document.querySelector('[data-dock-tab=\"trace\"]').getAttribute('aria-expanded') === 'true' && document.querySelector('#workflow-formula-trace h3')?.textContent.includes('透明')", "switching to mod_glazing_solar preserves trace tab");
  await press('[data-module-id="mod_floor_endwall"]');
  await expectGraph("document.querySelector('[data-dock-tab=\"trace\"]').getAttribute('aria-expanded') === 'true' && document.querySelector('#workflow-formula-trace h3')?.textContent.includes('地板')", "switching to mod_floor_endwall preserves trace tab without jumping back to params");
  // Sub-step pill inside trace tab switches to endwall (n18) while staying on trace tab.
  await press('[data-substep-id="n18"]');
  await expectGraph("document.querySelector('[data-dock-tab=\"trace\"]').getAttribute('aria-expanded') === 'true' && document.querySelector('#workflow-formula-trace h3')?.textContent.includes('隔板')", "substep pill switches formula to n18 cleanly");

  // Verify hover FormulaPopover is portaled to document.body and paints ABOVE the right sidebar (never clipped behind table!).
  await mouse("mouseMoved", await center('[data-module-id="mod_floor_endwall"]'));
  await ready('.wf-popover');
  assert.equal(await evaluate("(() => { const p = document.querySelector('.wf-popover'); return p?.parentElement === document.body || p?.closest('[data-radix-popper-content-wrapper]')?.parentElement === document.body; })()"), true, "FormulaPopover portals to document.body above sidebar");
  assert.equal(await evaluate(`(() => {
    const pop = document.querySelector('.wf-popover');
    const r = pop.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return pop.contains(hit);
  })()`), true, "FormulaPopover is unobstructed on top of right dock");
  await capture("workflow-v4-hover-top.png");
  await mouse("mouseMoved", {x: 4, y: 4});

  // Verify Phase 1 Canvas StrategyStrip + anchored StrategyQuickEditor + 1-click parameterless switch + field-level pending diff + undo!
  const beforeSolarMetric = await evaluate("document.querySelector('[data-module-id=mod_glazing_solar] .wf-node-text small')?.textContent");
  await press('[data-module-id="mod_glazing_solar"] [data-subnode-slot="solar.effective_area"]');
  await ready('[data-testid="strategy-quick-editor"] [data-strategy-id="side_independent"]');
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-ndv]')"), null, "clicking canvas strategy row opens anchored quick editor instead of full modal");
  await capture("workflow-v4-quick-strategy.png");
  // 1-click parameterless strategy switch commits immediately, keeps last calculated watts, marks non-default + modified.
  await press('[data-testid="strategy-quick-editor"] [data-strategy-id="side_independent"]');
  await expectGraph("!document.querySelector('[data-testid=strategy-quick-editor]') && document.querySelector('#status')?.dataset.state === 'dirty'", "1-click parameterless strategy switch commits and closes quick editor");
  assert.equal(await evaluate("document.querySelector('[data-module-id=mod_glazing_solar] .wf-node-text small')?.textContent"), beforeSolarMetric, "module keeps previous calculated watts after strategy switch until recalculate");
  assert.equal(await evaluate("document.querySelector('[data-module-id=mod_glazing_solar] [data-subnode-slot=\"solar.effective_area\"]')?.dataset.nonDefault"), "true", "non-default diamond indicator shown on switched strategy row");
  assert.equal(await evaluate("document.querySelectorAll('[data-module-id=mod_glazing_solar] .wf-node-status[data-state=modified]').length"), 1, "modified pencil icon appears on mod_glazing_solar after strategy switch");
  const sideRun = await runBatch(82);
  assert.notEqual(sideRun.point.total_w.toFixed(2), "6946.85", "side_independent changes solar load");
  // After recalc, modified pencil clears while non-default diamond stays!
  assert.equal(await evaluate("document.querySelector('[data-module-id=mod_glazing_solar] [data-subnode-slot=\"solar.effective_area\"]')?.dataset.nonDefault"), "true", "non-default marker persists after recalculation");
  assert.equal(await evaluate("document.querySelectorAll('[data-module-id=mod_glazing_solar] .wf-node-status[data-state=passed]').length"), 1, "status returns to passed after recalculation");
  await keypress("z", 2);
  closeWatts((await runBatch(82)).point.total_w, baseline, "undo restores max_projection baseline");

  // Verify parameterized strategy in Quick Editor -> draft handoff to Inspector ("完整详情") -> multi-slot simultaneous display + zero-flicker left inputs + field-level pending diff!
  await press('[data-module-id="mod_glazing_solar"] [data-subnode-slot="solar.effective_area"]');
  await ready('[data-testid="strategy-quick-editor"] [data-strategy-id="direct_projection"]');
  await press('[data-testid="strategy-quick-editor"] [data-strategy-id="direct_projection"]');
  await ready('[data-testid="strategy-quick-editor"] [data-strategy-field="azimuth_deg"]');
  await fill('[data-testid="strategy-quick-editor"] [data-strategy-field="azimuth_deg"]', "51");
  await fill('[data-testid="strategy-quick-editor"] [data-strategy-field="elevation_deg"]', "42");
  await press('[data-testid="strategy-quick-editor"] [data-quick-action="open-inspector"]');
  await ready('[data-testid="workflow-ndv"]');
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-ndv] [data-strategy-field=azimuth_deg]')?.value"), "51", "quick editor draft transfers seamlessly into Inspector");
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=workflow-ndv] [data-strategy-section]').length"), 2, "Inspector displays both solar.effective_area and solar.transmittance simultaneously without tabs");
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-ndv] .slot-tabs')"), null, "no slot tabs in Inspector middle column");
  // Toggle progressive info card on solar.effective_area and verify spec card expands inline.
  await press('[data-testid="workflow-ndv"] [data-strategy-info-toggle="solar.effective_area"]');
  await ready('[data-testid="workflow-ndv"] [data-testid="strategy-spec-card"]');
  await capture("workflow-v4-inspector-glazing.png");
  // Switch strategy inside Inspector and assert left 节点输入 NEVER flashes to 工况边界!
  const noBoundaryFlash = await evaluate(`(() => {
    const inputsAside = document.querySelector('[data-testid=workflow-ndv] .ndv-inputs');
    let flashedBoundary = false;
    const obs = new MutationObserver(() => {
      if (inputsAside.textContent.includes('工况边界')) flashedBoundary = true;
    });
    obs.observe(inputsAside, {childList: true, subtree: true, characterData: true});
    document.querySelector('[data-testid=workflow-ndv] [data-strategy-id=side_independent]').click();
    return new Promise(res => setTimeout(() => { obs.disconnect(); res(!flashedBoundary && !inputsAside.textContent.includes('工况边界')); }, 260));
  })()`);
  assert.equal(noBoundaryFlash, true, "switching strategy in Inspector never flashes left inputs back to 工况边界");
  // Switch back to direct_projection (51/42 preserved!), save, verify field-level pending diff (太阳方位角 / 太阳高度角), then undo!
  await press('[data-testid="workflow-ndv"] [data-strategy-id="direct_projection"]');
  await press(saveButton);
  await expectGraph("!document.querySelector('[data-testid=workflow-ndv]') && document.querySelector('#status')?.dataset.state === 'dirty'", "Inspector save commits direct_projection");
  await press("#status");
  await ready('[data-testid="pending-changes-banner"]');
  assert.ok(await evaluate("document.querySelector('[data-testid=pending-changes-banner]').textContent.includes('太阳方位角') && document.querySelector('[data-testid=pending-changes-banner]').textContent.includes('51')"), "pending diff shows field-level azimuth_deg change");
  await press("#status");
  await keypress("z", 2);
  await expectGraph("document.querySelector('#status')?.dataset.state === 'ok'", "undo restores clean baseline signature");

  // Verify Orchestration mode: switches cleanly to 14/22 DAG editor, StrategyCard opens same Quick Editor, Dagre tidy works, returns to 7 modular nodes!
  await press('[data-workflow-edit-mode="orchestration"]');
  await ready('[data-canvas-action="tidy"]');
  await expectGraph("document.querySelectorAll('.workflow-node').length === 14", "orchestration mode opens 14 main-flow nodes");
  await setTimeout(380);
  await press('[data-parent-id="n15"][data-subnode-slot="solar.effective_area"]');
  await ready('[data-testid="strategy-quick-editor"]');
  await keypress("Escape");
  await expectGraph("!document.querySelector('[data-testid=strategy-quick-editor]')", "Escape closes orchestration quick strategy editor");
  await press('[data-canvas-action="toggle-steps"]');
  await expectGraph("document.querySelectorAll('.workflow-node').length === 22", "all 22 steps toggle works in orchestration mode");
  await press('[data-canvas-action="tidy"]');
  await press('[data-canvas-action="toggle-steps"]');
  await expectGraph("document.querySelectorAll('.workflow-node').length === 14", "returns cleanly to 14 main-flow nodes");
  await press('[data-workflow-edit-mode="engineering"]');
  await expectGraph("document.querySelectorAll('.workflow-module-node[data-module-id]').length === 7", "returns cleanly to 7 modular ReactFlow nodes");

  // 4. Sidebar collapse (`[`/`]`), drag-resize auto-collapse + >=512px center protection + double-click reset, Sankey + HeatBreakdown, Inspector backdrop/dirty guard.
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1280, height: 720, deviceScaleFactor: 1, mobile: false});
  await expectGraph(`(() => {
    const c = document.querySelector('[data-testid=workflow-execution]').getBoundingClientRect();
    const s = document.querySelector('[data-testid=workflow-dock]').getBoundingClientRect();
    return Boolean(document.querySelector('[data-testid=workflow-sidebar-resize]')) && s.width >= 360 && c.width >= 512;
  })()`, "1280x720 desktop layout protects >= 512px center stage");
  assert.equal(await evaluate("document.documentElement.scrollWidth"), 1280, "no horizontal overflow at 1280x720");
  const handle = await center('[data-testid="workflow-sidebar-resize"]');
  await drag(handle, {x: handle.x - 280, y: handle.y});
  await expectGraph("document.querySelector('.workflow-studio')?.dataset.autoCollapsedLeft === 'true' && document.querySelector('[data-testid=workflow-dock]').getBoundingClientRect().width >= 680", "widening right sidebar auto-collapses left rail");
  const movedHandle = await center('[data-testid="workflow-sidebar-resize"]');
  await mouse("mouseMoved", movedHandle);
  await page.request("Input.dispatchMouseEvent", {type: "mousePressed", ...movedHandle, button: "left", buttons: 1, clickCount: 1});
  await page.request("Input.dispatchMouseEvent", {type: "mouseReleased", ...movedHandle, button: "left", buttons: 0, clickCount: 1});
  await page.request("Input.dispatchMouseEvent", {type: "mousePressed", ...movedHandle, button: "left", buttons: 1, clickCount: 2});
  await page.request("Input.dispatchMouseEvent", {type: "mouseReleased", ...movedHandle, button: "left", buttons: 0, clickCount: 2});
  await expectGraph("Math.abs(document.querySelector('[data-testid=workflow-dock]').getBoundingClientRect().width - 440) <= 8", "double-click resets sidebar width to 440px");
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1440, height: 940, deviceScaleFactor: 1, mobile: false});
  await evaluate("(() => { const toggle = document.querySelector('[data-testid=toggle-case-rail]'); if (toggle?.getAttribute('aria-expanded') === 'false') toggle.click(); })()");

  // Switch to 6000 m ISA case -> HeatBreakdown tab -> verify interactive Sankey diagram + solar highlight & tab preservation.
  await evaluate("([...document.querySelectorAll('[data-workflow-case]')].find((el) => /ISA[^+\\-]*6000|ISA_6000|ISA-6000/i.test(el.dataset.workflowCase + ' ' + el.textContent)) || document.querySelector('[data-workflow-case]')).click()");
  await setDockTab("breakdown");
  await ready('[data-testid="workflow-sankey"]');
  assert.ok(await evaluate("document.querySelectorAll('[data-testid=workflow-sankey] .sankey-ribbon').length >= 6"), "interactive Sankey ribbons rendered");
  await click('[data-heat-node="n15"][data-port="solar_heat"]');
  await expectGraph("document.querySelector('[data-testid=aircraft-blueprint]')?.dataset.activeParts.includes('solar')", "clicking solar_heat floats solar rays on blueprint");
  assert.equal(await evaluate("document.querySelector('[data-dock-tab=\"breakdown\"]').getAttribute('aria-expanded')"), "true", "clicking heat item keeps breakdown tab active");
  await capture("workflow-v4-heat-breakdown.png");
  await click('[data-case-extreme="air_hot"]');
  await setDockTab("params");

  // Inspector backdrop close (on mod_wall showing BOTH insulation.effective + gap.transfer simultaneously!), and unsaved confirmation banner.
  await evaluate("document.querySelector('[data-module-id=\"mod_wall\"] [data-node-action=\"edit\"]').click()");
  await ready('[data-testid="workflow-ndv"]');
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=workflow-ndv] [data-strategy-section]').length"), 2, "mod_wall Inspector displays insulation.effective and gap.transfer together");
  await capture("workflow-v4-inspector.png");
  const outside = {x: 4, y: 4};
  await mouse("mouseMoved", outside);
  await mouse("mousePressed", outside, 1);
  await mouse("mouseReleased", outside);
  await expectGraph("!document.querySelector('[data-testid=workflow-ndv]')", "backdrop click closes unmodified inspector");

  await evaluate("document.querySelector('[data-module-id=\"mod_glazing_solar\"] [data-node-action=\"edit\"]').click()");
  await ready('[data-testid="workflow-ndv"] [data-strategy-id="side_independent"]');
  await press('[data-testid="workflow-ndv"] [data-strategy-id="side_independent"]');
  await mouse("mouseMoved", outside);
  await mouse("mousePressed", outside, 1);
  await mouse("mouseReleased", outside);
  await ready('.ndv-discard');
  await evaluate("[...document.querySelectorAll('.ndv-discard button')].find(b => b.textContent.includes('放弃修改')).click()");
  await expectGraph("!document.querySelector('[data-testid=workflow-ndv]')", "discard closes dirty inspector cleanly");

  // 5. Interactive 3D Envelope view: 48px single-row strip, 3D cube presets/drag/UA axis, editable table add/edit/delete + recalc + Appendix A.
  await click('[data-workflow-mode="envelope"]');
  await ready('[data-testid="workflow-envelope"]');
  await ready('[data-testid="envelope-3d"]');
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=workflow-envelope] select').length"), 0, "zero native <select> in envelope view");
  assert.equal(await evaluate("document.querySelectorAll('.envelope-kpi').length"), 3, "3 governing extreme chips rendered");
  assert.ok(await evaluate("Boolean(document.querySelector('[data-testid=envelope-zero-plane]'))"), "3D zero reference plane rendered");
  await capture("workflow-v4-envelope-3d.png");

  // Drag-rotate 3D cube and switch orthographic preset views & Z-axis UA mode via custom WorkflowSelect.
  const cubeSvg = '[data-testid="envelope-3d"] .ev-stage > svg';
  const cubeCenter = await center(cubeSvg);
  const beforeYaw = await evaluate(`document.querySelector(${JSON.stringify(cubeSvg)}).dataset.yaw`);
  assert.ok(beforeYaw !== undefined && beforeYaw !== "", "3D SVG exposes initial yaw");
  await drag(cubeCenter, {x: cubeCenter.x + 64, y: cubeCenter.y - 24});
  await expectGraph(`document.querySelector(${JSON.stringify(cubeSvg)}).dataset.yaw !== ${JSON.stringify(beforeYaw)}`, "3D cube rotates on drag");
  await press('[data-testid="envelope-3d"] [data-view="xz"]');
  await expectGraph(`document.querySelector(${JSON.stringify(cubeSvg)}).dataset.view === 'xz'`, "switches to X-Z temperature-heat projection");
  await pickSelect('[data-testid="envelope-3d"] [aria-label="Z 轴"]', "ua_total_w_k");
  await expectGraph("Boolean(document.querySelector('[data-testid=envelope-3d] button[title*=\"小温差\"]'))", "UA mode exposes robust scaling switch");
  await pickSelect('[data-testid="envelope-3d"] [aria-label="Z 轴"]', "total_w");
  await press('[data-testid="envelope-3d"] [data-view="3d"]');

  // Verify small-delta-T filter and inline Appendix A numerator breakdown.
  await click('[data-scope="small-delta"]');
  assert.equal(await evaluate("document.querySelectorAll('.envelope-table tbody tr[data-scenario-id]').length"), 10, "small-delta-T filter shows 10 rows");
  await click('.envelope-table tbody tr[data-small-delta="true"]');
  assert.ok(await evaluate("Boolean(document.querySelector('.em-appendix'))"), "small-delta-T row expands Appendix A breakdown");
  await click('[data-scope="all"]');

  // Add a custom scenario with intermediate altitude (1500 m), verify column sorting in edit mode, recalculate 83 cases, then delete and recalculate back to 82.
  await evaluate("[...document.querySelectorAll('.matrix-header button')].find(b => b.textContent.includes('编辑工况输入')).click()");
  await press('.envelope-table [data-sort="altitude_m"]');
  await expectGraph("document.querySelector('.envelope-table th[data-column=altitude_m]')?.getAttribute('aria-sort') === 'ascending'", "envelope editable table sorts ascending by altitude_m");
  await press('.envelope-table [data-sort="altitude_m"]');
  await expectGraph("document.querySelector('.envelope-table th[data-column=altitude_m]')?.getAttribute('aria-sort') === 'descending'", "envelope editable table sorts descending by altitude_m");
  await press('.envelope-table [data-sort="altitude_m"]');
  await expectGraph("document.querySelector('.envelope-table th[data-column=altitude_m]')?.getAttribute('aria-sort') === 'none'", "envelope editable table resets sort on 3rd click");
  await evaluate("[...document.querySelectorAll('.ev-actions button')].find(b => b.textContent.includes('新增工况')).click()");
  await expectGraph("document.querySelectorAll('.envelope-table tbody tr[data-scenario-id]').length === 83", "adding custom scenario grows table to 83");
  await evaluate(`(() => {
    const rows = document.querySelectorAll('.envelope-table tbody tr[data-scenario-id]');
    const alt = rows[rows.length - 1].querySelector('td[data-column="altitude_m"] input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(alt, '1500');
    alt.dispatchEvent(new Event('input', {bubbles: true}));
    alt.dispatchEvent(new Event('change', {bubbles: true}));
    alt.blur();
  })()`);
  const customCalcOffset = workflowResponses.length;
  await press('[data-workflow-action="recalculate-envelope"]');
  const customCalcResp = await nextResponse(customCalcOffset, "calculate");
  const customCalcBody = await responseBody(customCalcResp);
  assert.equal(customCalcResp.status, 200, "1500 m custom altitude calculates cleanly");
  assert.equal(customCalcBody.cases.length, 83);
  await evaluate("(() => { const btns = document.querySelectorAll('.envelope-table tbody tr[data-scenario-id] button[title=\"删除工况\"]'); btns[btns.length - 1].click(); })()");
  await expectGraph("document.querySelectorAll('.envelope-table tbody tr[data-scenario-id]').length === 82", "deleting custom scenario restores 82 rows");
  const restoreCalcOffset = workflowResponses.length;
  await press('[data-workflow-action="recalculate-envelope"]');
  assert.equal((await nextResponse(restoreCalcOffset, "calculate")).status, 200);
  await expectGraph("document.querySelector('#status')?.dataset.state === 'ok'", "82-case envelope restored");

  // Pivot back to canvas studio and verify all 4 formal exports (Word / HTML / CSV / JSON).
  await click('.table-action');
  await ready('[data-testid="workflow-canvas"] .react-flow');
  await verifyReports(downloadDir);
  console.log("Chrome verified: restored ReactFlow Canvas + CAD BlueprintMini icons, Sankey diagram, sliding tabs, custom WorkflowSelect, zero symbol scrollbars, right-dock tab preservation, refined Blueprint, Interactive 3D Envelope, and all 4 report exports.");

  // 6. V5 Multi-domain E2E + TNO Fleet Blueprint Catalog: open catalog, pick 78-seat 65-frame airliner, then switch to equipment_bay generic TNO rail!
  await press('[data-testid="tno-fleet-catalog-trigger"]');
  await ready('[data-testid="tno-fleet-catalog"]');
  assert.ok(await evaluate("document.querySelectorAll('[data-testid=tno-fleet-catalog] [data-catalog-preset]').length >= 5"), "TNO Fleet Catalog displays all discovered presets with CAD silhouettes");
  await capture("workflow-tno-catalog.png");
  await press('[data-catalog-preset="thermal_cabin/parametric-cabin/1/preset:airliner-78"]');
  await expectGraph("document.querySelector('#status')?.dataset.state === 'ok' && document.querySelector('#status')?.textContent.includes('13')", "78-seat airliner completes 13 ground & cruise cases via TNO Fleet Catalog");
  assert.equal(await evaluate("document.querySelectorAll('.left-rail-blueprint [data-cad-frame]').length"), 65, "left-rail CAD renders all 65 airliner frames");
  assert.ok(await evaluate("Boolean(document.querySelector('.left-rail-blueprint [data-cad-frame=\"5a\"]'))"), "left-rail CAD renders alphanumeric frame 5a");
  assert.ok(await evaluate("Boolean(document.querySelector('[data-testid=tno-add-entity-card]'))"), "parametric thermal rail shows bottom dashed + add-entity card");
  // P0-1 regression check: quick-add bulkhead, window & floor on 78-seat airliner -> backend resolve + calculate must succeed (HTTP 200 & status ok) -> Ctrl+Z restores!
  for (const kind of ["bulkhead", "window", "floor"]) {
    await evaluate("document.querySelector('[data-testid=tno-add-entity-card]')?.scrollIntoView({block: 'center'})");
    await press('[data-testid="tno-add-entity-card"]');
    await ready(`[data-tno-add-kind="${kind}"]`);
    await press(`[data-tno-add-kind="${kind}"]`);
    await expectGraph("document.querySelector('#status')?.dataset.state === 'dirty' && !document.querySelector('.project-message.is-error')", `quick-add ${kind} resolves cleanly without schema error`);
    const calcOffset = workflowResponses.length;
    await press(runButton);
    const calcResp = await nextResponse(calcOffset, "calculate");
    assert.equal(calcResp.status, 200, `quick-add ${kind} calculates cleanly with backend`);
    await expectGraph("document.querySelector('#status')?.dataset.state === 'ok'", `quick-add ${kind} reaches ok state`);
    await keypress("z", 2);
  }
  await press(runButton);
  await expectGraph("document.querySelector('#status')?.dataset.state === 'ok'", "78-seat airliner restored after quick-add regression");
  assert.equal(await evaluate("document.querySelectorAll('select, input[type=\"checkbox\"]').length"), 0, "zero native select/checkbox on 78-seat airliner");
  await evaluate("document.querySelector('[data-tno-line=\"wall-stack\"]')?.scrollIntoView({block: 'center'})");
  await mouse("mouseMoved", await center('[data-tno-line="wall-stack"]'));
  await ready('[data-testid="tno-hover-breakdown"]');
  await capture("workflow-tno-airliner78.png");
  await mouse("mouseMoved", {x: 4, y: 4});
  await evaluate("document.querySelector('[data-tno-line=\"airframe\"]')?.scrollIntoView({block: 'start'})");
  await capture("workflow-v5-airliner78.png");

  await switchProject("equipment_bay/equipment-bay-steady/1/equipment-bay-steady");
  await expectGraph("document.querySelector('#status')?.dataset.state === 'ok' && document.querySelector('[data-domain-id=\"equipment_bay\"]') !== null", "equipment_bay 2nd domain boots and calculates");
  assert.equal(await evaluate("document.querySelectorAll('.workflow-module-node[data-module-id]').length"), 4, "equipment_bay projects 4 manifest modules");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"aircraft-blueprint\"]')"), null, "equipment_bay hides aircraft blueprint");
  assert.ok(await evaluate("document.querySelectorAll('[data-testid=tno-production-rail] [data-tno-line]').length >= 3"), "equipment_bay renders generic manifest-driven TNO production lines");
  assert.ok(await evaluate("Boolean(document.querySelector('[data-testid=tno-add-entity-card]'))"), "equipment_bay shows bottom dashed + add-entity card");
  await mouse("mouseMoved", await center('[data-testid="tno-production-rail"] [data-tno-line]'));
  await ready('[data-testid="tno-hover-breakdown"]');
  await capture("workflow-tno-equipment-bay.png");
  await mouse("mouseMoved", {x: 4, y: 4});
  assert.equal(await evaluate("document.querySelectorAll('select, input[type=\"checkbox\"]').length"), 0, "zero native select/checkbox on equipment_bay");
  assert.equal(await evaluate("/驾驶舱|座舱|客舱/.test(document.querySelector('[data-testid=\"workflow-workbench\"]').textContent)"), false, "zero cabin terminology leaked into equipment_bay");
  await capture("workflow-v5-equipment-bay.png");
  console.log("Chrome verified V5 multi-domain + TNO CAD Production-Line Rail, HOI4 Hover Breakdown, Fleet Catalog, 78-seat airliner & equipment_bay.");
  await switchProject("v1");
  await ready("#calculate");
  await click('#calculate');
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
  await click('button[aria-label^="查看参数"][aria-label$="驾驶舱"]');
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
  await eventually(() => evaluate("document.querySelector('#status')?.dataset.state === 'ok'"), "v2 reload");
  await switchProject("v1");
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
      assert.equal(await evaluate("document.querySelectorAll('main details, main summary').length"), 0);
      await capture("workbench-polished-wall.png");
      await click('button[aria-label^="查看记录"][aria-label$="迭代记录"]');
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
  rmSync(resolve(downloadDir, "thermal-load-report.docx"), {force: true});
  await click('[data-export="docx"]');
  await eventually(() => existsSync(resolve(downloadDir, "thermal-load-report.docx")), "downloaded Word report");
  assert.equal(readFileSync(resolve(downloadDir, "thermal-load-report.docx")).subarray(0, 2).toString(), "PK");
  rmSync(resolve(downloadDir, "thermal-load-results.csv"), {force: true});
  await click('[data-export="csv"]');
  await eventually(() => existsSync(resolve(downloadDir, "thermal-load-results.csv")), "downloaded results CSV");
  assert.equal(readFileSync(resolve(downloadDir, "thermal-load-results.csv"), "utf8").trim().split(/\r?\n/).length, 13);
  rmSync(resolve(downloadDir, "thermal-load-calculation.html"), {force: true});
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
  await click('button[aria-label^="查看过程"][aria-label$="太阳辐射"]');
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
  assert.equal(await evaluate("document.querySelectorAll('#case-nav select').length"), 0);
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
  console.log("Chrome verified zero uncaught exceptions and zero console errors.");
  console.log("Chrome passed: scenario branches, zone references, version snapshots, load checks, equation navigation, imports and exports, and narrow viewports.");
  console.log("Chrome passed: 82 cases, strategies, disabled loads and all four conveyor exports.");
} catch (error) {
  if (page) {
    if (process.env.WORKFLOW_SCREENSHOTS === "1") {
      const {data} = await page.request("Page.captureScreenshot", {format: "png"});
      writeFileSync(resolve(repository, "tmp", "workflow-failure.png"), Buffer.from(data, "base64"));
    }
    const state = await page.request("Runtime.evaluate", {
      expression: "({status:document.querySelector('#status')?.textContent, dialog:document.querySelector('#dialog-error,.wf-error')?.textContent, location:location.href, zoom:document.querySelector('.wf-bottom span')?.textContent, initial:window.beforeTransform, transform:window.flowViewport?.style.transform})",
      returnByValue: true,
    });
    console.error(state.result.value);
  }
  console.error(serverError.slice(-3000));
  throw error;
} finally {
  let cleanupError;
  try {
    page?.close();
    if (processSession) {
      await Promise.race([processSession.request("Browser.close"), setTimeout(700, undefined, {ref: false})]);
      processSession.close();
    } else {
      await stopChild(browser, "Chrome");
    }
    if (!(await waitForExit(browser, 2200))) await stopChild(browser, "Chrome");
    await stopChild(server, "workbench server");
    removeScratchDirectory(scratch);
    if (process.env.KEEP_BROWSER_TMP !== "1") assert.equal(existsSync(scratch), false, "temporary profile removed");
  } catch (error) {
    cleanupError = error;
    console.error("Browser cleanup failed", error);
  }
  if (cleanupError) throw cleanupError;
}
