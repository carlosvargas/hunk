// STML diagrams: an agent names boxes and the arrows between them, and Hunk lays
// them out. Agents never place coordinates or send drawing commands, so a diagram
// is data — node ids, labels, edges — and every surface draws it its own way: the
// terminal as box art in cells, the browser as SVG built element by element.
//
// This module is the shared, renderer-free half: reading a <diagram> element into
// a spec, and a small layered ("Sugiyama-style") placement that works in any unit.
// Renderers measure their own node sizes, call `placeDiagram`, and route edges
// between the placed boxes.
//
//   <diagram>
//     <node id="page">Account page</node>
//     <node id="flag" tone="accent">Statsig<br/><dim>exposure</dim></node>
//     <edge from="page" to="flag" label="eligible"/>
//   </diagram>

import { stmlTagRole } from "../review/stml";
import type { StmlElement, StmlNode } from "./parse";

/** Most boxes one diagram may hold; beyond this a note is the wrong place. */
export const MAX_DIAGRAM_NODES = 40;
/** Most arrows one diagram may hold. */
export const MAX_DIAGRAM_EDGES = 80;

export interface DiagramNodeSpec {
  id: string;
  /** Color word for the box (`accent`, `success`, `warning`, `danger`, `muted`, …). */
  tone?: string;
  /** The box's label: inline STML (text, <b>, <dim>, <br/>, colors). */
  children: StmlNode[];
}

export interface DiagramEdgeSpec {
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  tone?: string;
}

export interface DiagramSpec {
  nodes: DiagramNodeSpec[];
  edges: DiagramEdgeSpec[];
  errors: string[];
}

const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

/** Read a <diagram> element's <node> and <edge> children into a spec, noting what was dropped. */
export function readDiagram(el: StmlElement): DiagramSpec {
  const errors: string[] = [];
  const nodes: DiagramNodeSpec[] = [];
  const edges: DiagramEdgeSpec[] = [];
  const ids = new Set<string>();

  for (const child of el.children) {
    if (child.type === "text") {
      if (child.value.trim() !== "") errors.push("<diagram> ignores bare text; put it in a <node>");
      continue;
    }
    const role = stmlTagRole(child.tag);
    if (role === "diagram-node") {
      if (nodes.length >= MAX_DIAGRAM_NODES) {
        errors.push(`<diagram> holds at most ${MAX_DIAGRAM_NODES} nodes; the rest are dropped`);
        continue;
      }
      const id = child.attrs.id?.trim() || `node-${nodes.length + 1}`;
      if (!ID_PATTERN.test(id)) {
        errors.push(
          `<node id="${id.slice(0, 20)}"> has an unusable id; use letters, digits, - _ . :`,
        );
        continue;
      }
      if (ids.has(id)) {
        errors.push(`<node id="${id}"> appears twice; the second is dropped`);
        continue;
      }
      ids.add(id);
      nodes.push({ id, tone: child.attrs.tone ?? child.attrs.color, children: child.children });
      continue;
    }
    if (role === "diagram-edge") {
      continue; // read after every node is known, so an edge may name a later node
    }
    errors.push(`<diagram> ignores <${child.tag}>; it holds <node> and <edge>`);
  }

  for (const child of el.children) {
    if (child.type !== "element" || stmlTagRole(child.tag) !== "diagram-edge") continue;
    const from = child.attrs.from?.trim() ?? "";
    const to = child.attrs.to?.trim() ?? "";
    if (!ids.has(from) || !ids.has(to)) {
      errors.push(`<edge from="${from}" to="${to}"> names a node that isn't in the diagram`);
      continue;
    }
    if (from === to) {
      errors.push(`<edge from="${from}" to="${to}"> loops to itself; dropped`);
      continue;
    }
    if (edges.length >= MAX_DIAGRAM_EDGES) {
      errors.push(`<diagram> holds at most ${MAX_DIAGRAM_EDGES} edges; the rest are dropped`);
      break;
    }
    const style = child.attrs.style ?? "";
    edges.push({
      from,
      to,
      label: child.attrs.label?.trim() || undefined,
      dashed: style === "dashed" || style === "dotted" || "dashed" in child.attrs,
      tone: child.attrs.tone ?? child.attrs.color,
    });
  }

  if (nodes.length === 0) {
    errors.push("<diagram> has no <node> children");
  }
  return { nodes, edges, errors };
}

// --- placement ---------------------------------------------------------------------------

export interface DiagramSize {
  width: number;
  height: number;
}

export interface PlacedDiagramNode {
  id: string;
  /** Left edge and top edge, in the renderer's units. */
  x: number;
  y: number;
  width: number;
  height: number;
  layer: number;
  /** A waypoint that carries a long edge through a layer it skips; not drawn as a box. */
  dummy: boolean;
}

