/** Optional presentation extensions, scoped to a registry domain. */
const registry = new Map();
const empty = Object.freeze({});

/** Install a static plugin without modifying its caller's object.
 * @param {string} domainId
 * @param {object} plugin
 * @param {(props: object) => import("react").ReactNode} [plugin.physicsOptions] Optional top-bar physics trigger callback.
 * @param {import("react").ComponentType} [plugin.transientView] Optional transient curve view for the active case.
 * @param {import("react").ComponentType} [plugin.blueprintViewport] Optional interactive center-top blueprint viewport.
 * @param {import("react").ComponentType} [plugin.designWorkspace] Optional right-pane inline structural design workspace.
 * @param {import("react").ComponentType} [plugin.scenarioWorkspace] Optional right-pane inline scenario input workspace.
 * @param {import("react").ComponentType} [plugin.agentDock] Optional left-pane Agent sidebar dock.
 * @param {boolean} [plugin.supportsBlueprint] Optional explicit indicator for center-top blueprint visibility.
 * @param {string} [plugin.designTabLabel] Optional domain-specific label for the right-pane design tab.
 * @param {(id: string, workflow: object) => boolean} [plugin.isBranchOff] Domain-specific branch state.
 * @returns {void} */
export function registerDomainUI(domainId, plugin) {
  if (!domainId || !plugin || typeof plugin !== "object") throw new TypeError("Invalid domain UI registration");
  registry.set(domainId, Object.freeze({...plugin}));
}

/** Unregistered domains use standard forms and result views. @param {string} domainId */
export function getDomainUI(domainId) {
  return registry.get(domainId) ?? empty;
}
