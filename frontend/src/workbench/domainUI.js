/** Optional presentation extensions, scoped to a registry domain. */
const registry = new Map();
const empty = Object.freeze({});

/** Install a static plugin without modifying its caller's object. @param {string} domainId @param {object} plugin */
export function registerDomainUI(domainId, plugin) {
  if (!domainId || !plugin || typeof plugin !== "object") throw new TypeError("Invalid domain UI registration");
  registry.set(domainId, Object.freeze({...plugin}));
}

/** Unregistered domains use standard forms and result views. @param {string} domainId */
export function getDomainUI(domainId) {
  return registry.get(domainId) ?? empty;
}