export interface DiagramLayer {
  top: number;
  height: number;
}

export interface PlacedDiagram {
  nodes: Map<string, PlacedDiagramNode>;
  layers: DiagramLayer[];
  /**
   * One chain per input edge, in input order: node ids from the upper end to the lower end,
   * through any waypoints. `reversed` marks an edge that points up (it closed a cycle).
   */
  chains: { ids: string[]; reversed: boolean }[];
  width: number;
  height: number;
}

export interface DiagramPlacementOptions {
  /** Space between boxes in one layer. */
  nodeGap: number;
  /** Space between layers, where arrows run. */
  layerGap: number;
  /** Width a waypoint takes in its layer. */
  waypointWidth: number;
}

/**
 * Place boxes top to bottom in layers: cycles broken by reversing edges that point back,
 * each node one layer below its lowest parent, long edges carried by waypoints, order within
 * a layer settled by barycenter sweeps, and each box pulled toward the boxes it connects to.
 * Deterministic: the same input always lands the same way.
 */
export function placeDiagram(
  ids: readonly string[],
  edges: readonly { from: string; to: string }[],
  sizes: ReadonlyMap<string, DiagramSize>,
  options: DiagramPlacementOptions,
): PlacedDiagram {
  const order = new Map(ids.map((id, index) => [id, index]));

  // 1. Break cycles: an edge to a node still on the DFS stack points back up.
  const out = new Map<string, number[]>(ids.map((id) => [id, []]));
  edges.forEach((edge, index) => out.get(edge.from)!.push(index));
  const reversed = new Set<number>();
  const state = new Map<string, "open" | "done">();
  const visit = (id: string) => {
    state.set(id, "open");
    for (const index of out.get(id)!) {
      const next = edges[index]!.to;
      const seen = state.get(next);
      if (seen === "open") reversed.add(index);
      else if (seen === undefined) visit(next);
    }
    state.set(id, "done");
  };
  for (const id of ids) if (!state.has(id)) visit(id);
  const directed = edges.map((edge, index) =>
    reversed.has(index) ? { from: edge.to, to: edge.from } : { from: edge.from, to: edge.to },
  );

  // 2. Layers by longest path from the sources.
  const layerOf = new Map<string, number>(ids.map((id) => [id, 0]));
  const indegree = new Map<string, number>(ids.map((id) => [id, 0]));
  for (const edge of directed) indegree.set(edge.to, indegree.get(edge.to)! + 1);
  const queue = ids.filter((id) => indegree.get(id) === 0);
  while (queue.length > 0) {
    const id = queue.shift()!;
    for (const edge of directed) {
      if (edge.from !== id) continue;
      layerOf.set(edge.to, Math.max(layerOf.get(edge.to)!, layerOf.get(id)! + 1));
      indegree.set(edge.to, indegree.get(edge.to)! - 1);
      if (indegree.get(edge.to) === 0) queue.push(edge.to);
    }
  }

  // 3. Waypoints for edges that skip layers, so every hop joins adjacent layers.
  const layerCount = Math.max(0, ...layerOf.values()) + 1;
  const layers: string[][] = Array.from({ length: layerCount }, () => []);
  for (const id of ids) layers[layerOf.get(id)!]!.push(id);
  const waypoint = new Set<string>();
  const hops: { from: string; to: string }[] = [];
  const chains = directed.map((edge, index) => {
    const chain = [edge.from];
    for (let layer = layerOf.get(edge.from)! + 1; layer < layerOf.get(edge.to)!; layer++) {
      const id = `\u0000${index}:${layer}`;
      waypoint.add(id);
      layerOf.set(id, layer);
      layers[layer]!.push(id);
      chain.push(id);
    }
    chain.push(edge.to);
    for (let i = 1; i < chain.length; i++) hops.push({ from: chain[i - 1]!, to: chain[i]! });
    return { ids: chain, reversed: reversed.has(index) };
  });

  const ups = new Map<string, string[]>();
  const downs = new Map<string, string[]>();
  for (const hop of hops) {
    (downs.get(hop.from) ?? downs.set(hop.from, []).get(hop.from)!).push(hop.to);
    (ups.get(hop.to) ?? ups.set(hop.to, []).get(hop.to)!).push(hop.from);
  }

  // 4. Order within layers: barycenter sweeps down and up, declaration order breaking ties.
  const position = new Map<string, number>();
  const settle = (layer: string[]) => layer.forEach((id, index) => position.set(id, index));
  layers.forEach(settle);
  const sweep = (layer: string[], neighbours: Map<string, string[]>) => {
    const key = new Map(
      layer.map((id) => {
        const near = neighbours.get(id) ?? [];
        const center =
          near.length > 0
            ? near.reduce((total, other) => total + position.get(other)!, 0) / near.length
            : position.get(id)!;
        return [id, center];
      }),
    );
    layer.sort(
      (a, b) =>
        key.get(a)! - key.get(b)! || (order.get(a) ?? Infinity) - (order.get(b) ?? Infinity),
    );
    settle(layer);
  };
  for (let round = 0; round < 4; round++) {
    for (let i = 1; i < layers.length; i++) sweep(layers[i]!, ups);
    for (let i = layers.length - 2; i >= 0; i--) sweep(layers[i]!, downs);
  }

  // 5. Sizes, layer bands, and x: pack each layer left to right, pulling every box toward
  //    the centers of the boxes it connects to, alternating down and up passes.
  const size = (id: string): DiagramSize =>
    waypoint.has(id) ? { width: options.waypointWidth, height: 0 } : sizes.get(id)!;
  const bands: DiagramLayer[] = [];
  let top = 0;
  for (const layer of layers) {
    const height = Math.max(0, ...layer.map((id) => size(id).height));
    bands.push({ top, height });
    top += height + options.layerGap;
  }
  const x = new Map<string, number>();
  const center = (id: string) => x.get(id)! + size(id).width / 2;
  const pack = (layer: string[], neighbours: Map<string, string[]> | null) => {
    let right: number | undefined;
    for (const id of layer) {
      const width = size(id).width;
      const near = (neighbours?.get(id) ?? []).filter((other) => x.has(other));
      let desired: number;
      if (near.length > 0) {
        desired = near.reduce((total, other) => total + center(other), 0) / near.length - width / 2;
      } else if (x.has(id)) {
        desired = x.get(id)!;
      } else {
        desired = right === undefined ? 0 : right + options.nodeGap;
      }
      const left = right === undefined ? desired : Math.max(desired, right + options.nodeGap);
      x.set(id, left);
      right = left + width;
    }
  };
  for (const layer of layers) pack(layer, null);
  for (let round = 0; round < 3; round++) {
    for (let i = 1; i < layers.length; i++) pack(layers[i]!, ups);
    for (let i = layers.length - 2; i >= 0; i--) pack(layers[i]!, downs);
  }
  for (let i = 1; i < layers.length; i++) pack(layers[i]!, ups);

  const minX = Math.min(...x.values());
  const nodes = new Map<string, PlacedDiagramNode>();
  let width = 0;
  for (const [id, left] of x) {
    const layer = layerOf.get(id)!;
    const box = size(id);
    const placed: PlacedDiagramNode = {
      id,
      x: Math.round(left - minX),
      y: bands[layer]!.top,
      width: box.width,
      height: waypoint.has(id) ? bands[layer]!.height : box.height,
      layer,
      dummy: waypoint.has(id),
    };
    nodes.set(id, placed);
    width = Math.max(width, placed.x + placed.width);
  }
  const last = bands[bands.length - 1];
  return { nodes, layers: bands, chains, width, height: last ? last.top + last.height : 0 };
}

