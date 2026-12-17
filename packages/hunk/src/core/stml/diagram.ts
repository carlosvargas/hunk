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
//     <group label="Web">
//       <node id="page">Account page</node>
//     </group>
//     <node id="flag" tone="accent">Statsig<br/><dim>exposure</dim></node>
//     <entity id="users"><field key="pk">id</field><field>email</field></entity>
//     <edge from="page" to="flag" label="eligible"/>
//     <edge from="flag" to="users.id"/>
//   </diagram>
//
// Groups frame the nodes inside them and may nest (a software map: system, container,
// component); lanes are full-height columns (swimlanes). Entities are table boxes whose
// fields an edge may name as `entity.field`.

import { stmlTagRole } from "../review/stml";
import type { StmlElement, StmlNode } from "./parse";

/** Most boxes one diagram may hold; beyond this a note is the wrong place. */
export const MAX_DIAGRAM_NODES = 40;
/** Most arrows one diagram may hold. */
export const MAX_DIAGRAM_EDGES = 80;
/** Most groups and lanes one diagram may hold. */
export const MAX_DIAGRAM_CLUSTERS = 16;
/** How deep groups may nest. */
export const MAX_DIAGRAM_NESTING = 3;
/** Most fields one entity may list. */
export const MAX_ENTITY_FIELDS = 16;

export interface DiagramFieldSpec {
  id: string;
  /** `pk` for a primary key, `fk` for a foreign key. */
  key?: "pk" | "fk";
  /** The row's text: inline STML, usually `name <dim>type</dim>`. */
  children: StmlNode[];
}

export interface DiagramNodeSpec {
  id: string;
  /** Color word for the box (`accent`, `success`, `warning`, `danger`, `muted`, …). */
  tone?: string;
  /** The box's label (an entity's title): inline STML (text, <b>, <dim>, <br/>, colors). */
  children: StmlNode[];
  /** Set for an <entity>: the table rows drawn under its title. */
  fields?: DiagramFieldSpec[];
  /** The innermost group or lane holding this node. */
  cluster?: number;
}

export interface DiagramClusterSpec {
  label: string;
  tone?: string;
  /** A lane spans the diagram's full height and never shares a column. */
  lane: boolean;
  parent?: number;
}

export interface DiagramEdgeSpec {
  from: string;
  to: string;
  label?: string;
  dashed: boolean;
  tone?: string;
  /** The entity field each end names, when the edge was written `entity.field`. */
  fromField?: string;
  toField?: string;
}

export interface DiagramSpec {
  nodes: DiagramNodeSpec[];
  edges: DiagramEdgeSpec[];
  clusters: DiagramClusterSpec[];
  errors: string[];
}

const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;
const FIELD_ID_PATTERN = /^[A-Za-z0-9_:-]{1,64}$/;

/** Plain text of an inline subtree, for deriving ids and labels. */
function plainText(nodes: StmlNode[]): string {
  return nodes
    .map((node) => (node.type === "text" ? node.value : plainText(node.children)))
    .join("");
}

