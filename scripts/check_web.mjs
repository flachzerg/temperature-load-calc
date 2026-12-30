/** Exercise the Bauhaus 4-zone flat workbench & v1 compatibility in headless Chrome and capture verified screenshots. */

import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {delimiter, dirname, resolve} from "node:path";
import {setTimeout} from "node:timers/promises";
import {fileURLToPath} from "node:url";

const repository = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log("Usage: node scripts/check_web.mjs [--url http://127.0.0.1:PORT/]");
  console.log("Set CHROME_PATH to override the default local Chromium executable. Build the frontend first.");
  process.exit(0);
}
if (args.length && (args.length !== 2 || args[0] !== "--url")) {
  throw new Error("Use --url with a local workbench URL or omit it to start the CLI server.");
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
  process.env.ProgramFiles && resolve(process.env.ProgramFiles, "Google/Chrome/Application/chrome.exe"),
  process.env["ProgramFiles(x86)"] && resolve(process.env["ProgramFiles(x86)"], "Microsoft/Edge/Application/msedge.exe"),
  ...pathBrowsers,
].find((candidate) => candidate && existsSync(candidate));
if (!chromiumPath) throw new Error("Set CHROME_PATH to an installed Chromium browser.");
mkdirSync(resolve(repository, "tmp"), {recursive: true});
const uncaught = [];
const scratch = mkdtempSync(resolve(repository, "tmp", "browser-"));
const downloadDir = resolve(scratch, "downloads");
mkdirSync(downloadDir);
const browser = spawn(chromiumPath, [
  "--headless=new", "--remote-debugging-port=0", "--no-first-run", "--no-default-browser-check",
  "--disable-background-networking", "--window-size=1480,970", "--user-data-dir=" + scratch, "about:blank",
], {windowsHide: true, stdio: "ignore"});
const serverArgs = ["-m", "temperature_load", "serve", "--port", "0", "--no-browser"];
const projectPython = resolve(repository, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
const libraryDir = resolve(scratch, "library");
mkdirSync(libraryDir, {recursive: true});
const server = urlOverride ? null : spawn(
  existsSync(projectPython) ? projectPython : "uv",
  existsSync(projectPython) ? serverArgs : ["run", "--no-sync", "python", ...serverArgs],
  {cwd: repository, env: {...process.env, TEMPERATURE_LOAD_LIBRARY_DIR: libraryDir}, windowsHide: true, stdio: ["ignore", "pipe", "pipe"]},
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
  rmSync(target, {recursive: true, force: true, maxRetries: 12, retryDelay: 200});
}

let page;
let processSession;
let mainError = null;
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
    if (event.method === "Network.responseReceived" && (event.params.response.url.includes("/api/workflow/") || event.params.response.url.includes("/api/aircraft/") || event.params.response.url.includes("/api/library/"))) {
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

  /** Persist a dedicated 1440x940 acceptance screenshot under tmp/v5_live_qa/ when WORKFLOW_SCREENSHOTS=1. */
  async function captureQa(name) {
    if (process.env.WORKFLOW_SCREENSHOTS !== "1") return;
    await setTimeout(160);
    const {data} = await page.request("Page.captureScreenshot", {format: "png", fromSurface: true});
    const qaDir = resolve(repository, "tmp", "v5_live_qa");
    mkdirSync(qaDir, {recursive: true});
    writeFileSync(resolve(qaDir, name), Buffer.from(data, "base64"));
  }

  /**
   * Persist the visible browser pixels for visual review.
   * @param {string} name PNG filename under tmp/ (when WORKFLOW_SCREENSHOTS=1) or scratch.
   * @returns {Promise<void>}
   */
  async function capture(name) {
    await setTimeout(120);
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
      "if (!element) throw new Error('Missing click target ' + " + JSON.stringify(selector) + "); " +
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
      "if (!node) throw new Error('Missing input ' + " + JSON.stringify(selector) + "); " +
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
   * Wait for the result of the most recent classic v1 calculation.
   * @param {number} size The expected number of calculated scenarios.
   * @returns {Promise<void>}
   */
  async function calculated(size) {
    await eventually(() => evaluate(
      "document.querySelector('#status')?.textContent.includes('计算完成 " + size + " 个工况')"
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

  /** Drag through intermediate frames so React Flow / SVG receives a genuine gesture. @param {object} from @param {object} to */
  async function drag(from, to) {
    await mouse("mouseMoved", from);
    await mouse("mousePressed", from, 1);
    for (let i = 1; i <= 10; i++) {
      await mouse("mouseMoved", {x: from.x + (to.x - from.x) * i / 10, y: from.y + (to.y - from.y) * i / 10}, 1);
      await setTimeout(16);
    }
    await setTimeout(80);
    await mouse("mouseMoved", to, 1);
    await setTimeout(40);
    await mouse("mouseReleased", to);
  }

  /** Send a native keyboard command with optional Control (2) and Shift (8) flags. @param {string} key @param {number} modifiers */
  async function keypress(key, modifiers = 0) {
    const code = key.length === 1 ? "Key" + key.toUpperCase() : key;
    const vk = key === "Escape" ? 27 : key === "Enter" ? 13 : key === "Backspace" ? 8 : key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0;
    for (const type of ["keyDown", "keyUp"]) {
      await page.request("Input.dispatchKeyEvent", {type, code, key, modifiers, ...(vk ? {windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk} : {})});
    }
  }

  /** Wait for a selector and any entry animation on it or its parents. @param {string} selector */
  async function ready(selector) {
    const query = `document.querySelector(${JSON.stringify(selector)})`;
    await eventually(() => evaluate(`Boolean(${query})`), selector, 10000);
    await evaluate(`(async () => {
      let element = ${query};
      while (element) {
        await Promise.allSettled(element.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity).map(a => a.finished));
        element = element.parentElement;
      }
    })()`);
  }

  /** Assert a live workbench invariant reaches the expected state. @param {string} condition @param {string} message */
  async function expectGraph(condition, message, timeout = 10000) {
    await eventually(() => evaluate(condition), message, timeout);
  }

  /** Pick an option from a custom WorkflowSelect combobox. @param {string} selector @param {string} value */
  async function pickSelect(selector, value) {
    await ready(selector);
    await press(selector);
    await ready(`.wf-select-menu [role="option"][data-option-value=${JSON.stringify(value)}]`);
    await press(`.wf-select-menu [role="option"][data-option-value=${JSON.stringify(value)}]`);
    await expectGraph(`document.querySelector(${JSON.stringify(selector)})?.dataset.value === ${JSON.stringify(value)}`, "select " + selector + " = " + value);
  }

  /** Read the JSON actually returned to the workbench, without issuing a second calculation. @param {object} response */
  async function responseBody(response) {
    await eventually(() => completed.has(response.requestId), "network completion " + response.url);
    const body = await page.request("Network.getResponseBody", {requestId: response.requestId});
    return JSON.parse(body.base64Encoded ? Buffer.from(body.body, "base64").toString("utf8") : body.body);
  }

  /** Read the posted workflow payload. @param {object} response */
  async function submitted(response) {
    const data = await page.request("Network.getRequestPostData", {requestId: response.requestId});
    return JSON.parse(data.postData);
  }

  /** Wait for the next workflow or aircraft API response from a specific route suffix. @param {number} offset @param {string} route */
  async function nextResponse(offset, route, timeout = 25000) {
    return eventually(() => workflowResponses.slice(offset).find(item => item.url.endsWith("/api/workflow/" + route) || item.url.endsWith("/api/aircraft/" + route)),
      "API response for " + route, timeout);
  }

  /** Compare unrounded backend scalars without relying on card text. @param {number} actual @param {number} expected @param {string} label */
  function closeWatts(actual, expected, label) {
    assert.ok(Number.isFinite(actual) && Math.abs(actual - expected) < 1e-7, `${label}: ${actual} vs ${expected} W`);
  }

  /** Parse rgb(r, g, b) into relative luminance [0, 255]. @param {string} rgb */
  function parseRgbLuminance(rgb) {
    const m = /rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(rgb || "");
    if (!m) return null;
    return 0.2126 * Number(m[1]) + 0.7152 * Number(m[2]) + 0.0722 * Number(m[3]);
  }

  /** Open or close the top-bar secondary actions / export popover. @param {boolean} wantOpen */
  async function setSecondaryMenu(wantOpen) {
    const isOpen = await evaluate("Boolean(document.querySelector('[data-testid=secondary-actions-menu][data-state=\"open\"]'))");
    if (isOpen === wantOpen) return;
    await press('[data-testid="secondary-actions-trigger"]');
    await expectGraph(`Boolean(document.querySelector('[data-testid=secondary-actions-menu][data-state="open"]')) === ${wantOpen}`, wantOpen ? "secondary actions menu open" : "secondary actions menu closed");
  }

  /** Ensure the requested independent left sidebar slot ('agent' | 'fleet') is expanded. @param {"agent"|"fleet"} tab */
  async function setLeftTab(tab) {
    await ready('[data-testid="workbench-left-pane"]');
    const slotSel = `[data-testid="sidebar-slot-${tab}"]`;
    const toggleSel = tab === "agent" ? '[data-testid="toggle-agent-rail"]' : '[data-testid="toggle-case-rail"]';
    await ready(slotSel);
    const collapsed = await evaluate(`document.querySelector(${JSON.stringify(slotSel)})?.dataset.collapsed === 'true'`);
    if (collapsed) {
      await press(toggleSel);
      await expectGraph(`document.querySelector(${JSON.stringify(slotSel)})?.dataset.collapsed === 'false'`, "expand left sidebar " + tab);
    }
  }

  /** Ensure Band 2 workspace dock is on one of the 3 Bauhaus top tabs ('design' | 'scenarios' | 'results'). @param {string|null} tab */
  async function setRightTab(tab) {
    await ready('[data-testid="workflow-dock"]');
    if (tab === null) return;
    const sel = `[data-testid="workflow-dock"] [data-dock-tab="${tab}"]`;
    const active = await evaluate(`document.querySelector(${JSON.stringify(sel)})?.getAttribute('aria-expanded') === 'true'`);
    if (active) return;
    await press(sel);
    await expectGraph(`document.querySelector(${JSON.stringify(sel)})?.getAttribute('aria-expanded') === 'true'`, "workspace dock tab " + tab);
  }

  /** Switch between Results visual overview ('breakdown') and standalone Calculation Book tab ('trace'). @param {"trace"|"breakdown"} sub */
  async function setResultsSubTab(sub) {
    if (sub === "trace") {
      await setRightTab("calcbook");
      await ready('[data-testid="calculation-book"]');
      return;
    }
    await setRightTab("results");
  }

  /** Switch into Results Overview ('envelope') or back to Design ('studio'). @param {"studio"|"envelope"} mode */
  async function setStageMode(mode) {
    if (mode === "envelope") {
      await setResultsSubTab("breakdown");
      return;
    }
    await setRightTab("design");
  }

  /** Switch orchestration dialog canvas edit mode ('engineering' | 'orchestration'). @param {"engineering"|"orchestration"} mode */
  async function setEditMode(mode) {
    const sel = `.wb-orchestration-head [data-value="${mode}"]`;
    await ready(sel);
    const active = await evaluate(`document.querySelector(${JSON.stringify(sel)})?.dataset.state === 'on'`);
    if (!active) {
      await press(sel);
      await expectGraph(`document.querySelector(${JSON.stringify(sel)})?.dataset.state === 'on'`, "flow edit mode " + mode);
    }
  }

  /** Trigger calculation via the Blueprint/Flowchart embedded primary CTA and wait for settled ok state. @param {number|null} [expectedCases] */
  async function runPrimaryCalc(expectedCases = null) {
    await press('[data-testid="workflow-workbench"][data-active="true"] [data-testid="workflow-calculate"]');
    await expectGraph("document.querySelector('[data-testid=workflow-workbench][data-active=\"true\"]')?.dataset.runState === 'ok'", "calculation settled to ok");
    if (expectedCases != null) {
      await expectGraph(`Number(document.querySelector('[data-testid=workflow-workbench][data-active="true"]')?.dataset.caseCount) === ${expectedCases}`, `workbench reports ${expectedCases} converged cases`);
    }
    return {ok: true};
  }

  /** Strict Bauhaus active-workbench hygiene audit: zero raw snake_case identifiers, zero native select/checkbox, zero U+00B7 middle dots, zero native title= attributes. @param {string} scopeLabel */
  async function assertWorkbenchHygiene(scopeLabel) {
    const report = await evaluate(`(() => {
      const wb = document.querySelector('.workflow-workbench[data-active="true"]');
      if (!wb) return {missing: true};
      const roots = [wb, ...document.querySelectorAll('[data-radix-popper-content-wrapper], [role="dialog"]')];
      const technical = node => node.closest('[data-technical="true"], code, pre, script, style, input, textarea');
      const re = /\\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9]+\\b/g;
      const underscores = [];
      const nativeControls = [];
      const titles = [];
      for (const root of roots) {
        if (!root || root.closest?.('[hidden]')) continue;
        const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
        let node;
        while ((node = walker.nextNode())) {
          const el = node.parentElement;
          if (!el || technical(el) || el.closest('[hidden]')) continue;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const text = node.textContent || '';
          const matches = text.match(re);
          if (matches) underscores.push(...matches.map(m => 'text:' + m));
        }
        for (const el of root.querySelectorAll('[aria-label]')) {
          if (technical(el) || el.closest('[hidden]')) continue;
          const style = getComputedStyle(el);
          if (style.display === 'none' || style.visibility === 'hidden') continue;
          const val = el.getAttribute('aria-label') || '';
          const matches = val.match(re);
          if (matches) underscores.push(...matches.map(m => 'aria-label:' + m));
        }
        for (const el of root.querySelectorAll('select, input[type="checkbox"]')) {
          if (el.closest('[hidden]')) continue;
          nativeControls.push(el.tagName.toLowerCase() + (el.type ? '[type=' + el.type + ']' : ''));
        }
        for (const el of root.querySelectorAll('[title]')) {
          if (el.closest('[hidden]') || el.closest('svg')) continue;
          titles.push(el.tagName.toLowerCase() + ':' + (el.getAttribute('title') || '').slice(0, 40));
        }
      }
      const hasMiddleDot = document.body.textContent.includes(String.fromCodePoint(0x00b7));
      return {
        underscores: [...new Set(underscores)].slice(0, 15),
        nativeControls: [...new Set(nativeControls)],
        titles: [...new Set(titles)].slice(0, 12),
        hasMiddleDot,
      };
    })()`);
    assert.ok(!report.missing, `${scopeLabel}: active workflow workbench missing`);
    assert.deepEqual(report.underscores, [], `${scopeLabel}: leaked raw snake_case identifiers`);
    assert.deepEqual(report.nativeControls, [], `${scopeLabel}: native <select> or <input type="checkbox"> detected`);
    assert.deepEqual(report.titles, [], `${scopeLabel}: native title= attributes detected (must use AppTooltip)`);
    assert.equal(report.hasMiddleDot, false, `${scopeLabel}: forbidden U+00B7 middle dot detected`);
  }

  /** Verify all available formal report exports (DOCX / HTML / CSV / JSON on native vnext-1) and project-ops placement at bottom of AircraftDesignDock rail. @param {string} folder */
  async function verifyReports(folder) {
    // Verify Project & Version Operations moved to bottom of AircraftDesignDock left icon rail (not duplicated in VerticalUtilityRail)
    assert.equal(await evaluate("Boolean(document.querySelector('[data-testid=design-icon-rail] [data-testid=project-actions-trigger]'))"), true, "project-actions-trigger lives at bottom of design-icon-rail");
    assert.equal(await evaluate("Boolean(document.querySelector('[data-testid=vertical-utility-rail] [data-testid=project-actions-trigger]'))"), false, "project-actions-trigger is removed from vertical-utility-rail on vnext-1");
    assert.equal(await evaluate("Boolean(document.querySelector('[data-testid=blueprint-collapse-btn]'))"), false, "duplicate blueprint collapse button removed");
    assert.equal(await evaluate("Boolean(document.querySelector('[data-testid=top-flowchart-pane] [data-testid=toggle-flowchart-dock]'))"), false, "duplicate top flowchart collapse button removed");
    assert.equal(await evaluate("Boolean(document.querySelector('[data-testid=vertical-utility-rail] [data-testid=toggle-right-wide]'))"), true, "single unified top-area collapse toggle lives in vertical-utility-rail");
    await press('[data-testid="design-icon-rail"] [data-testid="project-actions-trigger"]');
    await ready('[data-testid="project-actions-menu"][data-state="open"]');
    const projText = await evaluate("document.querySelector('[data-testid=project-actions-menu]')?.textContent || ''");
    assert.ok(projText.includes("机型管理") && projText.includes("导出工程 JSON"), "project actions menu renders independently: " + projText);
    await press('[data-testid="design-icon-rail"] [data-testid="project-actions-trigger"]');
    await expectGraph("!document.querySelector('[data-testid=project-actions-menu][data-state=\"open\"]')", "project actions menu closed");

    await setSecondaryMenu(true);
    await ready('[data-testid="secondary-actions-menu"] [aria-label="报告导出范围"] [data-value="envelope"]');
    await press('[data-testid="secondary-actions-menu"] [aria-label="报告导出范围"] [data-value="envelope"]');
    const formatCount = await evaluate("document.querySelectorAll('[data-testid=secondary-actions-menu] [data-report-format]').length");
    assert.ok(formatCount >= 4, `formal export formats rendered in secondary menu (got ${formatCount})`);
    await assertWorkbenchHygiene("secondary actions export menu");
    for (const [format, filename] of [
      ["docx", "parametric-cabin.docx"],
      ["html", "parametric-cabin.html"],
      ["csv", "parametric-cabin.csv"],
      ["json", "parametric-cabin.json"],
    ]) {
      await setSecondaryMenu(true);
      const card = `[data-testid="secondary-actions-menu"] [data-report-format="${format}"]`;
      await ready(card);
      const offset = workflowResponses.length;
      await press(card);
      const response = await nextResponse(offset, "export", 35000);
      assert.equal(response.status, 200, "export " + format);
      const file = resolve(folder, filename);
      await eventually(() => existsSync(file), "workflow " + format + " export", 45000);
      const data = readFileSync(file);
      assert.ok(data.length > 0, "non-empty " + format);
      if (format === "docx") assert.equal(data.subarray(0, 2).toString(), "PK", "valid DOCX zip header");
      if (format === "json") {
        const result = JSON.parse(data.toString("utf8"));
        assert.equal(result.cases.length, 82, "exported JSON contains 82 handoff cases");
      }
    }
    await setSecondaryMenu(false);
  }

  // =========================================================================
  // 1. Default startup (native vnext-1 82-case handoff baseline solved via
  //    local TS Web Worker), Bauhaus Light default & live 3-theme switching.
  // =========================================================================
  await eventually(
    () => evaluate("document.querySelector('[data-testid=workflow-workbench][data-active=\"true\"]')?.dataset.runState === 'ok' && Number(document.querySelector('[data-testid=workflow-workbench][data-active=\"true\"]')?.dataset.caseCount) === 82"),
    "real workflow 82-case initial calculation",
  );
  await ready('[data-testid="workflow-workbench"][data-layout="4-zone-flat"]');
  await ready('[data-testid="static-flowchart-dock"]');
  await ready('[data-testid="vertical-utility-rail"]');
  await ready('[data-testid="blueprint-viewport"] [data-testid="workflow-calculate"]');
  await ready('[data-testid="aircraft-design-dock"][data-active-tab="assembly"]');
  await ready('[data-testid="panel-assembly"]');
  await ready('[data-testid="assembly-3col-inspector"]');
  await ready('[data-testid="assembly-area-closure"]');
  await ready('[data-testid="assembly-u-value"]');
  assert.equal(await evaluate("document.querySelector('[data-testid=\"solver-action-strip\"]')"), null, "v4 removes SolverActionStrip completely");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"design-icon-legend\"]')"), null, "v4 removes bottom icon legend bar");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"fleet-compare-check\"]')"), null, "v4 removes all A/B comparison checkboxes");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"legacy-upgrade-btn\"]')"), null, "built-in baseline launches natively in vnext-1 with zero unlock barrier");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"model-version-badge\"]')"), null, "v5 purges all visible v1/v2 version badges");
  assert.equal(await evaluate("document.querySelectorAll('.tno-version-pill').length"), 0, "v5 purges all version pills from FleetRail");

  // v5 visual & UX invariants: true CAD heatmap, full-pill slider, single-row compact modeling forms, modern disclosure, clean Chinese copy
  const v5FirstScreen = await evaluate(`(() => {
    const heatBtn = document.querySelector('[data-testid="blueprint-heat-overlay-toggle"]');
    const heatLegend = document.querySelector('[data-testid="blueprint-heat-legend"]');
    const heatBands = [...document.querySelectorAll('[data-testid="blueprint-viewport"] .bpv-seg-band[data-heat-tone]')];
    const paintedBands = heatBands.filter(el => {
      const f = getComputedStyle(el).fill;
      return f && f !== 'none' && f !== 'rgba(0, 0, 0, 0)' && f !== 'transparent';
    });
    const sliderWrap = document.querySelector('.dock-tabs.dock-tabs-slider');
    const sliderInd = document.querySelector('.dock-tabs.dock-tabs-slider .wf-sliding-indicator');
    const activeTabBtn = document.querySelector('.dock-tabs.dock-tabs-slider button[aria-selected="true"]');
    const sliderRadius = sliderInd ? parseFloat(getComputedStyle(sliderInd).borderRadius) : -1;
    const sliderWrapRadius = sliderWrap ? parseFloat(getComputedStyle(sliderWrap).borderRadius) : -1;
    const indRect = sliderInd?.getBoundingClientRect();
    const tabRect = activeTabBtn?.getBoundingClientRect();
    const sliderAligned = Boolean(
      indRect && tabRect &&
      Math.abs(indRect.left - tabRect.left) <= 1.5 &&
      Math.abs(indRect.top - tabRect.top) <= 1.5 &&
      Math.abs(indRect.width - tabRect.width) <= 1.5 &&
      Math.abs(indRect.height - tabRect.height) <= 1.5
    );
    const hasGlobalTag = Boolean([...document.querySelectorAll('.ad-rail-section-tag')].some(el => el.textContent?.trim() === '整机'));
    const hasPartitionSlider = Boolean(document.querySelector('[data-testid="segment-partition-slider"]'));
    const inlineFields = document.querySelectorAll('[data-testid="panel-assembly"] .ad-field-inline').length;
    const disclosures = document.querySelectorAll('[data-testid="panel-assembly"] [data-slot="collapsible-trigger"]').length;
    const nativeDetails = document.querySelectorAll('[data-testid="aircraft-design-dock"] details').length;
    const wbText = document.querySelector('.workflow-workbench[data-active="true"]')?.innerText || '';
    const badTokens = ['FR.', '面积闭合', '联动选中：', '热流联动：', '风挡与弦窗', '[object Object]'].filter(tok => wbText.includes(tok));
    return {
      heatBtnText: heatBtn?.textContent?.trim() || '',
      hasHeatLegend: Boolean(heatLegend),
      paintedBandCount: paintedBands.length,
      sliderRadius,
      sliderWrapRadius,
      sliderAligned,
      hasGlobalTag,
      hasPartitionSlider,
      inlineFields,
      disclosures,
      nativeDetails,
      badTokens,
    };
  })()`);
  assert.ok(v5FirstScreen.heatBtnText.includes("热图"), "v5 renames heatmap toggle to 热图: " + JSON.stringify(v5FirstScreen));
  assert.equal(v5FirstScreen.hasHeatLegend, true, "v5 renders bottom thermal scale legend: " + JSON.stringify(v5FirstScreen));
  assert.ok(v5FirstScreen.paintedBandCount >= 2, "v5 paints translucent thermal fills inside fuselage clipPath: " + JSON.stringify(v5FirstScreen));
  assert.ok(v5FirstScreen.sliderWrapRadius <= 6 && v5FirstScreen.sliderRadius <= 6, "Bauhaus slider uses theme control radius instead of pill: " + JSON.stringify(v5FirstScreen));
  assert.equal(v5FirstScreen.sliderAligned, true, "Bauhaus slider indicator aligns pixel-exact with active tab: " + JSON.stringify(v5FirstScreen));
  assert.equal(v5FirstScreen.hasGlobalTag, true, "Left rail displays 整机 group header: " + JSON.stringify(v5FirstScreen));
  assert.equal(v5FirstScreen.hasPartitionSlider, true, "Segment panel embeds interactive fuselage partition slider: " + JSON.stringify(v5FirstScreen));
  assert.ok(v5FirstScreen.inlineFields >= 6, "v5 modeling inspector uses single-row horizontal compact fields: " + JSON.stringify(v5FirstScreen));
  assert.ok(v5FirstScreen.disclosures >= 1 && v5FirstScreen.nativeDetails === 0, "v5 uses modern Radix Collapsible disclosures instead of native details: " + JSON.stringify(v5FirstScreen));
  assert.deepEqual(v5FirstScreen.badTokens, [], "v5 purges legacy copy tokens and [object Object] from visible workbench");

  // Default Bauhaus Light theme assertion + screenshot
  assert.equal(await evaluate("document.documentElement.dataset.theme"), "bauhaus-light", "first screen defaults to bauhaus-light theme");
  const lightBg = await evaluate("getComputedStyle(document.body).backgroundColor");
  const lightLum = parseRgbLuminance(lightBg);
  assert.ok(lightLum !== null && lightLum > 200, `bauhaus-light body background is bright (${lightBg}, lum=${lightLum})`);
  await assertWorkbenchHygiene("first screen bauhaus-light");
  await capture("workflow-bauhaus-light.png");
  await captureQa("01-modeling-v5.png");

  // Live 3-theme switching via topbar ThemeSwitcher: bauhaus-dark -> teal-precision -> bauhaus-light
  await press('[data-testid="theme-switcher-trigger"]');
  await ready('[data-testid="theme-switcher-popover"]');
  await press('[data-testid="theme-switcher-popover"] [data-theme-option="bauhaus-dark"]');
  await expectGraph("document.documentElement.dataset.theme === 'bauhaus-dark'", "switches live to bauhaus-dark");
  const darkBg = await evaluate("getComputedStyle(document.body).backgroundColor");
  const darkLum = parseRgbLuminance(darkBg);
  assert.ok(darkLum !== null && darkLum < 80, `bauhaus-dark body background turns dark (${darkBg}, lum=${darkLum})`);
  await press('[data-testid="theme-switcher-trigger"]');
  await expectGraph("!document.querySelector('[data-testid=theme-switcher-popover]')", "theme switcher closes for dark capture");
  await capture("workflow-bauhaus-dark.png");

  await press('[data-testid="theme-switcher-trigger"]');
  await ready('[data-testid="theme-switcher-popover"]');
  await press('[data-testid="theme-switcher-popover"] [data-theme-option="teal-precision"]');
  await expectGraph("document.documentElement.dataset.theme === 'teal-precision'", "switches live to teal-precision");
  await press('[data-testid="theme-switcher-popover"] [data-theme-option="bauhaus-light"]');
  await expectGraph("document.documentElement.dataset.theme === 'bauhaus-light'", "returns live to bauhaus-light");
  await press('[data-testid="theme-switcher-trigger"]');
  await expectGraph("!document.querySelector('[data-testid=theme-switcher-popover]')", "theme switcher closes cleanly");

  // =========================================================================
  // 2. Spatial-First Layout (Far-Right Utility Rail + Solver Action Strip),
  //    Clean-Room 2-Mode Blueprint + Heat Overlay + Sankey Hover Linkage & Exports.
  // =========================================================================
  assert.ok(await evaluate("Boolean(document.querySelector('[data-layout=\"4-zone-flat\"][data-shell=\"2-row-dual-top\"]'))"), "2-row dual-top flat Bauhaus layout active");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"workbench-topbar\"]')"), null, "redundant 38px topbar removed so workspace starts at y = 0");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"dock-global-actions\"]')"), null, "global utility buttons moved out of bottom tab strip to far-right vertical utility rail");
  await ready('[data-testid="vertical-utility-rail"]');
  await ready('[data-testid="workbench-left-pane"]');
  await ready('[data-testid="blueprint-viewport"]');
  await ready('[data-testid="blueprint-primary-action"] [data-testid="workflow-calculate"]');
  await ready('[data-testid="blueprint-heat-overlay-toggle"]');
  await ready('[data-testid="blueprint-heat-tags"]');
  await ready('[data-testid="top-dual-splitter"]');
  await ready('[role="separator"][aria-orientation="horizontal"]');
  await ready('[data-testid="workflow-dock"]');
  await ready('[data-testid="static-flowchart-dock"]');
  assert.equal(await evaluate("document.querySelector('[data-testid=\"canvas-floating-blueprint\"]')"), null, "legacy floating blueprint removed");
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=\"static-flowchart-dag\"] .sf-node').length"), 8, "8 multi-row static flowchart nodes rendered (7 modules + structural summary)");
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=\"static-flowchart-dag\"] .sf-node .sf-node-icon').length"), 8, "all 8 flowchart nodes render monochrome geometric icons");

  // Exterior contour popover mounted cleanly in far-right utility rail (`外形`)
  await press('[data-testid="rail-exterior-trigger"]');
  await ready('[data-testid="rail-exterior-popover"]');
  assert.ok(await evaluate("document.querySelector('[data-testid=rail-exterior-popover]')?.textContent.includes('全机外轮廓配置')"), "right utility rail exterior popover hosts 全机外轮廓配置");
  await keypress("Escape");
  await expectGraph("!document.querySelector('[data-testid=rail-exterior-popover]')", "exterior popover closes cleanly");

  // Headerless BlueprintViewport: zero toolbar bar, floating [侧视 | 剖面] (no 3D/Blender) & floating right controls
  const bpFloatCheck = await evaluate(`(() => {
    const vp = document.querySelector('[data-testid=blueprint-viewport]');
    const toolbar = vp?.querySelector('.bpv-toolbar');
    const tl = vp?.querySelector('.bpv-float-tl')?.getBoundingClientRect();
    const tr = vp?.querySelector('.bpv-float-tr')?.getBoundingClientRect();
    const modeBtns = [...(vp?.querySelectorAll('.bpv-mode-tabs [data-value]') || [])].map(el => el.dataset.value);
    const hasIsoOrBlender = Boolean(vp?.querySelector('[data-value="iso"], [data-value="blender"]'));
    return {
      ok: Boolean(vp && !toolbar && tl && tr) && tl.right <= tr.left + 1 && modeBtns.join(',') === 'side,section' && !hasIsoOrBlender,
      modeBtns, hasIsoOrBlender,
    };
  })()`);
  assert.equal(bpFloatCheck.ok, true, "BlueprintViewport is headerless 2-mode (side|section) with floating controls: " + JSON.stringify(bpFloatCheck));

  // Switch BlueprintViewport views: pure side -> pure section -> Layers toggle -> pure side
  assert.equal(await evaluate("document.querySelector('[data-testid=blueprint-viewport]')?.dataset.mode"), "side", "BlueprintViewport starts in pure side view");
  assert.ok(await evaluate("Boolean(document.querySelector('[data-testid=blueprint-viewport] .bpv-side-svg'))"), "side elevation SVG rendered");
  await press('[data-testid="blueprint-viewport"] .bpv-mode-tabs [data-value="section"]');
  await expectGraph("document.querySelector('[data-testid=blueprint-viewport]')?.dataset.mode === 'section' && Boolean(document.querySelector('[data-testid=blueprint-viewport] .bpv-section-svg'))", "BlueprintViewport switches to pure cross-section mode");
  await assertWorkbenchHygiene("BlueprintViewport cross-section mode");

  // Open Layers popover, toggle one layer off then restore
  await press('[data-testid="blueprint-layers-trigger"]');
  await ready('.bpv-layers-popover');
  assert.ok(await evaluate("document.querySelector('[data-testid=blueprint-layers-trigger]')?.textContent.includes('10/10')"), "Layers starts with 10/10 active");
  await press('.bpv-layers-popover [aria-label="站位标尺"]');
  await expectGraph("document.querySelector('[data-testid=blueprint-layers-trigger]')?.textContent.includes('9/10')", "disabling ruler layer updates counter to 9/10");
  await press('.bpv-layers-popover [aria-label="站位标尺"]');
  await expectGraph("document.querySelector('[data-testid=blueprint-layers-trigger]')?.textContent.includes('10/10')", "re-enabling ruler layer restores 10/10");
  await keypress("Escape");
  await expectGraph("!document.querySelector('.bpv-layers-popover')", "Layers popover closes cleanly");
  await press('[data-testid="blueprint-viewport"] .bpv-mode-tabs [data-value="side"]');
  await expectGraph("document.querySelector('[data-testid=blueprint-viewport]')?.dataset.mode === 'side'", "BlueprintViewport returns to pure side view");

  // Bidirectional Blueprint <-> Table sync: click frame on blueprint -> syncs callout & selects row in 隔框与长桁; heatmap stays painted
  await evaluate("document.querySelectorAll('[data-testid=blueprint-viewport] .bpv-side-svg [data-pick-group=\"frames\"]')[4]?.dispatchEvent(new MouseEvent('click', {bubbles: true}))");
  await ready('[data-testid="blueprint-sync-callout"]');
  const firstCallout = await evaluate("document.querySelector('[data-testid=blueprint-sync-callout]')?.textContent?.trim() || ''");
  assert.ok(firstCallout.includes("框") && !firstCallout.includes("FR.") && !firstCallout.includes("联动选中："), "clicking frame displays clean Chinese callout without FR. or 联动选中：: " + firstCallout);
  assert.ok(await evaluate("document.querySelectorAll('[data-testid=blueprint-viewport] .bpv-seg-band[data-heat-tone]').length >= 2"), "blueprint thermal heatmap stays visible while frame selection callout is active");
  await expectGraph("document.querySelector('[data-testid=aircraft-design-dock]')?.dataset.activeTab === 'frames' && Boolean(document.querySelector('.ad-frame-row[data-state=\"selected\"]'))", "clicking frame in blueprint highlights matching row in 隔框与长桁");
  await evaluate("document.querySelectorAll('.ad-frame-row')[2]?.click()");
  await expectGraph(`(document.querySelector('[data-testid=blueprint-sync-callout]')?.textContent?.trim() || '') !== ${JSON.stringify(firstCallout)}`, "clicking another row in 隔框与长桁 updates blueprint sync callout");
  await press('[data-testid^="design-rail-seg-"]');

  // On-demand Advanced Orchestration modal via VerticalUtilityRail (duplicate compact 编排 button removed) & Formula Trace + Sankey -> Blueprint Hover Linkage
  await press('[data-testid="rail-orchestration-btn"]');
  await ready('.wb-orchestration-dialog .react-flow');
  await expectGraph("document.querySelectorAll('.wb-orchestration-dialog .react-flow__node').length === 7", "orchestration modal renders canonical 7-node parametric DAG");
  await keypress("Escape");
  await expectGraph("!document.querySelector('.wb-orchestration-dialog')", "orchestration modal closes cleanly");

  // Standalone Calculation Book tab (all node MathML traces + Flowchart click-to-jump) & Results tab (Sankey + 3D Envelope)
  await setResultsSubTab("trace");
  await press('[data-testid="static-flowchart-dag"] [data-flow-module="mod_glazing_solar"]');
  await expectGraph("/透明|舷窗/.test(document.querySelector('#workflow-formula-trace .cb-chapter.is-selected h3')?.textContent || '')", "clicking mod_glazing_solar highlights matching Calculation Book chapter");
  await expectGraph("document.querySelectorAll('[data-testid=calcbook-chapters] .cb-chapter').length >= 7", "Calculation Book displays full flow chapters continuously");
  await setResultsSubTab("breakdown");
  await ready('[data-testid="workflow-sankey"]');
  assert.ok(await evaluate("document.querySelectorAll('[data-testid=workflow-sankey] .sankey-ribbon').length >= 6"), "interactive Sankey ribbons rendered");
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=heat-breakdown] [data-heat-scope]').length"), 0, "redundant Sankey zone-filter buttons removed");

  // Hover a Sankey zone card -> Blueprint highlights matching zone segments & shows heat callout
  const zoneCenter = await center('[data-testid="workflow-sankey"] [data-sankey-zone]');
  await mouse("mouseMoved", zoneCenter);
  await expectGraph("(document.querySelector('[data-testid=blueprint-viewport]')?.dataset.heatLink || '').startsWith('zone:') && Boolean(document.querySelector('[data-testid=blueprint-heat-callout]'))", "hovering Sankey zone highlights matching blueprint segments");
  await captureQa("04-results-grid-v5.png");
  // Hover a Sankey heat path row -> Blueprint highlights matching physical layer
  const rowCenter = await center('[data-testid="heat-breakdown"] .heat-row[data-heat-node]');
  await mouse("mouseMoved", rowCenter);
  await expectGraph("(document.querySelector('[data-testid=blueprint-viewport]')?.dataset.heatLink || '').startsWith('path:')", "hovering Sankey source path highlights matching blueprint physical layer");
  await mouse("mouseMoved", {x: 8, y: 8});
  await expectGraph("!document.querySelector('[data-testid=blueprint-viewport]')?.dataset.heatLink", "moving pointer away clears blueprint heat highlight");

  await assertWorkbenchHygiene("native vnext-1 results breakdown");
  await setRightTab("design");

  await verifyReports(downloadDir);
  console.log("Chrome verified: native vnext-1 82-case 6998.58 W anchor, 3-theme live switching, 2-row dual-top BlueprintViewport + Flowchart, and formal exports.");

  // =========================================================================
  // 3. Single Locked Built-in Baseline in 机型库 (5 Templates in + 新建机型),
  //    Global Search & Diff Filter, Shift-Renumber +2 Frames, Pre-Calc 3-Choice
  //    Save Dialog (Trial-Only + Derived Variant + Direct v2 Update) & Reload.
  // =========================================================================
  // Verify FleetRail keeps exactly 1 locked built-in baseline for thermal_cabin with top-right Lock icon
  const fleetLockCheck = await evaluate(`(() => {
    const lockedCards = [...document.querySelectorAll('[data-testid=fleet-rail] [data-fleet-item][data-locked="true"]')];
    const hasLockIcon = Boolean(document.querySelector('[data-testid=fleet-rail] [data-fleet-item="v2"] [data-testid="fleet-baseline-lock"]'));
    return {lockedCount: lockedCards.length, hasLockIcon};
  })()`);
  assert.equal(fleetLockCheck.lockedCount, 1, "FleetRail keeps single built-in locked baseline: " + JSON.stringify(fleetLockCheck));
  assert.equal(fleetLockCheck.hasLockIcon, true, "built-in baseline renders top-right Lock icon");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"aircraft-editor\"]')"), null, "no fullscreen AircraftEditor rendered");

  // Verify v4 pure-icon hover rail + dynamic planform compartment icons (with zero bottom legend / horizontal segment strip)
  const railCheck = await evaluate(`(() => {
    const rail = document.querySelector('.ad-icon-rail');
    const segBtns = [...document.querySelectorAll('[data-testid^="design-rail-seg-"]')];
    const hasPlanform = segBtns.every(btn => Boolean(btn.querySelector('svg.ad-planform-svg')));
    const hasAddBtn = Boolean(document.querySelector('[data-testid="design-rail-add-seg"]'));
    const hasStructBtns = ['materials', 'frames', 'skeleton'].every(id => Boolean(document.querySelector('[data-testid="design-tab-' + id + '"]')));
    const hasLegend = Boolean(document.querySelector('[data-testid="design-icon-legend"]'));
    const hasSegStrip = Boolean(document.querySelector('[data-testid="assembly-segment-strip"]'));
    return {ok: Boolean(rail) && segBtns.length >= 2 && hasPlanform && hasAddBtn && hasStructBtns && !hasLegend && !hasSegStrip, segCount: segBtns.length};
  })()`);
  assert.equal(railCheck.ok, true, "v4 pure-icon rail renders structural icons + planform compartment icons: " + JSON.stringify(railCheck));

  // Global Parameter Search across panels (search "透射" -> jump to owning panel)
  await evaluate("document.querySelector('[data-testid=design-param-search]').focus()");
  await fill('[data-testid="design-param-search"]', "透射");
  await ready('[data-testid="design-search-results"] [data-search-path]');
  await press('[data-testid="design-search-results"] [data-search-path]');
  await fill('[data-testid="design-param-search"]', "");
  await press('[data-testid^="design-rail-seg-"]');
  await assertWorkbenchHygiene("vnext-1 panel 1 segment assembly");
  await capture("workflow-vnext-skeleton.png");

  // Verify parenthesis-free menu labels & pane titles on AircraftDesignDock
  const railParenLeak = await evaluate(`(() => {
    const title = document.querySelector('[data-testid=design-pane-title]')?.textContent?.trim() || '';
    const labels = [...document.querySelectorAll('[data-testid=design-icon-rail] button[aria-label]')].map(b => b.getAttribute('aria-label') || '');
    const badLabels = labels.filter(l => /[()（）]/.test(l));
    return {title, titleHasParen: /[()（）]/.test(title), badLabels};
  })()`);
  assert.equal(railParenLeak.titleHasParen, false, "design-pane-title must not contain parentheses: " + JSON.stringify(railParenLeak));
  assert.deepEqual(railParenLeak.badLabels, [], "design-icon-rail labels must not contain parentheses: " + JSON.stringify(railParenLeak));

  // Verify clicking segment name input inside 整机总览 stays in 整机总览 (does NOT teleport away), while open-segment enters single-segment view
  await press('[data-testid="design-tab-skeleton"]');
  await ready('[data-testid="panel-skeleton"]');
  await press('[data-testid="panel-skeleton"] input[data-path="model.segments.0.name"]');
  assert.ok(await evaluate("Boolean(document.querySelector('[data-testid=panel-skeleton]'))"), "clicking segment name input in 整机总览 must stay in 整机总览 without jumping");
  await press('[data-testid^="open-segment-"]');
  await ready('[data-testid="assembly-3col-inspector"]');

  // Switch to Frames & Stringers via icon rail -> verify modernized timeline, editable grouped rules (no 展开), click-row expand, custom grouping & blueprint range sync
  await press('[data-testid="design-tab-frames"]');
  await ready('[data-testid="panel-frames"]');
  await ready('[data-testid="frame-timeline-strip"]');
  await ready('[data-testid="frame-groups-table"]');
  const groupTableText = await evaluate("document.querySelector('[data-testid=frame-groups-table]')?.textContent || ''");
  assert.equal(groupTableText.includes("展开"), false, "frame group table must not render 展开 action");
  assert.ok(await evaluate("document.querySelectorAll('[data-testid=frame-groups-table] tbody tr.ad-fg-row input').length >= 3"), "frame group rows expose inline editable cells");

  // Clicking a multi-frame group row opens contextual batch bar (批量修改 + 设为分组 + 区间插入), syncs blueprint range highlight, AND expands inline member frames
  await press('[data-testid="frame-groups-table"] tbody tr.ad-fg-row .ad-fg-range-cell');
  await ready('[data-testid="frame-batch-bar"]');
  await ready('[data-testid="frame-batch-make-group"]');
  await ready('[data-testid="blueprint-frame-range-highlight"]');
  await ready('[data-testid^="frame-group-expanded-"]');
  const batchBarText = await evaluate("document.querySelector('[data-testid=frame-batch-bar]')?.textContent || ''");
  assert.ok(batchBarText.includes("批量修改") && !batchBarText.includes("批量统改") && !batchBarText.includes("插框"), "batch bar uses 批量修改 and 插入 copy: " + batchBarText);

  // P2-5 browser regression: malformed partial numeric draft ("1e", where input.value==="" & validity.badInput===true) must block partial apply & mark aria-invalid.
  await fill('[data-testid="frame-batch-bar"] input[aria-label="批量框高 (mm)"]', "50");
  await expectGraph("document.querySelector('[data-testid=frame-batch-apply]')?.disabled === false", "valid height draft enables batch apply");
  await press('[data-testid="frame-batch-bar"] input[aria-label="批量框厚 (mm)"]');
  await page.request("Input.insertText", {text: "1e"});
  await expectGraph(`(() => {
    const thick = document.querySelector('[data-testid=frame-batch-bar] input[aria-label="批量框厚 (mm)"]');
    const apply = document.querySelector('[data-testid=frame-batch-apply]');
    return Boolean(thick?.validity?.badInput) && thick?.getAttribute('aria-invalid') === 'true' && Boolean(apply?.disabled);
  })()`, "badInput partial draft blocks batch apply and marks aria-invalid");
  // Switching batch mode loft -> uniform clears stale badInputs so valid drafts remain applicable.
  await press('[data-testid="frame-batch-mode"] [data-value="loft"]');
  await press('[data-testid="frame-batch-mode"] [data-value="uniform"]');
  await expectGraph("document.querySelector('[data-testid=frame-batch-apply]')?.disabled === false", "switching batch mode clears stale badInputs");
  await fill('[data-testid="frame-batch-bar"] input[aria-label="批量框高 (mm)"]', "");

  await captureQa("02-modeling-frames-v5.png");
  await assertWorkbenchHygiene("vnext-1 panel 2 frames & stringers");
  await capture("workflow-vnext-frames-stringers.png");

  // Switch to detail mode to verify virtualized table + InsertFramesPopover (+2 frames, zero 1a/1b, zero AI kicker)
  await press('[data-testid="frames-view-mode"] [data-value="detail"]');
  await ready('[data-testid="frames-table-viewport"]');

  const frameCountBefore = await evaluate("Number(document.querySelector('[data-testid=frames-table-viewport]')?.dataset.totalRows)");
  assert.ok(frameCountBefore >= 10, `expected >= 10 frames before insertion, got ${frameCountBefore}`);

  await evaluate("document.querySelector('[data-testid=\"insert-frames-trigger-2\"]')?.scrollIntoView({block: 'center', inline: 'end'})");
  await press('[data-testid="insert-frames-trigger-2"]');
  await ready('[data-testid="insert-frames-popover"]');
  // P2-4 browser regression: baseline frame 6 (index 2, segment_length interpolated spacing) keeps split_interval enabled & active.
  const splitModeState = await evaluate(`(() => {
    const btn = document.querySelector('[data-testid=insert-frames-popover] [data-value="split_interval"]');
    return {exists: Boolean(btn), disabled: Boolean(btn?.disabled), state: btn?.getAttribute('data-state')};
  })()`);
  assert.equal(splitModeState.exists && !splitModeState.disabled && splitModeState.state === "on", true, "interpolated frame enables and selects split_interval: " + JSON.stringify(splitModeState));
  await fill('[data-testid="insert-frames-popover"] input[aria-label="插入框数量"]', "2");
  await ready('[data-testid="insert-frames-preview"]');
  const diffPreview = await evaluate(`(() => {
    const chips = [...document.querySelectorAll('[data-testid=insert-frames-preview] .ad-diff-chip')].map(el => el.textContent.trim());
    const text = document.querySelector('[data-testid=insert-frames-preview]')?.textContent || '';
    const popText = document.querySelector('[data-testid=insert-frames-popover]')?.textContent || '';
    return {chips, text, popText};
  })()`);
  assert.ok(diffPreview.chips.length > 0 && diffPreview.text.includes("重排"), "live Diff preview shows shifted renumbering chips: " + JSON.stringify(diffPreview));
  assert.equal(/UUID|纯数字顺延/.test(diffPreview.popText), false, "InsertFramesPopover must not contain AI kicker jargon: " + diffPreview.popText);

  await press('[data-testid="insert-frames-confirm"]');
  await expectGraph(`!document.querySelector('[data-testid=insert-frames-popover]') && Number(document.querySelector('[data-testid=frames-table-viewport]')?.dataset.totalRows) === ${frameCountBefore + 2}`, "confirming insert grows frame count by +2");

  // Assert zero 1a/1b suffixed frame labels across frame inputs and entire DOM
  const suffixLeak = await evaluate(`(() => {
    const labelInputs = [...document.querySelectorAll('[data-testid=frames-table-viewport] input[aria-label="框号"]')].map(el => el.value.trim());
    const badLabels = labelInputs.filter(v => /\\b\\d+[ab]\\b/i.test(v));
    const domBad = (document.querySelector('[data-testid=frames-table-viewport]')?.textContent || '').match(/\\b1[ab]\\b/gi) || [];
    return {badLabels, domBad};
  })()`);
  assert.deepEqual(suffixLeak.badLabels, [], "zero 1a/1b frame labels after shift insertion");
  assert.deepEqual(suffixLeak.domBad, [], "zero 1a/1b text anywhere in frames viewport");

  // Click typical stringers one-click recompute
  await evaluate("document.querySelector('[data-testid=\"recompute-stringers-btn\"]')?.scrollIntoView({block: 'center'})");
  await press('[data-testid="recompute-stringers-btn"]');
  await ready('.ad-recompute-notice');

  // Switch to Panel ③ 材料与默认 -> verify dual-column wall section & outer-to-inner air gap order
  await press('[data-testid="design-tab-materials"]');
  await ready('[data-testid="panel-materials"]');
  await press('[data-testid="materials-sub-wall"]');
  await ready('[data-testid="panel-wall"]');
  await ready('[data-testid="wall-dual-columns"]');
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=wall-dual-columns] [data-testid=stack-section]').length"), 2, "wide wall panel renders both rib and net_skin StackSection SVGs side-by-side");
  const gapOrder = await evaluate("[...document.querySelectorAll('[data-testid=wall-dual-columns] [data-region=\"net_skin\"] [data-gap-order=\"outer-to-inner\"] .ad-gap-card > .ad-gap-head .ad-caption > span:first-of-type')].map(el => el.textContent.trim())");
  assert.deepEqual(gapOrder, ["外侧空气夹层", "内侧空气夹层"], "net_skin air gaps strictly follow outer-to-inner order");
  await assertWorkbenchHygiene("vnext-1 panel 3 materials & wall properties");

  // Switch sub-tab to 地板、舷窗与内热源 -> select segment via compact WorkflowSelect dropdown -> verify FloorSectionSVG renders for handoff_wingbox and hides completely for specified_u
  await press('[data-testid="materials-sub-floor"]');
  await ready('[data-testid="panel-floor-glazing"]');
  await press('[data-testid="panel-floor-glazing"] [data-testid="dock-segment-select"]');
  await ready('[role="listbox"] [role="option"]');
  await evaluate("([...document.querySelectorAll('[role=listbox] [role=option]')].find(el => el.textContent.includes('地板') || el.textContent.includes('客舱')) || document.querySelector('[role=listbox] [role=option]'))?.click()");
  await expectGraph("!document.querySelector('[role=listbox]')", "dock segment dropdown closed");
  await press('[data-testid="floor-template-switcher"] [data-value="handoff_wingbox"]');
  await ready('[data-testid="floor-section"]');
  await press('[data-testid="floor-template-switcher"] [data-value="specified_u"]');
  await expectGraph("!document.querySelector('[data-testid=floor-section]')", "specified_u hides oversized FloorSectionSVG completely");
  await captureQa("02b-materials-floor-v6.png");
  await press('[data-testid="floor-template-switcher"] [data-value="handoff_wingbox"]');
  await ready('[data-testid="floor-section"]');
  await assertWorkbenchHygiene("vnext-1 panel 3b floor & glazing");

  // Verify "仅看已修改" diff filter shows modified items and closes cleanly
  await ready('[data-testid="design-diff-toggle"]:not([disabled])');
  await press('[data-testid="design-diff-toggle"]');
  await ready('[data-testid="design-diff-panel"]');
  assert.ok(await evaluate("document.querySelectorAll('[data-testid=design-diff-panel] tbody tr').length >= 1"), "diff panel lists modified parameters");
  await press('[data-testid="design-diff-toggle"]');
  await expectGraph("!document.querySelector('[data-testid=design-diff-panel]')", "diff panel closes back to structural table");

  // Frictionless working-branch calculation on built-in baseline (NO blocking modal!)
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-workbench]')?.dataset.designDirty"), "true", "workbench exposes data-design-dirty=true");
  await runPrimaryCalc(82);
  assert.equal(await evaluate("document.querySelector('[data-testid=\"save-before-calc-dialog\"]')"), null, "calculating modified baseline does not pop blocking save modal");
  const libCountAfterTrial = await evaluate("(async () => { const r = await fetch('/api/library/aircraft'); return (await r.json()).count; })()");
  assert.equal(libCountAfterTrial, 0, "frictionless trial run writes zero files to disk library until explicitly saved");

  // Explicit Save via Far-Right VerticalUtilityRail (`rail-save-btn`) -> opens Save Dialog -> save as derived variant
  await press('[data-testid="rail-save-btn"]');
  await ready('[data-testid="save-before-calc-dialog"]');
  await ready('[data-testid="save-dialog-topology-hint"]');
  const autoName = await evaluate("document.querySelector('[data-testid=save-dialog-name-input]')?.value || ''");
  assert.ok(autoName.includes("座舱结构基准机") && autoName.includes("+2框"), "smart auto-name reflects topology edit: " + autoName);
  await press('[data-testid="save-choice-variant"]');
  await expectGraph("document.querySelector('[data-testid=workflow-workbench]')?.dataset.designDirty === 'false' && Boolean(document.querySelector('[data-fleet-item][data-lineage=\"child\"]'))", "derived variant persists and attaches under parent lineage in FleetRail");
  const savedChildId = await evaluate("document.querySelector('[data-fleet-item][data-lineage=\"child\"]')?.dataset.fleetItem");
  assert.ok(savedChildId, "persisted derived variant has library fleet item id");

  // Edit user-owned derived variant (zone cabin temp 24 -> 23) -> direct 保存并计算 -> PUT persists revision 2 with zero visible v2 badge
  await press('[data-testid^="design-rail-seg-"]');
  await ready('[data-path="model.zones.0.default_temp_c"]');
  await evaluate("document.querySelector('[data-path=\"model.zones.0.default_temp_c\"]').focus()");
  await fill('[data-path="model.zones.0.default_temp_c"]', "23");
  await evaluate("document.querySelector('[data-path=\"model.zones.0.default_temp_c\"]').blur()");
  await expectGraph("document.querySelector('[data-testid=workflow-workbench][data-active=\"true\"] [data-testid=workflow-calculate]')?.textContent.trim() === '保存并计算'", "user-owned variant primary CTA offers clean 保存并计算 without v2 tag");
  await runPrimaryCalc(82);
  assert.equal(await evaluate("document.querySelector('[data-testid=\"model-version-badge\"]')"), null, "v5 never renders visible v2 badge after save");
  assert.equal(await evaluate("document.querySelector('[data-fleet-item][data-active=\"true\"]')?.dataset.revision"), "2", "internal data-revision advances to 2 on active fleet card");
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-workbench]')?.dataset.designDirty"), "false", "designDirty clears after save & calculate");
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-workbench]')?.dataset.calcStale"), "false", "calcStale clears after save & calculate");

  // Verify global Ctrl+Z after saving re-triggers designDirty, then Ctrl+Y restores clean revision 2!
  await evaluate("document.activeElement?.blur?.()");
  await keypress("z", 2);
  await expectGraph("document.querySelector('[data-testid=workflow-workbench]')?.dataset.designDirty === 'true'", "global Ctrl+Z after save reverts draft and re-triggers designDirty");
  await keypress("y", 2);
  await expectGraph("document.querySelector('[data-testid=workflow-workbench]')?.dataset.designDirty === 'false' && document.querySelector('[data-testid=workflow-workbench]')?.dataset.calcStale === 'false'", "global Ctrl+Y restores clean saved state");

  // Real browser reload persistence check: verify saved revision 2 derived variant reloads from disk!
  await page.request("Page.reload");
  await eventually(
    () => evaluate(`Boolean(document.querySelector('[data-fleet-item=${JSON.stringify(savedChildId)}][data-lineage="child"]'))`),
    "persisted derived variant restored in FleetRail after browser reload",
  );
  await press(`[data-fleet-item=${JSON.stringify(savedChildId)}]`);
  await mouse("mouseMoved", {x: 8, y: 8});
  await expectGraph("!document.querySelector('[data-testid=\"tno-hover-breakdown\"]')", "reloaded fleet hover card dismissed");
  await eventually(
    () => evaluate("document.querySelector('[data-testid=workflow-workbench][data-active=\"true\"]')?.dataset.runState === 'ok' && document.querySelector('[data-fleet-item][data-active=\"true\"]')?.dataset.revision === '2'"),
    "reloaded derived variant opens cleanly at revision 2",
  );
  await captureQa("01b-modeling-derived-tree-v5.png");
  console.log("Chrome verified: unified native vnext-1, global search & diff, 3-choice save decision (trial + derived variant + direct v2), Ctrl+Z/Y, and real disk reload persistence.");

  // =========================================================================
  // 4. Right-Pane Standalone ScenarioWorkbench (H / V<->Ma / f=0.18 Live
  //    Derivation + Batch Generator) & 3D Envelope Linkage.
  // =========================================================================
  await setRightTab("scenarios");
  await ready('[data-testid="scenario-workbench"]');
  const swCols = await evaluate("[...document.querySelectorAll('[data-testid=scenario-workbench] thead th')].map(el => el.textContent.trim())");
  assert.equal(swCols.length, 9, "v5 ScenarioWorkbench declutters main table to 9 columns (removes 恢复系数 f): " + JSON.stringify(swCols));
  assert.equal(swCols.some(c => c.includes("恢复系数")), false, "恢复系数 moved into row drawer");

  const scenariosBefore = await evaluate("document.querySelectorAll('[data-testid=scenario-workbench] tbody tr.wb-sw-row').length");
  await evaluate("[...document.querySelectorAll('[data-testid=scenario-workbench] header button')].find(b => b.textContent.includes('新增工况')).click()");
  await expectGraph(`document.querySelectorAll('[data-testid=scenario-workbench] tbody tr.wb-sw-row').length === ${scenariosBefore + 1}`, "ScenarioWorkbench adds a new flight scenario row");

  // Edit the newly added flight row to H = 11000 m, verify recovery factor in drawer & telemetry tab, toggle speed units (Ma -> m/s -> kt -> Ma)
  const newRowId = await evaluate("[...document.querySelectorAll('[data-testid=scenario-workbench] tbody tr.wb-sw-row')].at(-1)?.dataset.scenarioId");
  assert.ok(newRowId, "newly added scenario row has data-scenario-id");
  const newRowSel = `[data-testid="scenario-workbench"] tr.wb-sw-row[data-scenario-id="${newRowId}"]`;
  await evaluate(`document.querySelector(${JSON.stringify(newRowSel)})?.scrollIntoView({block: 'center'})`);
  const altInputSel = `${newRowSel} input[aria-label^="高度 "]`;
  await evaluate(`document.querySelector(${JSON.stringify(altInputSel)}).focus()`);
  await fill(altInputSel, "11000");
  await setTimeout(60);
  await evaluate(`document.querySelector(${JSON.stringify(altInputSel)}).blur()`);
  await expectGraph(`document.querySelector(${JSON.stringify(altInputSel)})?.value === '11000'`, "new flight scenario altitude commits to 11000 m");

  const detailSel = `[data-detail-for="${newRowId}"]`;
  await ready(`${detailSel} [data-testid="scenario-detail-tabs"]`);
  const rfVal = await evaluate(`document.querySelector(${JSON.stringify(detailSel + ' input[data-field="recovery_factor"]')})?.value`);
  assert.equal(Number(rfVal), 0.18, `new flight scenario drawer uses f=0.18 recovery factor (got ${rfVal})`);
  assert.ok(await evaluate(`Boolean(document.querySelector(${JSON.stringify(detailSel + ' [role="switch"][aria-label="冷天不计日照"]')}))`), "drawer uses modern Switch for 冷天不计日照");

  // Switch drawer tab to 计算明细 -> verify plain-Chinese telemetry with 22630 Pa -> test Astra P2-1 state reset on row switch & duplicate
  await press(`${detailSel} [data-testid="scenario-detail-tabs"] [data-value="telemetry"]`);
  await expectGraph(`document.querySelector(${JSON.stringify(detailSel + ' [data-testid="scenario-detail-telemetry"]')})?.textContent.includes('22630 Pa')`, "计算明细 tab displays exact 22630 Pa atmospheric pressure at 11000 m");

  // P2-1 live verification: open ambient popover on newRowId while on telemetry tab -> expand first row -> must reset to advanced tab & close ambient popover
  await press(`${newRowSel} [data-ambient-trigger-for="${newRowId}"]`);
  await ready(`[data-ambient-popover-for="${newRowId}"]`);
  const firstRowId = await evaluate("document.querySelector('[data-testid=scenario-workbench] tbody tr.wb-sw-row')?.dataset.scenarioId");
  assert.ok(firstRowId && firstRowId !== newRowId, "distinct first scenario row available for P2-1 reset check");
  const firstRowSel = `[data-testid="scenario-workbench"] tr.wb-sw-row[data-scenario-id="${firstRowId}"]`;
  await evaluate(`document.querySelector(${JSON.stringify(firstRowSel)})?.scrollIntoView({block: 'center'})`);
  await press(`${firstRowSel} button[aria-label^="详细 "]`);
  await expectGraph(`Boolean(document.querySelector('[data-detail-for=' + ${JSON.stringify(firstRowId)} + '] [data-testid="scenario-detail-advanced"]')) && !document.querySelector('[data-ambient-popover-for]')`, "switching expanded scenario row resets detailTab to advanced and closes ambient popover");

  // Switch first row to telemetry -> duplicate -> duplicated row must open on advanced tab, then delete duplicate and re-expand newRowId
  await press(`[data-detail-for="${firstRowId}"] [data-testid="scenario-detail-tabs"] [data-value="telemetry"]`);
  await ready(`[data-detail-for="${firstRowId}"] [data-testid="scenario-detail-telemetry"]`);
  await press(`${firstRowSel} button[aria-label^="复制 "]`);
  await expectGraph(`document.querySelectorAll('[data-testid=scenario-workbench] tbody tr.wb-sw-row').length === ${scenariosBefore + 2}`, "duplicating scenario adds row");
  const dupRowId = await evaluate("[...document.querySelectorAll('[data-testid=scenario-workbench] tbody tr.wb-sw-row')][1]?.dataset.scenarioId");
  await expectGraph(`Boolean(document.querySelector('[data-detail-for=' + ${JSON.stringify(dupRowId)} + '] [data-testid="scenario-detail-advanced"]'))`, "duplicating scenario resets detailTab to advanced");
  await press(`[data-testid="scenario-workbench"] tr.wb-sw-row[data-scenario-id="${dupRowId}"] button[aria-label^="删除 "]`);
  await expectGraph(`document.querySelectorAll('[data-testid=scenario-workbench] tbody tr.wb-sw-row').length === ${scenariosBefore + 1}`, "cleanup deletes temporary duplicated row");

  await evaluate(`document.querySelector(${JSON.stringify(newRowSel)})?.scrollIntoView({block: 'center'})`);
  await press(`${newRowSel} button[aria-label^="详细 "]`);
  await ready(`${detailSel} [data-testid="scenario-detail-advanced"]`);

  const derivedMach = await evaluate(`(() => {
    const items = [...document.querySelectorAll(${JSON.stringify(newRowSel + " .wb-sw-derived-item")})].map(el => el.textContent.trim());
    const speed = Number(document.querySelector(${JSON.stringify(newRowSel + ' input[aria-label^="速度 "]')})?.value);
    return {tEnv: items[0], tSkin: items[1], qSolar: items[2], speed};
  })()`);
  assert.equal(derivedMach.tEnv, "-56.5°", "H=11000 m ISA derives exact T_env = -56.5°C: " + JSON.stringify(derivedMach));
  assert.ok(derivedMach.tSkin?.includes("-32.2°"), "H=11000 m Ma=0.79 f=0.18 derives exact T_skin = -32.2°C: " + JSON.stringify(derivedMach));
  assert.ok(derivedMach.speed > 0.5 && derivedMach.speed < 1.5, `initial speed in Mach (${derivedMach.speed})`);

  // Toggle global speed unit: Ma -> m/s -> kt -> Ma
  await press('[data-testid="scenario-workbench"] [aria-label="全局速度单位"] [data-value="tas_ms"]');
  await expectGraph(`Number(document.querySelector(${JSON.stringify(newRowSel + ' input[aria-label^="速度 "]')})?.value) > 200`, "switching speed unit to m/s converts Ma to TAS m/s (> 200)");
  const derivedMs = await evaluate(`[...document.querySelectorAll(${JSON.stringify(newRowSel + " .wb-sw-derived-item")})].map(el => el.textContent.trim())`);
  assert.equal(derivedMs[0], derivedMach.tEnv, "T_env stays invariant across speed unit toggle");
  assert.equal(derivedMs[1], derivedMach.tSkin, "T_skin stays invariant across speed unit toggle");

  await press('[data-testid="scenario-workbench"] [aria-label="全局速度单位"] [data-value="tas_kt"]');
  await expectGraph(`Number(document.querySelector(${JSON.stringify(newRowSel + ' input[aria-label^="速度 "]')})?.value) > 400`, "switching speed unit to kt converts TAS to knots (> 400)");
  await press('[data-testid="scenario-workbench"] [aria-label="全局速度单位"] [data-value="mach"]');
  await expectGraph(`Number(document.querySelector(${JSON.stringify(newRowSel + ' input[aria-label^="速度 "]')})?.value) < 2`, "switching back to Ma restores Mach display");

  // Assert scenario edit keeps designDirty === false (primary CTA does NOT prompt to save aircraft!)
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-workbench]')?.dataset.designDirty"), "false", "editing scenarios keeps designDirty strictly false");
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-workbench][data-active=\"true\"] [data-testid=workflow-calculate]')?.textContent.includes('保存')"), false, "primary CTA never demands saving model for scenario-only edits");
  await assertWorkbenchHygiene("vnext-1 ScenarioWorkbench");
  await capture("workflow-vnext-scenarios.png");
  await captureQa("03-scenarios-v5.png");

  // Open Handoff Batch Generator dialog, verify preview count, then close
  await press('[data-testid="open-batch-generator"]');
  await ready('[data-testid="handoff-batch-dialog"]');
  const batchPreview = await evaluate("document.querySelector('[data-testid=handoff-batch-preview]')?.textContent || ''");
  assert.ok(batchPreview.includes("82") && batchPreview.includes("°C"), "batch generator shows 82-case preview and T_skin bounds: " + batchPreview);
  await assertWorkbenchHygiene("HandoffBatchGeneratorDialog");
  await keypress("Escape");
  await expectGraph("!document.querySelector('[data-testid=handoff-batch-dialog]')", "batch generator dialog closes cleanly");

  // Run primary calculation (83 cases) -> primary CTA settles back to 运行计算 while designDirty stays false
  await runPrimaryCalc(scenariosBefore + 1);
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-workbench]')?.dataset.designDirty"), "false", "designDirty remains false after scenario calculation");
  assert.equal(await evaluate("document.querySelector('[data-testid=workflow-workbench][data-active=\"true\"] [data-testid=workflow-calculate]')?.textContent.trim()"), "运行计算", "primary CTA reads 运行计算 when model is clean and calculated");

  // Switch to Unified CSS Grid Results view -> verify ZERO KPI cards, ZERO opaque 3D label boxes, layers popover, drag rotation & expand toggle
  await setStageMode("envelope");
  await ready('[data-testid="results-grid"]');
  await ready('[data-testid="envelope-3d"]');
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=results-grid] .envelope-kpi').length"), 0, "v4 removes KPI cards from Results Grid");
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=envelope-3d] .ev-tag rect').length"), 0, "v4 removes opaque white <rect> behind 3D extreme labels");
  assert.equal(await evaluate("document.querySelector('[data-testid=envelope-3d] .ev-layers')"), null, "v4 moves layer checkboxes into header 图层 popover");
  assert.ok(await evaluate("Boolean(document.querySelector('[data-testid=envelope-zero-plane]'))"), "3D zero reference plane rendered");
  const cubeSvg = '[data-testid="envelope-3d"] .ev-stage > svg';
  const beforeYaw = await evaluate(`document.querySelector(${JSON.stringify(cubeSvg)})?.dataset.yaw`);
  const cubeCenter = await center(cubeSvg);
  await drag(cubeCenter, {x: cubeCenter.x + 56, y: cubeCenter.y - 20});
  await expectGraph(`document.querySelector(${JSON.stringify(cubeSvg)})?.dataset.yaw !== ${JSON.stringify(beforeYaw)}`, "3D envelope rotates smoothly on pointer drag");
  await assertWorkbenchHygiene("vnext-1 3D Envelope view");
  await capture("workflow-vnext-envelope-3d.png");
  console.log("Chrome verified: ScenarioWorkbench (H=11000m, f=0.18, Ma/m/s/kt conversion, batch generator, designDirty=false) & Unified Results Grid + Transparent 3D Envelope.");

  // =========================================================================
  // 5. Left-Pane Placeholder Agent Sidebar (AgentDock) & Tool Bus Closed Loop
  //    (hard_fail block + locate conflict, pass apply + undo, BYOK memory-only).
  // =========================================================================
  await setLeftTab("agent");
  await ready('[data-testid="agent-dock"]');
  await assertWorkbenchHygiene("AgentDock initial state");

  // 5a. Trigger hard_fail preset ("将首舱段毛蒙皮面积设为 0.5 m²（测试硬阻断）")
  await press('[data-testid="agent-preset-hard_fail_gross_area"]');
  await ready('[data-testid="change-plan-card"][data-gate="hard_fail"]');
  assert.equal(
    await evaluate("document.querySelector('[data-testid=change-plan-card][data-gate=\"hard_fail\"] [data-testid=change-plan-confirm]')?.disabled"),
    true,
    "hard_fail ChangePlanCard disables confirm button",
  );
  await press('[data-testid="change-plan-card"][data-gate="hard_fail"] [data-testid="change-plan-locate"]');
  await expectGraph("document.querySelector('[data-testid=workflow-dock] [data-dock-tab=\"design\"]')?.getAttribute('aria-expanded') === 'true' && document.querySelector('[data-testid=aircraft-design-dock]')?.dataset.activeTab === 'assembly'", "clicking 定位冲突 jumps to right dock Panel ① assembly");

  // 5b. Trigger pass preset ("在 15 框后顺延插入 2 框并等分间距") -> apply -> verify frame count +2 -> undo -> verify restored
  const bpFramesBefore = await evaluate("document.querySelectorAll('[data-testid=blueprint-viewport] .bpv-side-svg [data-pick-group=\"frames\"]').length");
  assert.ok(bpFramesBefore >= 10, `BlueprintViewport reports frame count (${bpFramesBefore})`);

  await press('[data-testid="agent-presets-trigger"]');
  await ready('[data-slot="agent-presets-popover"]');
  await evaluate("[...document.querySelectorAll('[data-slot=\"agent-presets-popover\"] button')].find(b => b.textContent.includes('在 15 框后顺延插入 2 框')).click()");
  await ready('[data-testid="change-plan-card"][data-gate="pass"]');
  await mouse("mouseMoved", {x: 8, y: 8});
  await eventually(() => evaluate("!document.querySelector('[data-slot=tooltip-content]')"), "composer tooltip dismissed before screenshot");
  await assertWorkbenchHygiene("AgentDock with hard_fail and pass ChangePlanCards");
  await capture("workflow-vnext-agent.png");

  await press('[data-testid="change-plan-card"][data-gate="pass"] [data-testid="change-plan-confirm"]');
  await expectGraph(`document.querySelector('[data-testid=change-plan-card][data-plan-state="applied"]') !== null && document.querySelectorAll('[data-testid=blueprint-viewport] .bpv-side-svg [data-pick-group="frames"]').length === ${bpFramesBefore + 2}`, "confirming pass ChangePlanCard increments frame count by +2");

  await press('[data-testid="change-plan-card"][data-plan-state="applied"] [data-testid="change-plan-undo"]');
  await expectGraph(`document.querySelectorAll('[data-testid=blueprint-viewport] .bpv-side-svg [data-pick-group="frames"]').length === ${bpFramesBefore}`, "clicking ChangePlanCard 撤销 restores original frame count");

  // 5c. BYOK memory-only security verification
  await press('[data-testid="agent-mode-trigger"]');
  await ready('[data-testid="agent-byok-popover"]');
  const testSecret = "sk-test-bauhaus-memory-only-987654";
  await fill('[data-testid="agent-byok-apikey"]', testSecret);
  await expectGraph("document.querySelector('[data-testid=agent-mode-trigger]')?.textContent.includes('自定义模型')", "entering API key switches badge to 自定义模型");
  const storageLeak = await evaluate(`(() => {
    const ls = Object.entries(localStorage).map(([k, v]) => k + '=' + v).join('\\n');
    const ss = Object.entries(sessionStorage).map(([k, v]) => k + '=' + v).join('\\n');
    return ls.includes(${JSON.stringify(testSecret)}) || ss.includes(${JSON.stringify(testSecret)});
  })()`);
  assert.equal(storageLeak, false, "BYOK API key is NEVER written to localStorage or sessionStorage");
  await press('[data-testid="agent-byok-clear"]');
  await expectGraph("document.querySelector('[data-testid=agent-mode-trigger]')?.textContent.includes('离线') && document.querySelector('[data-testid=agent-byok-apikey]')?.value === ''", "clicking 清除 wipes key and reverts badge to 离线");
  await keypress("Escape");
  await expectGraph("!document.querySelector('[data-testid=agent-byok-popover]')", "BYOK popover closes cleanly");
  console.log("Chrome verified: AgentDock & Tool Bus closed loop (hard_fail + locate, pass apply + undo, BYOK memory-only).");

  // =========================================================================
  // 6. CreateAircraftDialog (no fullscreen jump) & Multi-Domain Isolation
  //    (equipment_bay: zero BlueprintViewport, zero PhysicsOptionsBar,
  //    StructuredDomainOverview, zero cabin terminology leak).
  // =========================================================================
  await setLeftTab("fleet");
  await ready('[data-testid="fleet-rail"]');
  await press('[data-testid="fleet-create-btn"]');
  await ready('[data-testid="create-aircraft-dialog"]');
  assert.equal(await evaluate("document.querySelectorAll('[data-testid=create-aircraft-dialog] [data-create-source]').length"), 6, "CreateAircraftDialog offers blank plus 5 showcase baselines");
  await press('[data-create-source="blank"]');
  await expectGraph("!document.querySelector('[data-testid=create-aircraft-dialog]') && Boolean(document.querySelector('[data-testid=aircraft-design-dock]'))", "creating blank aircraft lands inline in right-pane AircraftDesignDock");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"aircraft-editor\"]')"), null, "blank creation never mounts fullscreen AircraftEditor");

  // Import equipment_bay project JSON via #project-file
  await evaluate(`(async () => {
    const res = await fetch('/api/workflows?api_version=5');
    const catalog = await res.json();
    const bay = catalog.presets.find(p => p.domain_id === 'equipment_bay');
    const transfer = new DataTransfer();
    transfer.items.add(new File([JSON.stringify(bay.default_project)], 'equipment-bay.json', {type: 'application/json'}));
    const input = document.querySelector('#project-file');
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', {bubbles: true}));
  })()`);
  await expectGraph("document.querySelector('[data-testid=workflow-workbench][data-active=\"true\"]')?.dataset.runState === 'ok' && document.querySelector('[data-domain-id=\"equipment_bay\"]') !== null", "equipment_bay 2nd domain opens and calculates cleanly");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"blueprint-viewport\"]')"), null, "equipment_bay does NOT render BlueprintViewport");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"center-top-viewport\"]')"), null, "equipment_bay omits center-top blueprint slot");
  assert.equal(await evaluate("document.querySelector('[data-testid=\"physics-options-trigger\"]')"), null, "equipment_bay topbar renders zero PhysicsOptionsBar");
  await ready('[data-testid="structured-domain-params"]');
  assert.equal(await evaluate("document.querySelectorAll('.workflow-workbench[data-active=\"true\"] [data-testid=\"static-flowchart-generic\"] .sf-node').length"), 4, "equipment_bay renders 4 manifest modules in static flowchart");
  await assertWorkbenchHygiene("equipment_bay studio & StructuredDomainOverview");

  // Verify zero cabin terminology ("座舱/客舱/驾驶舱") anywhere in equipment_bay active surfaces
  const cabinLeak = await evaluate(`(() => {
    const areas = [
      document.querySelector('.workflow-workbench[data-active="true"] [data-testid="solver-action-strip"]')?.textContent || '',
      document.querySelector('.workflow-workbench[data-active="true"] [data-testid="vertical-utility-rail"]')?.textContent || '',
      document.querySelector('.workflow-workbench[data-active="true"] .wb-center-col')?.textContent || '',
      document.querySelector('.workflow-workbench[data-active="true"] #workflow-sidebar-pane')?.textContent || '',
    ].join('\\n');
    const match = areas.match(/驾驶舱|座舱|客舱/g);
    return match ? [...new Set(match)] : [];
  })()`);
  assert.deepEqual(cabinLeak, [], "zero 座舱/客舱/驾驶舱 terminology leaked into equipment_bay workbench");

  await setResultsSubTab("breakdown");
  await ready('[data-testid="workflow-sankey"]');
  await assertWorkbenchHygiene("equipment_bay sankey");
  await setRightTab("design");
  await capture("workflow-equipment-bay.png");

  // Verify equipment_bay GenericEnvelope renders cleanly beside Sankey under 结果分析 with zero cabin terminology
  await setResultsSubTab("breakdown");
  await ready('[data-testid="generic-envelope"]');
  assert.equal(await evaluate("(() => { const ths = [...document.querySelectorAll('[data-testid=generic-envelope] th')].map(el => el.textContent.trim()); const btn = document.querySelector('[data-testid=generic-envelope] .wb-recalc-btn'); const p = btn ? parseFloat(getComputedStyle(btn).paddingLeft) : 0; return ths[0] === '操作' && p >= 10; })()"), true, "equipment_bay GenericEnvelope renders 操作 header and padded buttons");
  assert.equal(await evaluate("/驾驶舱|座舱|客舱/.test(document.querySelector('[data-testid=generic-envelope]')?.textContent || '')"), false, "zero cabin terminology in equipment_bay GenericEnvelope");
  await setRightTab("design");
  await ready('[data-testid="static-flowchart-generic"]');
  console.log("Chrome verified: multi-domain isolation on equipment_bay (zero BlueprintViewport, zero PhysicsOptionsBar, StructuredDomainOverview, zero cabin terms).");

  // =========================================================================
  // 7. Narrow Desktop (1280x720) & Classic v1 Compatibility + Mobile/Tablet
  //    (1096 / 390) Regression.
  // =========================================================================
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1280, height: 720, deviceScaleFactor: 1, mobile: false});
  await setTimeout(160);
  assert.equal(await evaluate("document.documentElement.scrollWidth"), 1280, "zero horizontal overflow on 4-zone workbench at 1280x720");
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1440, height: 940, deviceScaleFactor: 1, mobile: false});

  /** Open v1 classic example via #project-file to preserve full v1 compatibility regression coverage. */
  async function openClassicV1() {
    await evaluate(`(async () => {
      const res = await fetch('/api/example');
      const data = await res.json();
      const transfer = new DataTransfer();
      transfer.items.add(new File([JSON.stringify(data)], 'classic-v1.json', {type: 'application/json'}));
      const input = document.querySelector('#project-file');
      input.files = transfer.files;
      input.dispatchEvent(new Event('change', {bubbles: true}));
    })()`);
  }
  await openClassicV1();
  await ready("#calculate");
  await click("#calculate");
  await calculated(6);
  await click('[data-view="environment"]');
  assert.equal(await evaluate("document.querySelector('input[name=h_outside_w_m2_k]') !== null"), true);
  assert.equal(await evaluate("document.querySelector('input[name=mach]') === null"), true);
  await choose("#skin-source", "实测或指定温度");
  assert.equal(await evaluate("document.querySelector('input[name=skin_c]') !== null && !document.querySelector('input[name=h_outside_w_m2_k]')"), true);
  await click("#validate-version");
  await eventually(() => evaluate("document.querySelector('#status').dataset.state === 'error'"), "show missing temperature");
  await fill("input[name=skin_c]", "35");
  await click("#validate-version");
  await eventually(() => evaluate("document.querySelector('#status').textContent.includes('参数校验通过')"), "valid version");
  await click("#download-version");
  await eventually(() => existsSync(resolve(downloadDir, "design-envelope-input.json")), "version input JSON");
  const version = JSON.parse(readFileSync(resolve(downloadDir, "design-envelope-input.json"), "utf8"));
  assert.equal(version.scenario_sets.length, 1);
  assert.equal(version.scenario_sets[0].scenarios[0].skin_c, 35);
  await click('[data-scenario-id="flight-hot"]');
  assert.equal(await evaluate("document.querySelector('input[name=mach]') !== null && !document.querySelector('input[name=true_airspeed_m_s]') && !document.querySelector('input[name=h_outside_w_m2_k]')"), true);
  await choose("#flight-speed-source", "真空速");
  assert.equal(await evaluate("document.querySelector('input[name=true_airspeed_m_s]') !== null && !document.querySelector('input[name=mach]')"), true);
  await fill("input[name=true_airspeed_m_s]", "270");
  await click("#calculate");
  await calculated(6);
  await click('[data-view="wall"]');
  assert.equal(await evaluate("document.querySelector('input[name=length_m]').value"), "1.9");
  await choose("#trace-step", "舱外壁传热合计");
  await eventually(() => evaluate("document.activeElement?.matches('[data-step-id=\"wall.total\"]')"), "step focus");
  await click('[data-view="glazing"]');
  const windowDisclosure = await evaluate("[...document.querySelectorAll('main button[aria-label^=查看参数]')].find((item) => item.getAttribute('aria-label').includes('风挡')).getAttribute('aria-label')");
  await click('button[aria-label="' + windowDisclosure + '"]');
  await choose("[id^=glazing-optical]", "输入分层光学参数");
  assert.equal(await evaluate("document.querySelector('input[id$=-glazing-0-transmittance]') === null"), true);
  assert.equal(await evaluate("document.querySelector('[id$=-glazing-0-transmittance]') === null && [...document.querySelectorAll('fieldset legend')].some((node) => node.textContent.includes('各层光学参数'))"), true);
  await choose("[id^=glazing-optical]", "给定整体透射率");
  await fill("input[id$=-glazing-0-transmittance]", "0.62");
  await click('[data-view="project"]');
  await click('button[aria-label^="查看参数"][aria-label$="驾驶舱"]');
  await fill("[id^=zone-id-]", "pilots");
  await evaluate("[...document.querySelectorAll('main button')].find((item) => item.textContent === '应用').click()");
  await click('[data-view="floor"]');
  await evaluate("[...document.querySelectorAll('main button')].filter((item) => (item.getAttribute('aria-label') || '').startsWith('查看参数')).forEach((item) => item.click())");
  assert.equal(await evaluate("document.querySelector('[id^=partition-][id$=from_zone]') !== null"), true);
  await click("#validate-version");
  await eventually(() => evaluate("document.querySelector('#status').textContent.includes('参数校验通过')"), "renamed version stays valid");
  rmSync(resolve(downloadDir, "design-envelope-input.json"), {force: true});
  await click("#download-version");
  await eventually(() => existsSync(resolve(downloadDir, "design-envelope-input.json")), "renamed input JSON");
  const renamed = JSON.parse(readFileSync(resolve(downloadDir, "design-envelope-input.json"), "utf8"));
  const sides = (renamed.aircraft.partitions ?? []).map((item) => item.from_zone + ">" + item.to_zone);
  assert.ok(sides.includes("pilots>ambient"), "partition follows renamed zone: " + sides.join(", "));
  for (const width of [1096, 390]) {
    await page.request("Emulation.setDeviceMetricsOverride", {width, height: 860, deviceScaleFactor: 1, mobile: width < 600});
    await choose("#method-picker", "工况与蒙皮");
    assert.equal(await evaluate("document.documentElement.scrollWidth"), width, `zero overflow at width ${width}`);
    await eventually(() => evaluate("!document.querySelector('[data-slot=select-content]')"), "select closes");
    await capture("guided-workspace-" + width + ".png");
  }
  await page.request("Emulation.setDeviceMetricsOverride", {width: 1440, height: 940, deviceScaleFactor: 1, mobile: false});
  await page.request("Page.reload");
  await eventually(() => evaluate("document.querySelector('[data-testid=workflow-workbench][data-active=\"true\"]')?.dataset.runState === 'ok'"), "v2 reload");
  await openClassicV1();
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
  await click(".classic-workspace [role=tab][data-state=inactive]");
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
  await eventually(() => evaluate("[...document.querySelectorAll('.classic-workspace [role=tab]')].some((tab) => tab.textContent === '参数' && tab.getAttribute('aria-selected') === 'true')"), "mobile input tab");
  await click(".classic-workspace [role=tab][data-state=inactive]");
  await eventually(() => evaluate("document.querySelector('[data-testid=method-context]')?.textContent.includes('冷天巡航')"), "mobile results tab");
  await eventually(() => evaluate("!document.querySelector('[data-slot=select-content]')"), "mobile select closed");
  await capture("workbench-polished-mobile.png");
  assert.equal(await evaluate("document.documentElement.scrollWidth"), 390);
  assert.deepEqual(uncaught, []);
  console.log("Chrome verified zero uncaught exceptions and zero console errors.");
  console.log("Chrome passed: Bauhaus 4-zone flat vNext workbench, 3 themes, BlueprintViewport, inline vnext-1 design + shift-renumber + save v2 + Ctrl+Z, ScenarioWorkbench + 3D Envelope, AgentDock Tool Bus + BYOK, equipment_bay isolation, and v1 classic/mobile compatibility.");
} catch (error) {
  mainError = error;
  if (page) {
    if (process.env.WORKFLOW_SCREENSHOTS === "1") {
      const {data} = await page.request("Page.captureScreenshot", {format: "png"});
      writeFileSync(resolve(repository, "tmp", "workflow-failure.png"), Buffer.from(data, "base64"));
    }
    const state = await page.request("Runtime.evaluate", {
      expression: "({status:document.querySelector('#status')?.textContent, theme:document.documentElement.dataset.theme, layout:document.querySelector('[data-testid=workflow-workbench]')?.dataset.layout, designDirty:document.querySelector('[data-testid=workflow-workbench]')?.dataset.designDirty, calcStale:document.querySelector('[data-testid=workflow-workbench]')?.dataset.calcStale, dialog:document.querySelector('#dialog-error,.wf-error,.project-message.is-error')?.textContent, location:location.href})",
      returnByValue: true,
    });
    console.error(state.result.value);
  }
  console.error(serverError.slice(-3000));
  console.error(error);
  throw error;
} finally {
  let cleanupError;
  try {
    page?.close();
    if (processSession) {
      await Promise.race([processSession.request("Browser.close"), setTimeout(700)]);
      processSession.close();
    } else {
      await stopChild(browser, "Chrome");
    }
    if (!(await waitForExit(browser, 2200))) await stopChild(browser, "Chrome");
    await stopChild(server, "workbench server");
    if (process.platform === "win32") await setTimeout(300);
    removeScratchDirectory(scratch);
    if (process.env.KEEP_BROWSER_TMP !== "1") assert.equal(existsSync(scratch), false, "temporary profile removed");
  } catch (error) {
    cleanupError = error;
    console.error("Browser cleanup failed", error);
  }
  if (cleanupError && !mainError) throw cleanupError;
}
