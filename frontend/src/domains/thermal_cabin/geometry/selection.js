import {useSyncExternalStore} from "react";

// Overview and dock are sibling slots. Scope picks to their shared immutable model.
const picks = new WeakMap();

/** Create a channel only for this model, including picks made before the dock mounts. @param {object} model */
function channel(model) {
  if (!picks.has(model)) {
    const listeners = new Set();
    const state = {
      pick:null,
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      read:() => state.pick,
      publish(pick) {
        state.pick = pick;
        for (const listener of listeners) listener();
      },
    };
    picks.set(model,state);
  }
  return picks.get(model);
}

/** Pass stable IDs across the two plugin slots, never through serialized project metadata. @param {object} model @param {string} group @param {string} id */
export function pickEntity(model,group,id) {
  channel(model).publish({group,id});
}

/** Subscribe the geometry dock to picks without coupling its parent to entity types. @param {object} model */
export function useEntityPick(model) {
  const source = channel(model);
  return useSyncExternalStore(source.subscribe,source.read,() => null);
}
