/** Optional presentation extensions, scoped to a registry domain. */
const registry = new Map();
const empty = Object.freeze({});

/** Install a static plugin without modifying its caller's object.
 * @param {string} domainId
 * @param {object} plugin
 * @param {(props: object) => import("react").ReactNode} [plugin.physicsOptions] Optional HUD render callback.
 * @param {import("react").ComponentType} [plugin.transientView] Optional result panel for the active case.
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
