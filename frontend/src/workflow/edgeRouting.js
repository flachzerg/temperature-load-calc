import {getBezierPath, Position} from "@xyflow/react";

/** Preserve the original edge objects for callers of the former router.
 * @param {object[]} _nodes @param {object[]} edges @returns {object[]} */
export function routeEdges(_nodes, edges) {
  return edges;
}

/** Return the endpoints for consumers of the legacy waypoint API.
 * @param {object} props @returns {number[][]} */
export function orthogonalPoints({sourceX, sourceY, targetX, targetY}) {
  return [[sourceX, sourceY], [targetX, targetY]];
}

/** Keep the legacy path tuple while delegating curve geometry to React Flow.
 * @param {object} props @returns {[string, number, number]} */
export function roundedOrthoPath({sourceX, sourceY, targetX, targetY}) {
  const [path, x, y] = getBezierPath({sourceX, sourceY, sourcePosition: Position.Right,
    targetX, targetY, targetPosition: Position.Left, curvature: 0.25});
  return [path, x, y];
}