/**
 * Where each hop leaves its upper box and enters its lower one: a box with several arrows
 * spreads them along its edge, ordered by where the other end sits, so they don't overlap.
 */
export function diagramPorts(
  placed: PlacedDiagram,
  inset: number,
): Map<string, { exit: number; entry: number }> {
  const exits = new Map<string, { key: string; toward: number }[]>();
  const entries = new Map<string, { key: string; toward: number }[]>();
  placed.chains.forEach((chain, index) => {
    for (let i = 1; i < chain.ids.length; i++) {
      const upper = placed.nodes.get(chain.ids[i - 1]!)!;
      const lower = placed.nodes.get(chain.ids[i]!)!;
      const key = `${index}:${i}`;
      (exits.get(upper.id) ?? exits.set(upper.id, []).get(upper.id)!).push({
        key,
        toward: lower.x + lower.width / 2,
      });
      (entries.get(lower.id) ?? entries.set(lower.id, []).get(lower.id)!).push({
        key,
        toward: upper.x + upper.width / 2,
      });
    }
  });
  const ports = new Map<string, { exit: number; entry: number }>();
  const spread = (
    groups: Map<string, { key: string; toward: number }[]>,
    side: "exit" | "entry",
  ) => {
    for (const [id, list] of groups) {
      const box = placed.nodes.get(id)!;
      list.sort((a, b) => a.toward - b.toward);
      list.forEach((item, rank) => {
        const at = box.dummy
          ? box.x + box.width / 2
          : Math.min(
              box.x + box.width - inset,
              Math.max(box.x + inset, box.x + ((rank + 1) * box.width) / (list.length + 1)),
            );
        const port = ports.get(item.key) ?? { exit: 0, entry: 0 };
        port[side] = at;
        ports.set(item.key, port);
      });
    }
  };
  spread(exits, "exit");
  spread(entries, "entry");
  return ports;
}