/** Read a <diagram> element into a spec, noting what was dropped and why. */
export function readDiagram(el: StmlElement): DiagramSpec {
  const errors: string[] = [];
  const nodes: DiagramNodeSpec[] = [];
  const clusters: DiagramClusterSpec[] = [];
  const edgeElements: StmlElement[] = [];
  const ids = new Set<string>();

  const readFields = (entity: StmlElement, id: string) => {
    const fields: DiagramFieldSpec[] = [];
    const title: StmlNode[] = [];
    for (const child of entity.children) {
      if (child.type === "element" && stmlTagRole(child.tag) === "diagram-field") {
        if (fields.length >= MAX_ENTITY_FIELDS) {
          errors.push(`<entity id="${id}"> lists at most ${MAX_ENTITY_FIELDS} fields`);
          break;
        }
        const named = child.attrs.id ?? child.attrs.name ?? plainText(child.children).trim();
        const fieldId = named.split(/\s+/)[0] ?? "";
        if (!FIELD_ID_PATTERN.test(fieldId)) {
          errors.push(`a field of <entity id="${id}"> has no usable name; dropped`);
          continue;
        }
        const key = child.attrs.key?.trim().toLowerCase();
        fields.push({
          id: fieldId,
          key: key === "pk" || key === "fk" ? key : undefined,
          children: child.children,
        });
      } else {
        title.push(child);
      }
    }
    return { fields, title };
  };

  const walk = (children: StmlNode[], cluster: number | undefined, depth: number) => {
    for (const child of children) {
      if (child.type === "text") {
        if (child.value.trim() !== "")
          errors.push("<diagram> ignores bare text; put it in a <node>");
        continue;
      }
      const role = stmlTagRole(child.tag);
      if (role === "diagram-node" || role === "diagram-entity") {
        if (nodes.length >= MAX_DIAGRAM_NODES) {
          errors.push(`<diagram> holds at most ${MAX_DIAGRAM_NODES} nodes; the rest are dropped`);
          continue;
        }
        const id = child.attrs.id?.trim() || `node-${nodes.length + 1}`;
        if (!ID_PATTERN.test(id)) {
          errors.push(
            `<${child.tag} id="${id.slice(0, 20)}"> has an unusable id; use letters, digits, - _ . :`,
          );
          continue;
        }
        if (ids.has(id)) {
          errors.push(`<${child.tag} id="${id}"> appears twice; the second is dropped`);
          continue;
        }
        ids.add(id);
        const tone = child.attrs.tone ?? child.attrs.color;
        if (role === "diagram-entity") {
          const { fields, title } = readFields(child, id);
          const label = child.attrs.label ?? child.attrs.name;
          const titleNodes: StmlNode[] = label
            ? [{ type: "text", value: label }]
            : plainText(title).trim() !== ""
              ? title
              : [{ type: "text", value: id }];
          nodes.push({ id, tone, children: titleNodes, fields, cluster });
        } else {
          nodes.push({ id, tone, children: child.children, cluster });
        }
        continue;
      }
      if (role === "diagram-group" || role === "diagram-lane") {
        if (clusters.length >= MAX_DIAGRAM_CLUSTERS) {
          errors.push(
            `<diagram> holds at most ${MAX_DIAGRAM_CLUSTERS} groups; the rest are flattened`,
          );
          walk(child.children, cluster, depth);
          continue;
        }
        if (depth >= MAX_DIAGRAM_NESTING) {
          errors.push(`groups nest at most ${MAX_DIAGRAM_NESTING} deep; deeper ones are flattened`);
          walk(child.children, cluster, depth);
          continue;
        }
        let lane = role === "diagram-lane";
        if (lane && cluster !== undefined) {
          errors.push("<lane> belongs directly in <diagram>; drawn as a <group>");
          lane = false;
        }
        const index = clusters.length;
        clusters.push({
          label: (child.attrs.label ?? child.attrs.title ?? child.attrs.name ?? "").trim(),
          tone: child.attrs.tone ?? child.attrs.color,
          lane,
          parent: cluster,
        });
        walk(child.children, index, depth + 1);
        continue;
      }
      if (role === "diagram-edge") {
        edgeElements.push(child); // read after every node is known, so an edge may name a later node
        continue;
      }
      errors.push(
        `<diagram> ignores <${child.tag}>; it holds <node>, <entity>, <edge>, <group>, <lane>`,
      );
    }
  };
  walk(el.children, undefined, 0);

  const byId = new Map(nodes.map((node) => [node.id, node]));
  const resolve = (ref: string): { node: string; field?: string } | undefined => {
    if (byId.has(ref)) return { node: ref };
    const dot = ref.lastIndexOf(".");
    if (dot <= 0) return undefined;
    const node = byId.get(ref.slice(0, dot));
    const field = ref.slice(dot + 1);
    return node?.fields?.some((candidate) => candidate.id === field)
      ? { node: node.id, field }
      : undefined;
  };

  const edges: DiagramEdgeSpec[] = [];
  for (const child of edgeElements) {
    const fromRef = child.attrs.from?.trim() ?? "";
    const toRef = child.attrs.to?.trim() ?? "";
    const from = resolve(fromRef);
    const to = resolve(toRef);
    if (!from || !to) {
      errors.push(`<edge from="${fromRef}" to="${toRef}"> names a node that isn't in the diagram`);
      continue;
    }
    if (from.node === to.node) {
      errors.push(`<edge from="${fromRef}" to="${toRef}"> loops to itself; dropped`);
      continue;
    }
    if (edges.length >= MAX_DIAGRAM_EDGES) {
      errors.push(`<diagram> holds at most ${MAX_DIAGRAM_EDGES} edges; the rest are dropped`);
      break;
    }
    const style = child.attrs.style ?? "";
    const fieldLabel =
      from.field || to.field ? [from.field, to.field].filter(Boolean).join(" → ") : undefined;
    edges.push({
      from: from.node,
      to: to.node,
      label: child.attrs.label?.trim() || fieldLabel,
      dashed: style === "dashed" || style === "dotted" || "dashed" in child.attrs,
      tone: child.attrs.tone ?? child.attrs.color,
      ...(from.field ? { fromField: from.field } : {}),
      ...(to.field ? { toField: to.field } : {}),
    });
  }

  // A group with no nodes anywhere inside it has nothing to frame.
  const occupied = new Set<number>();
  for (const node of nodes) {
    for (let at = node.cluster; at !== undefined; at = clusters[at]!.parent) occupied.add(at);
  }
  clusters.forEach((cluster, index) => {
    if (!occupied.has(index)) {
      errors.push(`<${cluster.lane ? "lane" : "group"} label="${cluster.label}"> holds no nodes`);
    }
  });

  if (nodes.length === 0) {
    errors.push("<diagram> has no <node> children");
  }
  return { nodes, edges, clusters, errors };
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
  /** Where the free space for arrows below this layer begins (past any group borders). */
  bus: number;
}

