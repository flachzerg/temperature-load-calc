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
    }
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

  /** Switch top-level project between v2 workflow and v1 classic. @param {string} value */
  async function switchProject(value) {
    await ready('[data-testid="project-switcher"]');
    await evaluate(`(() => {
      const sel = document.querySelector('[data-testid="project-switcher"]');
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
      setter.call(sel, ${JSON.stringify(value)});
      sel.dispatchEvent(new Event('change', {bubbles: true}));
    })()`);
  }

  /** Ensure a Bottom Dock tab is open (or closed when tab is null). @param {string | null} tab */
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
    const inEnvelope = await evaluate("document.querySelector('[data-workflow-mode=envelope]')?.getAttribute('aria-pressed') === 'true'");
    if (inEnvelope) {
      await press('[data-workflow-mode="studio"]');
      await ready('[data-testid="workflow-dock"]');
    }
    await setDockTab("export");
    await ready("[data-export-scope=envelope]");
    await press("[data-export-scope=envelope]");
    for (const [format, filename] of [["docx", "thermal-load-report.docx"], ["html", "thermal-load-calculation.html"],
      ["csv", "thermal-load-results.csv"], ["json", "workflow-result.json"]]) {
      const card = "[data-report-format=" + format + "]";
      await evaluate("document.querySelector(" + JSON.stringify(card) + ").scrollIntoView({block:'center'})");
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
      if (format === "html" && !runId) assert.match(data.toString("utf8"), /side_independent/);
      if (format === "json") {
        const result = JSON.parse(data.toString("utf8"));
        assert.equal(result.cases.length, 82);
        if (runId) assert.equal(result.run_id, runId);
      }
    }
    await setDockTab(null);
  }

  const hotId = "air-ISAplus35-0";
  const runButton = '[data-workflow-action="run"]';
  const saveButton = "[data-ndv-action=save]";
  const cancelButton = "[data-ndv-action=cancel]";
  const formulaInput = "[name=expression]";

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
      "workflow response for " + route, 15000);
  }

  /** Run a full batch from the visible button and retain its raw physical data. */
  async function runBatch() {
    const offset = workflowResponses.length;
    await press(runButton);
    const entry = await nextResponse(offset, "calculate");
    const run = await responseBody(entry);
    assert.equal(entry.status, 200, run.error);
    assert.equal(run.cases.length, 82);
    assert.equal(run.active_case_id, hotId);
    assert.ok(run.run_id && !run.run_id.startsWith("preview-"));
    await expectGraph("document.querySelector('#status').dataset.state === 'ok'", "calculation rendered");
    return {run, point: run.active_case_detail, request: await submitted(entry)};
  }

  /** Compare unrounded backend scalars without relying on card text. @param {number} actual @param {number} expected @param {string} label */
  function closeWatts(actual, expected, label) {
    assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-7, `${label}: ${actual} vs ${expected} W`);
  }

  /** Return the visible graph state including all positions and the undo/redo availability. */
  async function graphState() {
    return evaluate(`({
      nodes:[...document.querySelectorAll('[data-node-id]')].map(n => [n.dataset.nodeId,n.closest('.react-flow__node').style.transform]),
      edges:[...document.querySelectorAll('.react-flow__edge-metric')].map(e => e.dataset.id).sort(),
      undo:!document.querySelector('[data-canvas-action=undo]').disabled,
      redo:!document.querySelector('[data-canvas-action=redo]').disabled,
      transform:document.querySelector('.react-flow__viewport').style.transform
    })`);
  }

  /** Locate a hit-testable point on the selected SVG path, away from overlapping connectors. @param {string} id */
  async function hoverEdge(id) {
    const point = await evaluate(`(() => {
      const edge = document.querySelector('.react-flow__edge[data-id="${id}"]');
      const path = edge.querySelector('.react-flow__edge-path');
      for (const fraction of [.5,.4,.55,.3,.7,.2,.8,.1,.9]) {
        const point = path.getPointAtLength(path.getTotalLength() * fraction).matrixTransform(path.getScreenCTM());
        if (document.elementFromPoint(point.x,point.y)?.closest('.react-flow__edge') === edge) return {x:point.x,y:point.y};
      }
    })()`);
    assert.ok(point, "edge is reachable: " + id);
    await mouse("mouseMoved", point);
    await ready('[data-edge-tools="' + id + '"]');
  }

  /** Open the inspector from the physical card's hover controls. @param {string} selector */
  async function inspectNode(selector) {
    await mouse("mouseMoved", await center(selector));
    await ready(selector + " .wf-node-tools");
    await press(selector + " [data-node-action=edit]");
    await ready("[data-testid=workflow-ndv]");
  }

  /** Save a staged edit and wait for authoritative plan acceptance. */
  async function saveEdit() {
    const offset = workflowResponses.length;
    await press(saveButton);
    const entry = await nextResponse(offset, "plan");
    const report = await responseBody(entry);
    assert.equal(entry.status, 200, report.error);
    assert.equal(report.valid, true);
    await expectGraph("!document.querySelector('[data-testid=workflow-ndv]')", "inspector closed after successful save");
  }

  /** Return the current draft to the baseline through the actual history controls. @param {number} count */
  async function restoreNodes(count) {
    for (let i = 0; i < 16 && (await graphState()).nodes.length > count; i++) await press(undoButton);
    const state = await graphState();
    assert.equal(state.nodes.length, count);
    assert.equal(state.edges.length, originalEdges);
  }

  // Default startup enters v2 studio directly with 2 main views and 14 main flow cards.
  await eventually(() => evaluate("document.querySelector('#status')?.dataset.state === 'ok' && document.querySelector('#status').textContent.includes('82')"), "real workflow 82-case calculation");
  assert.equal(workflowResponses.some((item) => item.url.includes("/api/workflow/calculate") && item.status === 200), true);
  await eventually(() => evaluate("Boolean(document.querySelector('[data-testid=workflow-execution]'))"), "workflow studio view");
  assert.equal(await evaluate("document.querySelector('[data-testid=project-switcher]').value"), "v2");
  assert.equal(await evaluate("document.querySelectorAll('[data-workflow-mode]').length"), 2);
  assert.equal(await evaluate("document.querySelectorAll('[data-node-id]').length"), 14);
  assert.ok(await evaluate("Boolean(document.querySelector('[data-node-id=n07] .blueprint-mini')) && getComputedStyle(document.querySelector('[data-node-id=n07] .blueprint-mini')).pointerEvents === 'none'"), "CAD mini blueprint rendered with pointer-events none");
  assert.equal(await evaluate("document.querySelectorAll('.workflow-handle-slot').length > 0"), true);
  assert.equal(await evaluate("!document.body.textContent.includes(String.fromCodePoint(0x00b7))"), true);
  // Verify 1280x720 desktop layout renders full-height canvas alongside Limix-style resizable right sidebar.
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1280, height: 720, deviceScaleFactor: 1, mobile: false});
  await expectGraph("document.querySelector('[data-testid=workflow-canvas]').getBoundingClientRect().height >= 600", "1280x720 canvas full height >= 600px");
  await expectGraph(`(() => {
    const c = document.querySelector('[data-testid=workflow-canvas]').getBoundingClientRect();
    const s = document.querySelector('[data-testid=workflow-dock]').getBoundingClientRect();
    const r = document.querySelector('[data-testid=workflow-sidebar-resize]');
    return !!r && r.getAttribute('role') === 'separator' && s.left >= c.right - 2 && s.width >= 280 && s.height >= 600;
  })()`, "right sidebar sits beside canvas with vertical splitter");
  assert.equal(await evaluate("document.documentElement.scrollWidth"), 1280, "no horizontal overflow at 1280x720");
  await capture("studio-1280x720.png");
  // Drag the Limix-style separator to widen the right sidebar, double-click to reset, and verify collapse/expand rail.
  const widthBefore = await evaluate("document.querySelector('[data-testid=workflow-dock]').getBoundingClientRect().width");
  const handle = await center('[data-testid="workflow-sidebar-resize"]');
  await mouse("mouseMoved", handle);
  await mouse("mousePressed", handle, 1);
  await mouse("mouseMoved", {x: handle.x - 110, y: handle.y}, 1);
  await mouse("mouseReleased", {x: handle.x - 110, y: handle.y});
  await expectGraph(`document.querySelector('[data-testid=workflow-dock]').getBoundingClientRect().width >= ${Math.round(widthBefore + 80)}`, "dragging splitter widens right sidebar");
  const movedHandle = await center('[data-testid="workflow-sidebar-resize"]');
  await mouse("mouseMoved", movedHandle);
  await page.request("Input.dispatchMouseEvent", {type: "mousePressed", ...movedHandle, button: "left", buttons: 1, clickCount: 1});
  await page.request("Input.dispatchMouseEvent", {type: "mouseReleased", ...movedHandle, button: "left", buttons: 0, clickCount: 1});
  await page.request("Input.dispatchMouseEvent", {type: "mousePressed", ...movedHandle, button: "left", buttons: 1, clickCount: 2});
  await page.request("Input.dispatchMouseEvent", {type: "mouseReleased", ...movedHandle, button: "left", buttons: 0, clickCount: 2});
  await expectGraph("Math.abs(document.querySelector('[data-testid=workflow-dock]').getBoundingClientRect().width - 380) <= 6", "double-click resets sidebar width to default");
  await press('[data-testid="toggle-right-sidebar"]');
  await expectGraph("document.querySelector('[data-testid=workflow-dock]').dataset.expanded === 'false' && document.querySelector('[data-testid=workflow-dock]').getBoundingClientRect().width <= 48", "right sidebar collapses to slim rail");
  await press('[data-dock-tab="trace"]');
  await expectGraph("document.querySelector('[data-testid=workflow-dock]').dataset.expanded === 'true' && document.querySelector('[data-testid=workflow-dock]').getBoundingClientRect().width >= 360", "right sidebar expands from rail");
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1440, height: 940, deviceScaleFactor: 1, mobile: false});
  await press("[data-canvas-action=fit]");
  await capture("workflow-canvas.png");
  await setDockTab(null);
  // Verify 14/22 toggle exposes reference nodes without fake disable buttons on pure display nodes.
  await press("[data-canvas-action=toggle-steps]");
  await expectGraph("document.querySelectorAll('[data-node-id]').length === 22", "all 22 steps shown");
  assert.equal(await evaluate("document.querySelectorAll('[data-node-id=n01] [data-node-action=toggle]').length"), 0, "pure display n01 hides fake disable button");
  assert.equal(await evaluate("document.querySelectorAll('[data-node-id=n01] .workflow-handle-output, [data-node-id=n05] .workflow-handle-input').length"), 0, "portless steps cannot send an unregistered order-only link");
  await press("[data-canvas-action=toggle-steps]");
  await expectGraph("document.querySelectorAll('[data-node-id]').length === 14", "back to 14 main steps");
  await setTimeout(350);
  console.log("Chrome verified: default v2 startup, 1280x720 grid, 14/22 view toggle and CAD mini blueprints.");
  const mainNode = "[data-node-id=n15]";
  const childNode = '[data-parent-id=n15][data-subnode-slot="solar.transmittance"]';
  const viewport = "document.querySelector('.react-flow__viewport')";
  const formulaNode = '[data-node-type="custom.formula"]';
  const heatNode = '[data-node-type="custom.heat_source"]';
  const undoButton = "[data-canvas-action=undo]";
  const redoButton = "[data-canvas-action=redo]";
  const graphEdges = "document.querySelectorAll('.react-flow__edge-metric').length";
  const originalEdges = await evaluate(graphEdges);
  assert.ok(originalEdges > 10, "real metric edges rendered");
  const initial = await responseBody(workflowResponses.find(item => item.url.endsWith("/calculate")));
  const baselineCase = initial.cases.find(item => item.scenario_id === hotId);
  const baseline = baselineCase.total_w;
  const baselineCockpit = baselineCase.cockpit_w;
  const baselineCabin = baselineCase.cabin_w;
  assert.equal(baseline.toFixed(2), "6946.85");
  await click('[data-workflow-case="' + hotId + '"]');
  await hoverEdge("e19_20");
  await press('[data-edge-tools=e19_20] [aria-label="断开连线"]');
  await expectGraph(graphEdges + " === " + (originalEdges - 1), "disconnect personnel collector");
  const disconnected = await runBatch();
  assert.equal(disconnected.point.total_w.toFixed(2), "5217.25");
  closeWatts(baseline - disconnected.point.total_w, 1729.6, "personnel edge");
  assert.ok(!disconnected.point.sankey.sources.some(row => row.id === "personnel"));
  await press(undoButton);
  await ready('.react-flow__edge[data-id="e19_20"]');
  closeWatts((await runBatch()).point.total_w, baseline, "personnel restored");

  await press('[data-parent-id=n18][data-subnode-slot="partition.transfer"]');
  await ready("[data-testid=workflow-ndv]");
  const outside = {x: 3, y: 3};
  await mouse("mouseMoved", outside);
  await mouse("mousePressed", outside, 1);
  await mouse("mouseReleased", outside);
  await expectGraph("!document.querySelector('.ndv-dialog')", "backdrop click closes inspector");
  await press('[data-parent-id=n18][data-subnode-slot="partition.transfer"]');
  const frontOnly = '[data-strategy-id="endwall_b1_4frame"]';
  await ready(frontOnly);
  await mouse("mouseMoved", await center(frontOnly));
  const tip = '.strategy-detail[role=tooltip]';
  await ready(tip);
  assert.ok(await evaluate(`(() => {
    const el = document.querySelector('${tip}'), rect = el.getBoundingClientRect();
    return ['endwall_b1_4frame', '物理方法说明', '适用条件与假设', '引用来源', '3.8', '26 框'].every(s => el.textContent.includes(s))
      && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth && rect.bottom <= innerHeight
      && el.contains(document.elementFromPoint(rect.left+8, rect.top+8));
  })()`), "visible strategy explanation and traceable reference");
  await mouse("mouseMoved", outside);
  await expectGraph("!document.querySelector('.strategy-detail')", "strategy details dismiss on leave");
  await evaluate("document.querySelector('[data-strategy-id=endwall_b1_26frame_pressurized]').focus()");
  await keypress("Tab");
  await ready(tip);
  assert.ok(await evaluate("document.querySelector('.strategy-detail').textContent.includes('endwall_b1_4frame')"));
  await page.request("Emulation.setDeviceMetricsOverride", {width: 390, height: 620, deviceScaleFactor: 1, mobile: false});
  await evaluate(`document.querySelector('${frontOnly}').scrollIntoView({block:'center'})`);
  await expectGraph(`(() => {
    const el = document.querySelector('${tip}'), rect = el.getBoundingClientRect();
    return document.querySelector('.ndv-columns').scrollTop > 0 && rect.left >= 0 && rect.top >= 0
      && rect.right <= innerWidth && rect.bottom <= innerHeight && el.contains(document.elementFromPoint(rect.left+12,rect.bottom-12));
  })()`, "keyboard details remain in narrow viewport after modal scroll");
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1440, height: 940, deviceScaleFactor: 1, mobile: false});
  await press(frontOnly);
  await ready(".ndv-header [role=status]");
  await mouse("mouseMoved", outside);
  await expectGraph("!document.querySelector('.strategy-detail')", "pointer selection releases the output column on leave");
  const upstreamSkin = '.ndv-inputs [data-jump-node=n17]';
  await expectGraph(`/skin_temperature → skin_temperature.*°C/.test(document.querySelector('${upstreamSkin}')?.textContent || '')`, "upstream skin link shows live temperature");
  await press(upstreamSkin);
  await ready('[data-strategy-id=flight_recovery_table_v1].selected');
  assert.equal(await evaluate("document.querySelector('.ndv-title p').textContent"), "environment.skin_solar");
  await press('.ndv-output [data-jump-node=n18]');
  await ready('[data-strategy-id=endwall_b1_26frame_pressurized].selected');
  assert.equal(await evaluate("document.querySelector('.ndv-title p').textContent"), "partition.endwall");
  console.log("Chrome verified: backdrop, hover and keyboard strategy references, two-way navigation and strategy reset.");
  await press('[data-strategy-id="endwall_b1_4frame"]');
  await press(".compare-toggle input");
  await saveEdit();
  const partition = await runBatch();
  const difference = partition.run.ab_comparison;
  assert.equal(difference.interface_id, "partition.transfer");
  assert.equal(difference.strategy_a.id, "endwall_b1_4frame");
  assert.equal(difference.strategy_b.id, "endwall_b1_26frame_pressurized");
  assert.ok(Number.isFinite(difference.delta_total_w) && difference.delta_total_w !== 0);
  closeWatts(difference.delta_total_w, baseline - partition.point.total_w, "rear partition A/B");
  await press(undoButton);
  closeWatts((await runBatch()).point.total_w, baseline, "partition restored");
  console.log("Chrome verified: personnel -1729.6 W and a nonzero partition strategy delta.");
  await ready(childNode);
  const before = await center(mainNode);
  const beforeChild = await center(childNode);
  await evaluate(`window.flowViewport = ${viewport}; window.beforeTransform = window.flowViewport.style.transform; true`);
  await mouse("mouseMoved", before);
  await ready("[data-testid=formula-hover] math");
  assert.equal(await evaluate("document.querySelector('[data-testid=formula-hover] math').namespaceURI"), "http://www.w3.org/1998/Math/MathML");
  assert.ok(await evaluate("document.querySelectorAll('.wf-muted-node').length > 0 && document.querySelectorAll('.wf-active').length > 0"));
  await capture("workflow-hover.png");
  await drag(before, {x:before.x + 40, y:before.y + 18});
  await expectGraph("!document.querySelector('[data-canvas-action=undo]').disabled", "commit node drag");
  const moved = await center(mainNode);
  const movedChild = await center(childNode);
  assert.ok(Math.abs(moved.x - before.x) > 25, "node moved in execute mode");
  assert.ok(Math.abs((movedChild.x - beforeChild.x) - (moved.x - before.x)) < 1, "strategy follows parent horizontally");
  assert.ok(Math.abs((movedChild.y - beforeChild.y) - (moved.y - before.y)) < 1, "strategy follows parent vertically");
  await press(mainNode);
  await click(".workflow-case-row:not(.selected)");
  assert.ok(await evaluate(`window.flowViewport === ${viewport} && window.beforeTransform === window.flowViewport.style.transform`), "selection and case change retain camera and DOM identity");
  assert.ok(Math.abs((await center(mainNode)).x - moved.x) < 1, "layout survives overlay refresh");
  await setDockTab("export");
  assert.ok(await evaluate("document.querySelectorAll('.wf-report:enabled').length === 4"), "moving does not invalidate results");
  await setDockTab(null);
  await drag(moved, {x:moved.x - 28, y:moved.y + 4});
  assert.ok(Math.abs((await center(mainNode)).x - moved.x) > 12, "node moved in studio mode");
  await press("[data-canvas-action=tidy]");
  await expectGraph(`Math.abs(document.querySelector('[data-node-id=n15]').getBoundingClientRect().left + document.querySelector('[data-node-id=n15]').getBoundingClientRect().width / 2 - ${before.x}) < 2`, "dagre tidy restores deterministic layer");
  // Verify dynamic CAD cross-sections and live strategy preview on n07, n12, n15.
  await inspectNode("[data-node-id=n07]");
  await ready('[data-section="structure.skin_band"] svg');
  assert.ok(await evaluate("document.querySelector('[data-section=\"structure.skin_band\"]').textContent.includes('代表分带')"), "n07 CAD section labels specific band");
  const nomOffset = workflowResponses.length;
  await press('[data-strategy-id="nominal"]');
  assert.equal((await nextResponse(nomOffset, "calculate")).status, 200);
  await expectGraph("document.querySelector('[data-section=\"structure.skin_band\"]').textContent.includes('名义隔热厚度')", "n07 CAD section updates on live strategy preview");
  await capture("cad-inspector-n07.png");
  await press(cancelButton);
  await inspectNode("[data-node-id=n12]");
  await ready('[data-section="floor.solve"] svg');
  const floorOffset = workflowResponses.length;
  await press('[data-strategy-id="legacy_series_floor"]');
  assert.equal((await nextResponse(floorOffset, "calculate")).status, 200);
  await expectGraph("Boolean(document.querySelector('[data-section=\"floor.solve\"] .bp-omitted'))", "n12 legacy floor dims fin path while retaining double cavity");
  await press(cancelButton);
  console.log("Chrome verified: Dagre tidy-up and dynamic CAD cross-sections with live strategy preview.");
  // Test a non-default camera so an accidental fitView cannot pass by matching the initial transform.
  const initialZoom = await evaluate("document.querySelector('.wf-bottom span').textContent");
  await press("[data-canvas-action=zoom-in]");
  await expectGraph("document.querySelector('.wf-bottom span').textContent !== " + JSON.stringify(initialZoom), "zoom in");
  const panStart = await evaluate(`(() => {
    const r = document.querySelector(".workflow-canvas").getBoundingClientRect();
    return {x:r.left + 65, y:r.top + 48};
  })()`);
  const zoomedCamera = await evaluate("window.flowViewport.style.transform");
  await drag(panStart, {x:panStart.x + 45, y:panStart.y + 25});
  const pannedCamera = await evaluate("window.flowViewport.style.transform");
  assert.notEqual(pannedCamera, zoomedCamera, "native pane drag pans the camera");
  await press(mainNode);
  await click(".workflow-case-row:not(.selected)");
  await expectGraph("!!document.querySelector('.workflow-node-selected')", "node remains selected on case switch");
  assert.equal(await evaluate("window.flowViewport.style.transform"), pannedCamera, "non-default camera is preserved");
  await press("[data-canvas-action=fit]");
  await expectGraph("document.querySelector('.wf-bottom span').textContent === " + JSON.stringify(initialZoom), "fit restores zoom");
  await press("[data-canvas-action=minimap]");
  await ready(".react-flow__minimap");
  await press("[data-canvas-action=minimap]");
  await expectGraph("!document.querySelector('.react-flow__minimap')", "minimap toggle off");
  await press(childNode);
  await ready("[data-testid=workflow-ndv]");
  assert.equal(await evaluate("document.querySelector('.slot-tabs .active')?.dataset.slotId"), "solar.transmittance");
  await press("[data-ndv-action=cancel]");
  await press("[data-canvas-action=add]");
  await ready("[data-testid=node-creator]");
  await capture("workflow-creator.png");
  assert.ok(await evaluate(`document.querySelector('[data-add-type="loads.personnel"]:disabled')?.textContent.includes('画布中已有')`));
  assert.ok(await evaluate("document.querySelector('[data-node-id=n19] [data-node-action=copy]').disabled"));
  assert.ok(await evaluate("document.querySelector('[data-node-id=n22] [data-node-action=copy]').disabled === false"));
  await fill('[aria-label="搜索节点"]', "公式");
  assert.equal(await evaluate("document.querySelectorAll('[data-add-type]').length"), 1);
  await press('[data-add-type="custom.formula"]');
  await ready(formulaNode);
  await setDockTab("export");
  assert.equal(await evaluate("document.querySelectorAll('.wf-report:disabled').length"), 4);
  await setDockTab(null);
  await press(formulaNode + " [data-node-action=edit]");
  await ready("[name=expression]");
  const failedInput = workflowResponses.length;
  await fill(formulaInput, "9**9**9");
  const invalidPreview = await nextResponse(failedInput, "calculate");
  assert.equal(invalidPreview.status, 422);
  const formulaId = await evaluate("document.querySelector(" + JSON.stringify(formulaNode) + ").dataset.nodeId");
  assert.equal((await responseBody(invalidPreview)).node_id, formulaId);
  await ready("[name=expression][aria-invalid=true]");
  await ready(formulaNode + ".is-error [data-state=error]");
  const failedSave = workflowResponses.length;
  await press(saveButton);
  assert.equal((await nextResponse(failedSave, "plan")).status, 422);
  await ready("[data-testid=save-error]");
  await fill(formulaInput, "42");
  assert.ok(await evaluate("!document.querySelector('[data-testid=save-error],.ndv-dialog .wf-error,.workflow-node.is-error')"));
  assert.equal(await evaluate("document.querySelector('[name=expression]').getAttribute('aria-invalid')"), "false");
  console.log("Chrome verified: 422 preview and plan diagnostics cleared on input.");
  await fill("[name=label]", "E2E 公式热流");
  await fill("[name=expression]", "0.02 * ");
  await evaluate("document.querySelector('[name=expression]').setSelectionRange(7,7)");
  await click('[data-variable="structural_w"]');
  assert.equal(await evaluate("document.querySelector('[name=expression]').value"), "0.02 * structural_w");
  await ready(".ndv-output .trace-output-grid b");
  assert.ok(await evaluate("document.querySelector('.ndv-output .trace-output-grid b').textContent.includes('W')"));
  await capture("workflow-custom.png");
  await press("[data-ndv-action=save]");
  await ready('[data-node-title="E2E 公式热流"]');
  await keypress("z", 2);
  await expectGraph("!document.querySelector('[data-node-title=\"E2E 公式热流\"]')", "undo custom formula edit");
  await keypress("z", 10);
  await ready('[data-node-title="E2E 公式热流"]');
  await press(undoButton);
  await press(undoButton);
  await expectGraph("!document.querySelector('[data-node-type=\"custom.formula\"]')", "undo creation");
  await press(redoButton);
  await ready(formulaNode);
  await keypress("y", 2);
  await ready('[data-node-title="E2E 公式热流"]');
  await press("[data-canvas-action=add]");
  await ready('[data-add-type="custom.heat_source"]');
  await press('[data-add-type="custom.heat_source"]');
  await ready(heatNode);
  await press(heatNode + " [data-node-action=edit]");
  await ready("[name=cockpit_w]");
  await fill("[name=label]", "E2E 机载设备");
  await fill("[name=cockpit_w]", "123.5");
  await fill("[name=cabin_w]", "200");
  await press("[data-ndv-action=save]");
  await ready('[data-node-title="E2E 机载设备"]');
  await drag(await center(heatNode + " [data-handleid=value]"), await center(formulaNode + " .workflow-handle-input"));
  await expectGraph(graphEdges + " === " + (originalEdges + 1), "direct heat-to-formula connection");
  await press('[data-workflow-action="run"]');
  await expectGraph("document.querySelector('#status').dataset.state === 'ok' && document.querySelector('#status').textContent.includes('82')", "custom full envelope calculation");
  assert.ok(await evaluate("document.querySelector('[data-node-title=\"E2E 机载设备\"] .wf-node-text small').textContent.includes('323.5')"), "actual heat output");
  await press(undoButton);
  await expectGraph(graphEdges + " === " + originalEdges, "undo connection");
  await click('[data-workflow-case="' + hotId + '"]');
  await inspectNode(heatNode);
  await fill("[name=cockpit_w]", "250");
  await fill("[name=cabin_w]", "150");
  await saveEdit();
  const heatId = await evaluate("document.querySelector(" + JSON.stringify(heatNode) + ").dataset.nodeId");
  const portAddress = heatId + ".cockpit_w";
  const portAlias = heatId + "__cockpit_w";
  await drag(await center(heatNode + " [data-handleid=cockpit_w]"), await center(formulaNode + " .workflow-handle-input"));
  await expectGraph(graphEdges + " === " + (originalEdges + 1), "wire cockpit port");
  await inspectNode(formulaNode);
  const chip = '[data-variable="' + portAlias + '"]';
  await ready(chip);
  await expectGraph(`document.querySelector('${chip}').textContent.includes("250 W")`, "selected upstream cockpit value");
  const appliedExpression = await evaluate("document.querySelector('[name=expression]').value");
  await drag(await center("[name=expression]"), outside);
  assert.ok(await evaluate("Boolean(document.querySelector('.ndv-dialog[open]'))"), "dragging out preserves editor");
  await fill("[name=expression]", "12345");
  await press(`.ndv-inputs [data-jump-node="${heatId}"]`);
  await ready('[name=cockpit_w]');
  assert.equal(await evaluate("document.querySelector('[name=cockpit_w]').value"), "250");
  await press(`.ndv-output [data-jump-node="${formulaId}"]`);
  await ready(chip);
  assert.equal(await evaluate("document.querySelector('[name=expression]').value"), appliedExpression);
  console.log("Chrome verified: drag-out guard, formula jump and unsaved expression reset.");
  await evaluate("document.querySelector('[name=expression]').select()");
  await press(chip);
  assert.equal(await evaluate("document.querySelector('[name=expression]').value"), portAlias);
  await expectGraph("document.querySelector('.ndv-output .trace-output-grid b')?.textContent === '250 W'", "exact 250 W preview");
  await saveEdit();
  const ports = await runBatch();
  const wire = ports.request.workflow.edges.find(edge => edge.from === portAddress && edge.to === formulaId + ".input");
  assert.ok(wire, "submitted edge preserves the source and target ports");
  const formulaTrace = ports.point.node_traces[formulaId];
  closeWatts(ports.point.node_traces[heatId].outputs[0].value, 400, "full heat source");
  closeWatts(formulaTrace.substitutions.find(term => term.name === portAlias)?.value, 250, "bound cockpit variable");
  closeWatts(formulaTrace.outputs[0].value, 250, "formula reads only the wired port");
  closeWatts(ports.point.graph_overlay.edges[wire.id].heat_w, 250, "edge overlay");
  closeWatts(ports.point.total_w - baseline, 650, "heat source plus selected port");
  await hoverEdge(wire.id);
  await ready('[data-edge-from="' + portAddress + '"]');
  const label = await evaluate(`document.querySelector('[data-edge-from="${portAddress}"]').textContent`);
  assert.match(label, /cockpit_w.*250 W/);
  console.log("Chrome verified: 250 W cockpit port, 400 W source, matching chip, edge, substitution and output.");

  await press("[data-canvas-action=add]");
  await ready("[data-testid=node-creator]");
  await fill('[aria-label="搜索节点"]', "电子设备");
  await press('[data-add-type="loads.equipment"]');
  const device = '[data-node-type="loads.equipment"]:not([data-node-id=n22])';
  await ready(device);
  const deviceId = await evaluate("document.querySelector(" + JSON.stringify(device) + ").dataset.nodeId");
  await inspectNode(device);
  await fill("[name=label]", "E2E 分舱设备");
  await fill("[name=cockpit_w]", "160");
  await fill("[name=cabin_w]", "340");
  await saveEdit();
  const deviceRun = await runBatch();
  closeWatts(deviceRun.point.total_w - ports.point.total_w, 500, "500 W equipment");
  closeWatts(deviceRun.point.cockpit_w - ports.point.cockpit_w, 160, "equipment cockpit");
  closeWatts(deviceRun.point.cabin_w - ports.point.cabin_w, 340, "equipment cabin");
  closeWatts(deviceRun.point.node_traces[deviceId].outputs[0].value, 500, "new device trace");
  closeWatts(deviceRun.point.node_traces.n22.outputs[0].value, 0, "original device stays disabled");
  assert.ok(deviceRun.request.workflow.edges.some(e => e.from === deviceId + ".equipment_heat" && e.to === "n20.heat_terms"));
  await mouse("mouseMoved", await center(device));
  await ready(device + " .wf-node-tools");
  await press(device + " [data-node-action=copy]");
  await expectGraph("document.querySelectorAll('[data-node-type=\"loads.equipment\"]').length === 3", "equipment can be duplicated");
  await press(undoButton);
  await expectGraph("document.querySelectorAll('[data-node-type=\"loads.equipment\"]').length === 2", "undo device copy");
  const traceOffset = workflowResponses.length;
  await click('[data-workflow-case="ground-ISA-0"]');
  await inspectNode(device);
  await expectGraph("document.querySelector('.ndv-output .trace-output-grid b')?.textContent === '500 W'", "second case device trace");
  const traceRequests = workflowResponses.slice(traceOffset).filter(r => r.url.endsWith("/trace"));
  assert.ok(traceRequests.length > 0, "a fresh case must retrieve the new equipment trace");
  assert.equal((await submitted(traceRequests.at(-1))).node_id, deviceId);
  assert.ok(await evaluate("document.querySelector('.ndv-inputs').textContent.includes('无上游连线')"));
  const deviceCase = (await responseBody(traceRequests.at(-1))).cases[0];
  assert.equal(deviceCase.scenario_id, "ground-ISA-0");
  await press(".ndv-output [data-jump-node=n20]");
  await ready(".ndv-output .trace-output-grid b");
  const total = deviceCase.node_traces.n20.outputs[0].value;
  assert.equal(await evaluate("document.querySelector('.ndv-output .trace-output-grid b').textContent"),
    total.toLocaleString("en-US", {maximumFractionDigits: 4}) + " W", "jump uses the current case's cached balance trace");
  assert.ok(await evaluate("document.querySelector('.ndv-output').textContent.includes('无下游连线')"));
  const returnToDevice = `.ndv-inputs [data-jump-node="${deviceId}"]`;
  await evaluate(`document.querySelector('${returnToDevice}').scrollIntoView({block:'center'})`);
  await press(returnToDevice);
  await ready("[name=cockpit_w]");
  assert.equal(await evaluate("document.querySelector('[name=label]').value"), "E2E 分舱设备");
  await press(cancelButton);
  console.log("Chrome verified: equipment and balance navigation, current case trace and both empty directions.");
  await click('[data-workflow-case="' + hotId + '"]');

  await press("[data-canvas-action=add]");
  await ready('[data-add-type="custom.formula"]');
  await press('[data-add-type="custom.formula"]');
  const extra = '[data-node-type="custom.formula"]:not([data-node-id="' + formulaId + '"])';
  await ready(extra);
  await inspectNode(extra);
  const longExpression = "abs(t_skin_c) + abs(t_cabin_c) + abs(delta_t_k) + q_solar_w_m2 + structural_w + solar_w + personnel_w + cockpit_w + cabin_w + total_w";
  await fill(formulaInput, longExpression);
  await fill("[name=label]", "E2E 十变量公式");
  await press("[name=apply_to_total]");
  await saveEdit();
  const preDrag = await center(mainNode);
  await drag(preDrag, {x:preDrag.x + 32, y:preDrag.y + 14});
  const formal = await runBatch();
  const sentNode = formal.request.workflow.nodes.find(n => n.id === "n15");
  const initialNode = ports.request.workflow.nodes.find(n => n.id === "n15");
  assert.ok(Number.isFinite(sentNode.position.x) && Number.isFinite(sentNode.position.y));
  assert.notDeepEqual(sentNode.position, initialNode.position, "dragged coordinates submitted");
  assert.equal(sentNode.position.x % 16, 0);
  await press(undoButton);
  await setDockTab("export");
  assert.equal(await evaluate("document.querySelectorAll('.wf-report:enabled').length"), 4, "undo of layout keeps exports usable");
  await setDockTab(null);
  const snapshot = await graphState();
  assert.equal(snapshot.nodes.length, 18);
  assert.equal(snapshot.edges.length, 24);
  assert.ok(snapshot.undo && snapshot.redo);
  await switchProject("v1");
  await ready(".classic-badge");
  await calculated(6);
  assert.equal(await evaluate("document.querySelectorAll('#status').length"), 1);
  await switchProject("v2");
  await ready(".workflow-canvas");
  assert.deepEqual(await graphState(), snapshot, "classic round-trip preserves every node, edge, position, camera and undo/redo state");
  assert.ok(await evaluate(`window.flowViewport === ${viewport}`));
  await press(redoButton);
  assert.ok(Math.abs((await center(mainNode)).x - preDrag.x) > 20, "redo still moves the original node");
  console.log("Chrome verified: independent 500 W device and 18 visible nodes / 24 edges across v1 classic round-trip.");

  await mouse("mouseMoved", await center(extra));
  await ready("[data-testid=formula-hover] math");
  const scrollArea = "[data-testid=formula-hover] .math-display";
  const mathPoint = await center(scrollArea);
  await mouse("mouseMoved", mathPoint);
  await page.request("Input.dispatchMouseEvent", {type:"mouseWheel", ...mathPoint, deltaX:175, deltaY:0});
  await expectGraph("document.querySelector('.wf-popover .math-display')?.scrollLeft > 0", "long MathML scrolls horizontally");
  await setTimeout(400);
  assert.ok(await evaluate("!!document.querySelector('.wf-popover:not(.is-closing)')"), "pointer can stay over the formula");
  assert.ok(await evaluate(`(() => {
    const popup = document.querySelector(".wf-popover");
    const r = popup.getBoundingClientRect();
    return popup.contains(document.elementFromPoint(r.left + r.width / 2, r.bottom - 8));
  })()`), "the delivery cards do not cover the bottom of the preview");
  await capture("workflow-scrollable-hover.png");
  await mouse("mouseMoved", {x:10, y:10});
  await expectGraph("!document.querySelector('.wf-popover')", "hover closes after leaving both targets");
  await inspectNode(extra);
  const previewIds = new Set();
  for (let i = 1; i <= 17; i++) {
    const offset = workflowResponses.length;
    await fill(formulaInput, String(i) + " + 100");
    const entry = await nextResponse(offset, "calculate");
    const preview = await responseBody(entry);
    assert.equal(entry.status, 200, preview.error);
    assert.equal(preview.cases.length, 1);
    assert.ok(preview.run_id.startsWith("preview-"));
    previewIds.add(preview.run_id);
    await expectGraph(`document.querySelector('.ndv-output .trace-output-grid b')?.textContent === '${100+i} W'`, "fresh one-case preview");
  }
  assert.equal(previewIds.size, 17);
  await press(cancelButton);
  const deliveryPath = resolve(scratch, "after-previews");
  mkdirSync(deliveryPath);
  await processSession.request("Browser.setDownloadBehavior", {behavior: "allow", downloadPath: deliveryPath});
  await verifyReports(deliveryPath, formal.run.run_id);
  await processSession.request("Browser.setDownloadBehavior", {behavior: "allow", downloadPath: downloadDir});
  await evaluate("window.scrollTo(0,0)");
  console.log("Chrome verified: scrollable ten-variable MathML and all four original batch downloads after 17 previews.");
  await restoreNodes(14);
  await expectGraph("!document.querySelector('[data-node-type^=\"custom.\"]')", "restore original graph");
  await click('[data-workflow-action="run"]');
  await expectGraph("document.querySelector('#status').dataset.state === 'ok'", "baseline restored");
  assert.ok(await evaluate(`window.flowViewport === ${viewport}`), "the graph stayed mounted across edits and runs");
  // Verify controlled inline transforms: temperature_bias on e17_07 and heat_scale on e19_20 (and scale_factor excluded).
  await click('[data-workflow-case="' + hotId + '"]');
  await hoverEdge("e17_07");
  await press('[data-edge-tools=e17_07] [aria-label="在线上插入节点"]');
  await ready('[data-add-type="transform.temperature_bias"]');
  assert.equal(await evaluate("document.querySelectorAll('[data-add-type]').length"), 1, "only temperature_bias allowed inline on skin edge");
  await press('[data-add-type="transform.temperature_bias"]');
  const biasNode = '[data-node-type="transform.temperature_bias"]';
  await ready(biasNode);
  await inspectNode(biasNode);
  await fill("[name=offset_k]", "5");
  await saveEdit();
  const biasRun = await runBatch();
  assert.equal(biasRun.point.total_w.toFixed(2), "7146.16", "local n07 +5 K anchor");
  assert.equal(biasRun.point.ua_total_w_k.toFixed(2), "95.91", "local n07 +5 K UA anchor");
  await mouse("mouseMoved", await center(biasNode));
  await ready(biasNode + " .wf-node-tools");
  await press(biasNode + " [data-node-action=delete]");
  await ready('.react-flow__edge[data-id="e17_07"]');
  assert.equal(await evaluate(graphEdges), originalEdges, "deleting temperature_bias atomically restores e17_07");
  await hoverEdge("e19_20");
  await press('[data-edge-tools=e19_20] [aria-label="在线上插入节点"]');
  await ready('[data-add-type="transform.heat_scale"]');
  assert.ok(await evaluate("!document.querySelector('[data-add-type=\"custom.scale_factor\"]') && !document.querySelector('[data-add-type=\"custom.heat_source\"]')"), "global scale_factor and heat_source excluded from inline heat edge");
  await press('[data-add-type="transform.heat_scale"]');
  const heatScaleNode = '[data-node-type="transform.heat_scale"]';
  await ready(heatScaleNode);
  await inspectNode(heatScaleNode);
  await fill("[name=factor]", "1.1");
  await saveEdit();
  const scaleRun = await runBatch();
  assert.equal(scaleRun.point.total_w.toFixed(2), "7119.81", "personnel heat_scale x1.1 anchor");
  await press("[data-canvas-action=fit]");
  await setTimeout(280);
  await mouse("mouseMoved", await center(heatScaleNode));
  await ready(heatScaleNode + " .wf-node-tools");
  await press(heatScaleNode + " [data-node-action=delete]");
  await ready('.react-flow__edge[data-id="e19_20"]');
  assert.equal(await evaluate(graphEdges), originalEdges, "deleting heat_scale atomically restores e19_20");
  closeWatts((await runBatch()).point.total_w, baseline, "restored baseline after transform checks");
  console.log("Chrome verified: temperature_bias (+5 K -> 7146.16 W) and heat_scale (x1.1 -> 7119.81 W) with atomic restore.");
  // A direct drag to white space must append at the release point and connect automatically.
  const blank = await evaluate(`(() => {
    const r = document.querySelector(".workflow-canvas").getBoundingClientRect();
    return {x:r.left + r.width * .34, y:r.top + 56};
  })()`);
  await press("[data-canvas-action=add]");
  await ready('[data-add-type="custom.scale_factor"]');
  await drag(await center('[data-add-type="custom.scale_factor"]'), blank);
  await ready('[data-node-type="custom.scale_factor"]');
  const dropped = await center('[data-node-type="custom.scale_factor"]');
  assert.ok(Math.hypot(dropped.x - blank.x, dropped.y - blank.y) < 16, "creator drag uses canvas coordinates");
  await press(undoButton);
  await expectGraph("!document.querySelector('[data-node-type^=\"custom.\"]')", "undo creator drag");
  const outlet = "[data-node-id=n19] .workflow-handle-output";
  await drag(await center(outlet), blank);
  await ready('[data-add-type="custom.scale_factor"]');
  await press('[data-add-type="custom.scale_factor"]');
  const scaleSelector = '[data-node-type="custom.scale_factor"]';
  await ready(scaleSelector);
  await expectGraph(graphEdges + " === " + (originalEdges + 1), "blank drop creates a dependency");
  const placed = await center(scaleSelector);
  assert.ok(Math.hypot(placed.x - blank.x, placed.y - blank.y) < 16, "created at the snapped drop location");
  await press(undoButton);
  await expectGraph(graphEdges + " === " + originalEdges, "one undo removes node and edge");
  const edgeSelector = '.react-flow__edge[data-id="e02_04"]';
  const middle = await center(edgeSelector + " .react-flow__edge-path");
  await mouse("mouseMoved", middle);
  await ready('[data-edge-tools=e02_04]');
  await press('[data-edge-tools=e02_04] [aria-label="在线上插入节点"]');
  await ready("[data-testid=node-creator]");
  assert.ok(await evaluate(`!document.querySelector('[data-add-type="custom.formula"]')`), "area cannot feed a watts-only formula");
  await press('[aria-label="关闭节点库"]');
  await hoverEdge("e19_20");
  await press('[data-edge-tools=e19_20] [aria-label="在线上插入节点"]');
  await ready('[data-add-type="custom.formula"]');
  await press('[data-add-type="custom.formula"]');
  await ready(formulaNode);
  await expectGraph(graphEdges + " === " + (originalEdges + 1), "one edge becomes two after insertion");
  assert.equal(await evaluate("!!document.querySelector('.react-flow__edge[data-id=e19_20]')"), false);
  const inlineRun = await runBatch();
  const inlineId = await evaluate("document.querySelector(" + JSON.stringify(formulaNode) + ").dataset.nodeId");
  closeWatts(inlineRun.point.total_w, baseline, "inline pass-through keeps exact baseline total");
  closeWatts(inlineRun.point.cockpit_w, baselineCockpit, "inline pass-through preserves cockpit load");
  closeWatts(inlineRun.point.cabin_w, baselineCabin, "inline pass-through preserves cabin load");
  closeWatts(inlineRun.point.node_traces.n19.outputs[0].value, 1729.6, "producer n19 trace stays consistent under pass-through");
  closeWatts(inlineRun.point.node_traces[inlineId].outputs[0].value, 1729.6, "inline formula reads 1729.6 W");
  // Insert a second consecutive pass-through on inlineId -> n20 and verify zero double-counting & exact zone split.
  const secondEdgeId = inlineRun.request.workflow.edges.find(e => e.from.startsWith(inlineId + ".") && e.to === "n20.heat_terms").id;
  await hoverEdge(secondEdgeId);
  await press('[data-edge-tools="' + secondEdgeId + '"] [aria-label="在线上插入节点"]');
  await ready('[data-add-type="custom.formula"]');
  await press('[data-add-type="custom.formula"]');
  await expectGraph(graphEdges + " === " + (originalEdges + 2), "consecutive pass-through adds one more edge");
  const relayRun = await runBatch();
  closeWatts(relayRun.point.total_w, baseline, "consecutive inline pass-through never double-counts");
  closeWatts(relayRun.point.cockpit_w, baselineCockpit, "consecutive inline pass-through preserves cockpit load");
  closeWatts(relayRun.point.cabin_w, baselineCabin, "consecutive inline pass-through preserves cabin load");
  await press(undoButton);
  await expectGraph(graphEdges + " === " + (originalEdges + 1), "undo second inline pass-through");
  // Insert upstream on n19 -> inlineId and verify expression rewrite keeps 200 & exact zone split.
  const upstreamEdgeId = inlineRun.request.workflow.edges.find(e => e.from === "n19.personnel_heat" && e.to === inlineId + ".input").id;
  await hoverEdge(upstreamEdgeId);
  await press('[data-edge-tools="' + upstreamEdgeId + '"] [aria-label="在线上插入节点"]');
  await ready('[data-add-type="custom.formula"]');
  await press('[data-add-type="custom.formula"]');
  await expectGraph(graphEdges + " === " + (originalEdges + 2), "upstream inline pass-through adds one more edge");
  const upstreamRelayRun = await runBatch();
  closeWatts(upstreamRelayRun.point.total_w, baseline, "upstream inline pass-through rewrites reference and never double-counts");
  closeWatts(upstreamRelayRun.point.cockpit_w, baselineCockpit, "upstream inline pass-through preserves cockpit load");
  closeWatts(upstreamRelayRun.point.cabin_w, baselineCabin, "upstream inline pass-through preserves cabin load");
  await press(undoButton);
  await expectGraph(graphEdges + " === " + (originalEdges + 1), "undo upstream inline pass-through");
  // Verify non-watt custom.formula with apply_to_total=false rejects all 4 output ports -> n20.heat_terms and n02.gross_skin_area.
  await inspectNode(formulaNode);
  await fill("[name=unit]", "m²");
  await fill(formulaInput, "37");
  const badUnitSave = workflowResponses.length;
  await press(saveButton);
  const badUnitPlan = await nextResponse(badUnitSave, "plan");
  assert.equal(badUnitPlan.status, 422, "changing wired formula to non-watt unit must be rejected with 422");
  await ready("[data-testid=save-error]");
  await press(cancelButton);
  await press(undoButton);
  await ready(edgeSelector);
  await press("[data-canvas-action=add]");
  await ready('[data-add-type="custom.formula"]');
  await press('[data-add-type="custom.formula"]');
  await ready(formulaNode);
  await inspectNode(formulaNode);
  await press("[name=apply_to_total]");
  await fill("[name=unit]", "m²");
  await fill(formulaInput, "37");
  await saveEdit();
  for (const port of ["value", "total_w", "cockpit_w", "cabin_w"]) {
    await drag(await center(formulaNode + ` [data-handleid=${port}]`), await center("[data-node-id=n20] [data-handleid=heat_terms]"));
    assert.equal(await evaluate(graphEdges), originalEdges, `non-watt formula.${port} must be rejected by n20.heat_terms`);
  }
  await drag(await center(formulaNode + " [data-handleid=value]"), await center("[data-node-id=n02] [data-handleid=gross_skin_area]"));
  assert.equal(await evaluate(graphEdges), originalEdges, "non-watt formula.value must be rejected by built-in n02.gross_skin_area");
  await press(undoButton);
  await press(undoButton);
  await expectGraph("!document.querySelector('[data-node-type=\"custom.formula\"]')", "clean up non-watt test formula");
  // Verify disconnecting e13_21 causes n21.structural_heat 422 and cannot be satisfied by n19.personnel_heat.
  await hoverEdge("e13_21");
  await press('[data-edge-tools=e13_21] [aria-label="断开连线"]');
  await expectGraph(graphEdges + " === " + (originalEdges - 1), "disconnect e13_21");
  await drag(await center("[data-node-id=n19] [data-handleid=personnel_heat]"), await center("[data-node-id=n21] [data-handleid=structural_heat]"));
  assert.equal(await evaluate(graphEdges), originalEdges - 1, "n21.structural_heat must reject n19.personnel_heat on canvas");
  const missingUa = workflowResponses.length;
  await press(runButton);
  const rejectedUa = await nextResponse(missingUa, "calculate");
  assert.equal(rejectedUa.status, 422);
  assert.equal((await responseBody(rejectedUa)).node_id, "n21");
  await ready('[data-node-id=n21].is-error [data-state=error]');
  await press(undoButton);
  await expectGraph("!document.querySelector('.workflow-node.is-error')", "restoring e13_21 clears n21 error");
  await ready('.react-flow__edge[data-id="e13_21"]');
  await hoverEdge("e02_04");
  await press('[data-edge-tools=e02_04] [aria-label="断开连线"]');
  await expectGraph(graphEdges + " === " + (originalEdges - 1), "disconnect via edge capsule");
  const missingBoundary = workflowResponses.length;
  await press(runButton);
  const rejectedBatch = await nextResponse(missingBoundary, "calculate");
  assert.equal(rejectedBatch.status, 422);
  assert.equal((await responseBody(rejectedBatch)).node_id, "n04");
  await ready('[data-node-id=n04].is-error [data-state=error]');
  await press(undoButton);
  await expectGraph("!document.querySelector('.workflow-node.is-error')", "restoring the required input clears the batch error");
  await ready(edgeSelector);
  const edgeMid = await center(edgeSelector + " .react-flow__edge-path");
  const hit = {...edgeMid, x: edgeMid.x - 16};
  await mouse("mouseMoved", hit);
  await mouse("mousePressed", hit, 1);
  await mouse("mouseReleased", hit);
  await ready(edgeSelector + ".selected");
  await keypress("Delete");
  await expectGraph(graphEdges + " === " + (originalEdges - 1), "delete selected edge");
  await press(undoButton);
  await ready(edgeSelector);
  await drag(await center("[data-node-id=n16] [data-handleid=cabin_temperature]"), await center("[data-node-id=n19] .workflow-handle-input"));
  await expectGraph(graphEdges + " === " + (originalEdges + 1), "add a valid temperature dependency");
  await press(undoButton);
  await setDockTab("sankey");
  await ready("[data-testid=workflow-sankey] svg path");
  await setDockTab(null);
  assert.ok(await evaluate(`window.flowViewport === ${viewport}`), "Bottom Dock Sankey round-trip preserves the viewport");
  console.log("Chrome passed: drag-to-create, inline insertion, edge capsule, Delete and Bottom Dock Sankey.");
  console.log("Chrome passed: native dragging, linked strategy nodes, hover MathML, custom node previews, connections, history and minimap.");
  await evaluate("(() => { const node = document.querySelector('[data-node-id=n15]'); node.dispatchEvent(new MouseEvent('dblclick',{bubbles:true})); })()");
  await eventually(() => evaluate("Boolean(document.querySelector('[data-testid=workflow-ndv]'))"), "node NDV dialog");
  await eventually(() => evaluate("Boolean(document.querySelector('[data-testid=workflow-ndv] math'))"), "real NDV MathML");
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-ndv] math')?.namespaceURI === 'http://www.w3.org/1998/Math/MathML'"), true);
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=workflow-ndv] .ndv-value-chip').length > 0"), true);
  assert.ok(await evaluate("[...document.querySelectorAll('[data-testid=workflow-ndv] .strategy-card')].some((item) => item.textContent.includes('side_independent'))"), await evaluate("document.querySelector('[data-testid=workflow-ndv] .strategy-list')?.textContent"));
  await evaluate("[...document.querySelectorAll('[data-testid=workflow-ndv] .strategy-card')].find((item) => item.textContent.includes('side_independent')).click()");
  await capture("workflow-inspector.png");
  await click('[data-testid=workflow-ndv] input[type=checkbox]');
  await saveEdit();
  await eventually(() => evaluate("document.querySelector('#status')?.dataset.state === 'dirty'"), "workflow plan stale lock");
  assert.equal(workflowResponses.some((item) => item.url.includes("/api/workflow/plan") && item.status === 200), true);
  await click('[data-workflow-action="run"]');
  await eventually(() => evaluate("document.querySelector('#status')?.dataset.state === 'ok' && document.querySelector('#status').textContent.includes('82')"), "side strategy workflow rerun");
  assert.equal(workflowResponses.filter((item) => item.url.includes("/api/workflow/calculate") && item.status === 200).length >= 2, true);
  await setDockTab("compare");
  await ready('[data-testid=workflow-ab-comparison]');
  await setDockTab(null);
  await click('[data-workflow-mode="envelope"]');
  await eventually(() => evaluate("Boolean(document.querySelector('[data-testid=workflow-envelope]'))"), "workflow envelope view");
  assert.equal(await evaluate("document.querySelectorAll('.envelope-kpi').length"), 3);
  assert.equal(await evaluate("document.querySelector('.envelope-kpis').textContent.includes('6,803') || document.querySelector('.envelope-kpis').textContent.includes('6,859')"), true);
  assert.equal(await evaluate("document.querySelector('.envelope-kpis').textContent.includes('6,947') || document.querySelector('.envelope-kpis').textContent.includes('7,003')"), true);
  assert.equal(await evaluate("document.querySelector('.envelope-kpis').textContent.includes('6,622')"), true);
  const enabledEnvelopeKpis = await evaluate("document.querySelector('.envelope-kpis').textContent");
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=envelope-plot] .ep-point').length"), 82, "82 scatter points in native SVG envelope plot");
  await press('[data-sort="total_w"]');
  assert.equal(await evaluate("document.querySelectorAll('.envelope-table tbody tr').length"), 82);
  await capture("envelope-scatter.png");
  await click('.table-action');
  await eventually(() => evaluate("document.querySelector('[data-testid=workflow-execution]').getBoundingClientRect().width > 0"), "envelope canvas pivot");
  await evaluate("(() => { const node = document.querySelector('[data-node-id=n19]'); node.dispatchEvent(new MouseEvent('dblclick',{bubbles:true})); })()");
  await eventually(() => evaluate("Boolean(document.querySelector('[data-testid=workflow-ndv]'))"), "personnel NDV dialog");
  await click('[data-testid=workflow-ndv] [data-ndv-action="disable"]');
  await click('[data-testid=workflow-ndv] [data-ndv-action="save"]');
  await eventually(() => evaluate("document.querySelector('#status')?.dataset.state === 'dirty'"), "disabled node stale lock");
  await click('[data-workflow-action="run"]');
  await eventually(() => evaluate("document.querySelector('#status')?.dataset.state === 'ok' && document.querySelector('#status').textContent.includes('82')"), "disabled node workflow rerun");
  assert.equal(await evaluate("Boolean(document.querySelector('[data-node-id=n19].workflow-node-disabled'))"), true);
  await click('[data-workflow-mode="envelope"]');
  await eventually(() => evaluate("document.querySelectorAll('.envelope-table tbody tr').length === 82"), "disabled node envelope refresh");
  assert.notEqual(await evaluate("document.querySelector('.envelope-kpis').textContent"), enabledEnvelopeKpis, "disabled node changes total envelope load");
  await verifyReports(downloadDir);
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
      assert.equal(await evaluate("document.querySelectorAll('details, summary').length"), 0);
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