export interface PlacedDiagramCluster {
  index: number;
  x: number;
  y: number;
  width: number;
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
  /** One frame per group or lane that holds nodes, outermost first. */
  clusters: PlacedDiagramCluster[];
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
  /** Space between a group's frame and what it holds, per side. */
  clusterPadX?: number;
  clusterPadTop?: number;
  clusterPadBottom?: number;
  /** Space between groups side by side. */
  clusterGap?: number;
}

export interface DiagramClusterInput {
  /** The innermost group of each node that has one. */
  clusterOf: ReadonlyMap<string, number>;
  /** Groups by index: their parent, whether each is a lane, and the width its label needs. */
  clusters: readonly { parent?: number; lane: boolean; minWidth: number }[];
}

const ROOT = -1;

/**
 * Place boxes top to bottom in layers: cycles broken by reversing edges that point back,
 * each node one layer below its lowest parent, long edges carried by waypoints, order within
 * a layer settled by barycenter sweeps, and each box pulled toward the boxes it connects to.
 *
 * Groups become columns: each group's nodes are packed together, groups that share no layer
 * stack in one column, and the rest sit side by side, recursively for nested groups. Lanes
 * always get a column of their own and span every layer. Deterministic: the same input always
 * lands the same way.
 */
export function placeDiagram(
  ids: readonly string[],
  edges: readonly { from: string; to: string }[],
  sizes: ReadonlyMap<string, DiagramSize>,
  options: DiagramPlacementOptions,
  grouping?: DiagramClusterInput,
): PlacedDiagram {
  const order = new Map(ids.map((id, index) => [id, index]));
  const padX = options.clusterPadX ?? options.nodeGap;
  const padTop = options.clusterPadTop ?? options.nodeGap;
  const padBottom = options.clusterPadBottom ?? options.nodeGap;
  const clusterGap = options.clusterGap ?? options.nodeGap;
  const clusterSpecs = grouping?.clusters ?? [];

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

  // 3. Waypoints for edges that skip layers, so every hop joins adjacent layers. A waypoint
  //    belongs to the group of the edge's upper end, so a long edge runs down inside it.
  const leafOf = new Map<string, number>(
    ids.map((id) => [id, grouping?.clusterOf.get(id) ?? ROOT]),
  );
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
      leafOf.set(id, leafOf.get(edge.from)!);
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

  // 5. x within each group's own nodes ("leaf"): pack each layer left to right, pulling every
  //    box toward the centers of the boxes it connects to, alternating down and up passes.
  const size = (id: string): DiagramSize =>
    waypoint.has(id) ? { width: options.waypointWidth, height: 0 } : sizes.get(id)!;
  const localX = new Map<string, number>();
  const center = (id: string) => localX.get(id)! + size(id).width / 2;
  const leaves = new Map<number, { min: number; max: number; width: number; order: number }>();
  for (const leaf of new Set(leafOf.values())) {
    const rows = layers.map((layer) => layer.filter((id) => leafOf.get(id) === leaf));
    const pack = (row: string[], neighbours: Map<string, string[]> | null) => {
      let right: number | undefined;
      for (const id of row) {
        const width = size(id).width;
        const near = (neighbours?.get(id) ?? []).filter(
          (other) => leafOf.get(other) === leaf && localX.has(other),
        );
        let desired: number;
        if (near.length > 0) {
          desired =
            near.reduce((total, other) => total + center(other), 0) / near.length - width / 2;
        } else if (localX.has(id)) {
          desired = localX.get(id)!;
        } else {
          desired = right === undefined ? 0 : right + options.nodeGap;
        }
        const left = right === undefined ? desired : Math.max(desired, right + options.nodeGap);
        localX.set(id, left);
        right = left + width;
      }
    };
    for (const row of rows) pack(row, null);
    for (let round = 0; round < 3; round++) {
      for (let i = 1; i < rows.length; i++) pack(rows[i]!, ups);
      for (let i = rows.length - 2; i >= 0; i--) pack(rows[i]!, downs);
    }
    for (let i = 1; i < rows.length; i++) pack(rows[i]!, ups);

    const members = rows.flat();
    const minX = Math.min(...members.map((id) => localX.get(id)!));
    let width = 0;
    for (const id of members) {
      localX.set(id, Math.round(localX.get(id)! - minX));
      width = Math.max(width, localX.get(id)! + size(id).width);
    }
    const used = rows.flatMap((row, layer) => (row.length > 0 ? [layer] : []));
    leaves.set(leaf, {
      min: Math.min(...used),
      max: Math.max(...used),
      width,
      order: Math.min(...members.map((id) => order.get(id) ?? Infinity)),
    });
  }

  // 6. Groups as columns, innermost first: a group's items (its child groups, and its own
  //    nodes as one block) share a column when their layers don't overlap.
  interface Item {
    kind: "leaf" | "cluster";
    index: number;
    min: number;
    max: number;
    width: number;
    order: number;
  }
  interface Measured {
    min: number;
    max: number;
    width: number;
    contentWidth: number;
    order: number;
    tracks: { width: number; items: Item[] }[];
  }
  const measured = new Map<number, Measured>();
  const childClusters = (parent: number) =>
    clusterSpecs.flatMap((spec, index) => ((spec.parent ?? ROOT) === parent ? [index] : []));
  const measure = (cluster: number): Measured | undefined => {
    const items: Item[] = [];
    for (const child of childClusters(cluster)) {
      const inner = measure(child);
      if (inner) items.push({ kind: "cluster", index: child, ...inner });
    }
    const leaf = leaves.get(cluster);
    if (leaf) items.push({ kind: "leaf", index: cluster, ...leaf });
    if (items.length === 0) return undefined;
    items.sort((a, b) => a.order - b.order);
    const tracks: { width: number; items: Item[] }[] = [];
    for (const item of items) {
      const lane = item.kind === "cluster" && clusterSpecs[item.index]!.lane;
      const track = lane
        ? undefined
        : tracks.find((candidate) =>
            candidate.items.every(
              (other) =>
                !(other.kind === "cluster" && clusterSpecs[other.index]!.lane) &&
                (other.max < item.min || other.min > item.max),
            ),
          );
      if (track) {
        track.items.push(item);
        track.width = Math.max(track.width, item.width);
      } else {
        tracks.push({ width: item.width, items: [item] });
      }
    }
    const contentWidth =
      tracks.reduce((total, track) => total + track.width, 0) + clusterGap * (tracks.length - 1);
    const framed = cluster !== ROOT;
    const spec = framed ? clusterSpecs[cluster]! : undefined;
    const result: Measured = {
      min: Math.min(...items.map((item) => item.min)),
      max: Math.max(...items.map((item) => item.max)),
      width: framed ? Math.max(contentWidth + padX * 2, spec!.minWidth) : contentWidth,
      contentWidth,
      order: items[0]!.order,
      tracks,
    };
    if (spec?.lane) {
      result.min = 0;
      result.max = layerCount - 1;
    }
    measured.set(cluster, result);
    return result;
  };
  const root = measure(ROOT)!;

  // 7. Layer bands, leaving room above and below each layer for the frames that open and
  //    close there (nested frames that share a layer stack outward).
  const stackDepth = (cluster: number, side: "min" | "max"): number => {
    const own = measured.get(cluster)!;
    let deepest = 0;
    for (const child of childClusters(cluster)) {
      const inner = measured.get(child);
      if (inner && inner[side] === own[side]) deepest = Math.max(deepest, stackDepth(child, side));
    }
    return deepest + 1;
  };
  const above = Array.from({ length: layerCount }, () => 0);
  const below = Array.from({ length: layerCount }, () => 0);
  const stacks = new Map<number, { top: number; bottom: number }>();
  for (const cluster of measured.keys()) {
    if (cluster === ROOT) continue;
    const box = measured.get(cluster)!;
    const stack = { top: stackDepth(cluster, "min"), bottom: stackDepth(cluster, "max") };
    stacks.set(cluster, stack);
    above[box.min] = Math.max(above[box.min]!, stack.top);
    below[box.max] = Math.max(below[box.max]!, stack.bottom);
  }
  const bands: DiagramLayer[] = [];
  let top = 0;
  layers.forEach((layer, index) => {
    top += above[index]! * padTop;
    const height = Math.max(0, ...layer.map((id) => size(id).height));
    const bus = top + height + below[index]! * padBottom;
    bands.push({ top, height, bus });
    top = bus + options.layerGap;
  });

  // 8. x for every column, item, and node, from the outside in.
  const x = new Map<string, number>();
  const frames = new Map<number, { x: number; width: number }>();
  const place = (cluster: number, left: number) => {
    const box = measured.get(cluster)!;
    const framed = cluster !== ROOT;
    frames.set(cluster, { x: left, width: box.width });
    let trackLeft =
      left +
      (framed ? padX : 0) +
      Math.floor((box.width - (framed ? padX * 2 : 0) - box.contentWidth) / 2);
    for (const track of box.tracks) {
      for (const item of track.items) {
        const itemLeft = trackLeft + Math.floor((track.width - item.width) / 2);
        if (item.kind === "cluster") {
          place(item.index, itemLeft);
        } else {
          for (const [id, leaf] of leafOf) {
            if (leaf === item.index) x.set(id, itemLeft + localX.get(id)!);
          }
        }
      }
      trackLeft += track.width + clusterGap;
    }
  };
  place(ROOT, 0);

  const nodes = new Map<string, PlacedDiagramNode>();
  for (const [id, left] of x) {
    const layer = layerOf.get(id)!;
    const box = size(id);
    nodes.set(id, {
      id,
      x: left,
      y: bands[layer]!.top,
      width: box.width,
      height: waypoint.has(id) ? bands[layer]!.height : box.height,
      layer,
      dummy: waypoint.has(id),
    });
  }
  const clusters: PlacedDiagramCluster[] = [];
  for (const [cluster, frame] of frames) {
    if (cluster === ROOT) continue;
    const box = measured.get(cluster)!;
    const stack = stacks.get(cluster)!;
    const first = bands[box.min]!;
    const last = bands[box.max]!;
    const y = first.top - stack.top * padTop;
    clusters.push({
      index: cluster,
      x: frame.x,
      y,
      width: frame.width,
      height: last.top + last.height + stack.bottom * padBottom - y,
    });
  }
  const lastBand = bands[bands.length - 1];
  return {
    nodes,
    layers: bands,
    chains,
    clusters,
    width: root.width,
    height: lastBand ? lastBand.bus : 0,
  };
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

/** The cluster input `placeDiagram` takes, from a spec and each group's label width. */
export function diagramGrouping(
  spec: DiagramSpec,
  labelWidth: (cluster: DiagramClusterSpec) => number,
): DiagramClusterInput | undefined {
  if (spec.clusters.length === 0) return undefined;
  const clusterOf = new Map<string, number>();
  for (const node of spec.nodes)
    if (node.cluster !== undefined) clusterOf.set(node.id, node.cluster);
  return {
    clusterOf,
    clusters: spec.clusters.map((cluster) => ({
      parent: cluster.parent,
      lane: cluster.lane,
      minWidth: labelWidth(cluster),
    })),
  };
}
