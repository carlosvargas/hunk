/**
 * Renders an STML note body to DOM for the browser page.
 *
 * Markup is parsed by the shared parser (`core/stml/parse.ts`) and every tag is interpreted by
 * its shared role (`core/review/stml.ts`, audit A9), so a tag means the same thing here as in
 * the terminal and an unknown tag is unknown in both. Colors resolve through the shared
 * vocabulary (`stmlColorTarget`): a theme word becomes the page's matching `--hunk-*` custom
 * property, so a note follows the active theme like the terminal's does.
 *
 * Layout is the browser's own. The terminal lays STML out deterministically in cells because
 * its windowed stream must know a note's height before mounting it; the page lets CSS lay
 * boxes, rows, and lists out and measures the result. Everything is built with
 * `textContent` and element constructors — never HTML strings — and links render as text with
 * their target in a tooltip, so a note can neither run script nor navigate the page.
 */
import {
  decodeStmlEntities,
  parseStml,
  type StmlElement,
  type StmlNode,
} from "../../core/stml/parse";
import { diagramPorts, placeDiagram, readDiagram, type DiagramSize } from "../../core/stml/diagram";
import { stmlColorTarget, stmlTagRole, type StmlTagRole } from "../../core/review/stml";
import { revealReviewHiddenText } from "../../core/review/hiddenText";

/** The CSS color one STML color value names on this page, or nothing for an unknown value. */
export function stmlCssColor(token: string | undefined) {
  const target = stmlColorTarget(token);
  if (!target) return undefined;
  if (target.kind === "literal") return target.color;
  return `var(--hunk-${target.key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)})`;
}

/** Elements each role renders as. */
const ROLE_ELEMENTS: Record<StmlTagRole, string> = {
  strong: "strong",
  emphasis: "em",
  underline: "u",
  strike: "s",
  muted: "span",
  key: "kbd",
  badge: "span",
  link: "span",
  styled: "span",
  "line-break": "br",
  container: "div",
  card: "div",
  row: "div",
  paragraph: "p",
  heading: "h4",
  title: "h3",
  divider: "hr",
  spacer: "div",
  list: "ul",
  "ordered-list": "ol",
  "list-item": "li",
  code: "pre",
  diagram: "figure",
  "diagram-node": "div",
  "diagram-edge": "span",
};

/** A positive cell count from an attribute, clamped to something a note can afford. */
function cells(value: string | undefined, max = 8) {
  const parsed = Number.parseInt(value ?? "", 10);
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, 0), max) : undefined;
}

/** Apply the attributes a box-like role takes: border, colors, title, padding, width. */
function applyBoxAttributes(element: HTMLElement, attrs: Record<string, string>, card: boolean) {
  const borderColor = stmlCssColor(attrs["border-color"]);
  if (card || "border" in attrs || attrs["border-style"] || borderColor) {
    element.dataset.border = attrs["border-style"] ?? "single";
    if (borderColor) element.style.borderColor = borderColor;
  }
  const background = stmlCssColor(attrs.bg);
  if (background) element.style.background = background;
  const padding = cells(attrs.padding);
  const paddingX = cells(attrs["padding-x"]) ?? padding;
  const paddingY = cells(attrs["padding-y"]) ?? padding;
  if (paddingX !== undefined) element.style.paddingInline = `${paddingX}ch`;
  if (paddingY !== undefined) element.style.paddingBlock = `${paddingY * 1.4}em`;
  const width = attrs.width?.trim();
  if (width && /^\d{1,3}%$/.test(width)) element.style.width = width;
  else if (width && /^\d{1,3}$/.test(width)) element.style.width = `${width}ch`;
  if (attrs.title) {
    const title = document.createElement("div");
    title.className = "stml-box-title";
    title.textContent = attrs.title;
    const titleColor = stmlCssColor(attrs["title-color"]);
    if (titleColor) title.style.color = titleColor;
    element.append(title);
  }
}

/** Apply the inline style attributes any styled run may carry. */
function applyInlineAttributes(element: HTMLElement, attrs: Record<string, string>) {
  const color = stmlCssColor(attrs.fg ?? attrs.color);
  if (color) element.style.color = color;
  const background = stmlCssColor(attrs.bg);
  if (background) element.style.background = background;
  if ("bold" in attrs) element.style.fontWeight = "600";
  if ("italic" in attrs) element.style.fontStyle = "italic";
  if ("underline" in attrs) element.style.textDecoration = "underline";
  if ("strike" in attrs) element.style.textDecoration = "line-through";
  if ("dim" in attrs) element.style.opacity = "0.7";
}

// --- diagrams ----------------------------------------------------------------------------
//
// A <diagram> is placed by the same layered layout the terminal uses (core/stml/diagram.ts),
// in pixels, and drawn as SVG built with createElementNS and textContent: the agent supplies
// ids, labels, and edges, never geometry or markup, so a diagram can't carry script, links,
// or outside resources.

const SVG_NS = "http://www.w3.org/2000/svg";
const NODE_PAD_X = 12;
const NODE_PAD_Y = 8;
const LINE_HEIGHT = 18;
const FONT_SIZE = 13;
const MAX_LABEL_WIDTH = 260;
let diagramSerial = 0;

interface LabelRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  dim?: boolean;
  color?: string;
}

function svgElement<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  return element;
}

/** Flatten a node's inline markup into styled runs; "\n" runs are line breaks. */
function labelRuns(children: StmlNode[], inherited: Omit<LabelRun, "text"> = {}): LabelRun[] {
  const runs: LabelRun[] = [];
  for (const child of children) {
    if (child.type === "text") {
      const text = revealReviewHiddenText(decodeStmlEntities(child.value)).replace(/\s+/g, " ");
      if (text) runs.push({ ...inherited, text });
      continue;
    }
    const role = stmlTagRole(child.tag);
    if (role === "line-break") {
      runs.push({ text: "\n" });
      continue;
    }
    const next = { ...inherited };
    if (role === "strong") next.bold = true;
    if (role === "emphasis") next.italic = true;
    if (role === "muted") next.dim = true;
    const color = stmlCssColor(child.attrs.fg ?? child.attrs.color);
    if (color && role !== "badge") next.color = color;
    if ("bold" in child.attrs) next.bold = true;
    if ("dim" in child.attrs) next.dim = true;
    runs.push(...labelRuns(child.children, next));
  }
  return runs;
}

let measureContext: CanvasRenderingContext2D | null | undefined;

function measureRun(run: LabelRun, family: string) {
  if (measureContext === undefined) {
    measureContext = document.createElement("canvas").getContext("2d");
  }
  if (!measureContext) return run.text.length * FONT_SIZE * 0.6;
  measureContext.font = `${run.italic ? "italic " : ""}${run.bold ? 600 : 400} ${FONT_SIZE}px ${family}`;
  return measureContext.measureText(run.text).width;
}

/** Break runs into lines at "\n", then word-wrap each line to the label width. */
function labelLines(runs: LabelRun[], family: string): LabelRun[][] {
  const hard: LabelRun[][] = [[]];
  for (const run of runs) {
    if (run.text === "\n") hard.push([]);
    else hard[hard.length - 1]!.push(run);
  }
  const lines: LabelRun[][] = [];
  for (const line of hard) {
    const words = line.flatMap((run) => run.text.split(/(?<= )/).map((text) => ({ ...run, text })));
    let current: LabelRun[] = [];
    let width = 0;
    for (const word of words) {
      const wordWidth = measureRun(word, family);
      if (current.length > 0 && width + wordWidth > MAX_LABEL_WIDTH) {
        lines.push(current);
        current = [];
        width = 0;
      }
      current.push(word);
      width += wordWidth;
    }
    lines.push(current);
  }
  return lines
    .map((line) => {
      const trimmed = line.map((run) => ({ ...run }));
      if (trimmed[0]) trimmed[0].text = trimmed[0].text.trimStart();
      const last = trimmed[trimmed.length - 1];
      if (last) last.text = last.text.trimEnd();
      return trimmed.filter((run) => run.text !== "");
    })
    .filter((line, index, all) => line.length > 0 || (index > 0 && index < all.length - 1));
}

/** An orthogonal path through `points`, with its corners rounded. */
function roundedPath(points: [number, number][], radius: number) {
  let d = `M ${points[0]![0]} ${points[0]![1]}`;
  for (let i = 1; i < points.length; i++) {
    const [x, y] = points[i]!;
    const next = points[i + 1];
    if (!next) {
      d += ` L ${x} ${y}`;
      break;
    }
    const [px, py] = points[i - 1]!;
    const inLength = Math.hypot(x - px, y - py);
    const outLength = Math.hypot(next[0] - x, next[1] - y);
    const r = Math.min(radius, inLength / 2, outLength / 2);
    if (r < 0.5) {
      d += ` L ${x} ${y}`;
      continue;
    }
    const ax = x - ((x - px) / inLength) * r;
    const ay = y - ((y - py) / inLength) * r;
    const bx = x + ((next[0] - x) / outLength) * r;
    const by = y + ((next[1] - y) / outLength) * r;
    d += ` L ${ax} ${ay} Q ${x} ${y} ${bx} ${by}`;
  }
  return d;
}

/** Drop repeated and collinear points so corners round only where the path turns. */
function simplify(points: [number, number][]) {
  const out: [number, number][] = [];
  for (const point of points) {
    const last = out[out.length - 1];
    if (last && last[0] === point[0] && last[1] === point[1]) continue;
    const before = out[out.length - 2];
    if (
      before &&
      last &&
      ((before[0] === last[0] && last[0] === point[0]) ||
        (before[1] === last[1] && last[1] === point[1]))
    ) {
      out[out.length - 1] = point;
      continue;
    }
    out.push(point);
  }
  return out;
}

function renderDiagram(node: StmlElement): Node {
  const spec = readDiagram(node);
  const figure = document.createElement("figure");
  figure.className = "stml-diagram";
  if (spec.nodes.length === 0) return figure;

  const family =
    getComputedStyle(document.documentElement).getPropertyValue("--ui-font").trim() ||
    "system-ui, sans-serif";
  const lines = new Map<string, LabelRun[][]>();
  const sizes = new Map<string, DiagramSize>();
  for (const box of spec.nodes) {
    const runs = labelRuns(box.children);
    const wrapped = labelLines(runs.length > 0 ? runs : [{ text: box.id }], family);
    lines.set(box.id, wrapped);
    const width = Math.max(
      24,
      ...wrapped.map((line) => line.reduce((total, run) => total + measureRun(run, family), 0)),
    );
    sizes.set(box.id, {
      width: Math.ceil(width) + NODE_PAD_X * 2,
      height: wrapped.length * LINE_HEIGHT + NODE_PAD_Y * 2,
    });
  }

  const placed = placeDiagram(
    spec.nodes.map((box) => box.id),
    spec.edges,
    sizes,
    { nodeGap: 28, layerGap: 44, waypointWidth: 12 },
  );
  const ports = diagramPorts(placed, 14);
  const margin = 4;
  // Labels sit right of the arrow they name; widen the canvas only as far as they reach.
  const labelRight = Math.max(
    0,
    ...placed.chains.map((chain, index) => {
      const label = spec.edges[index]!.label;
      if (!label) return 0;
      const port = ports.get(`${index}:${chain.reversed ? chain.ids.length - 1 : 1}`)!;
      const x = chain.reversed ? port.entry : port.exit;
      return x + 6 + measureRun({ text: label, italic: true }, family) + 4;
    }),
  );
  const width = Math.max(placed.width, Math.ceil(labelRight)) + margin * 2;
  const height = placed.height + margin * 2;
  const svg = svgElement("svg", {
    class: "stml-diagram-svg",
    viewBox: `${-margin} ${-margin} ${width} ${height}`,
    width,
    height,
    role: "img",
  });
  const markerId = `stml-diagram-arrow-${++diagramSerial}`;
  const defs = svgElement("defs", {});
  const marker = svgElement("marker", {
    id: markerId,
    viewBox: "0 0 10 10",
    refX: 9,
    refY: 5,
    markerWidth: 7,
    markerHeight: 7,
    orient: "auto-start-reverse",
  });
  marker.append(svgElement("path", { d: "M0,0 L10,5 L0,10 z", class: "stml-diagram-arrowhead" }));
  defs.append(marker);
  svg.append(defs);

  const edgeLayer = svgElement("g", { class: "stml-diagram-edges" });
  const labelLayer = svgElement("g", { class: "stml-diagram-labels" });
  placed.chains.forEach((chain, index) => {
    const edge = spec.edges[index]!;
    const points: [number, number][] = [];
    for (let hop = 1; hop < chain.ids.length; hop++) {
      const upper = placed.nodes.get(chain.ids[hop - 1]!)!;
      const lower = placed.nodes.get(chain.ids[hop]!)!;
      const port = ports.get(`${index}:${hop}`)!;
      const band = placed.layers[upper.layer]!;
      const bus = band.top + band.height + 44 / 2;
      const start = upper.dummy ? upper.y : upper.y + upper.height;
      points.push([port.exit, start], [port.exit, bus], [port.entry, bus], [port.entry, lower.y]);
      if (lower.dummy) points.push([port.entry, lower.y + lower.height]);
    }
    const path = svgElement("path", {
      d: roundedPath(simplify(points), 8),
      class: "stml-diagram-edge",
      [chain.reversed ? "marker-start" : "marker-end"]: `url(#${markerId})`,
    });
    if (edge.dashed) path.setAttribute("stroke-dasharray", "5 4");
    const tone = stmlCssColor(edge.tone);
    if (tone) path.style.stroke = tone;
    edgeLayer.append(path);

    if (edge.label) {
      const [x, y] = chain.reversed ? points[points.length - 1]! : points[0]!;
      const text = svgElement("text", {
        x: x + 6,
        y: chain.reversed ? y - 10 : y + 14,
        class: "stml-diagram-edge-label",
      });
      text.textContent = revealReviewHiddenText(edge.label);
      labelLayer.append(text);
    }
  });

  const nodeLayer = svgElement("g", { class: "stml-diagram-nodes" });
  const toneOf = new Map(spec.nodes.map((box) => [box.id, box.tone]));
  for (const box of placed.nodes.values()) {
    if (box.dummy) continue;
    const group = svgElement("g", { class: "stml-diagram-node" });
    const rect = svgElement("rect", {
      x: box.x,
      y: box.y,
      width: box.width,
      height: box.height,
      rx: 8,
    });
    const tone = stmlCssColor(toneOf.get(box.id));
    if (tone) {
      rect.style.stroke = tone;
      rect.style.fill = `color-mix(in srgb, ${tone} 14%, var(--hunk-panel))`;
    }
    group.append(rect);
    lines.get(box.id)!.forEach((line, row) => {
      const text = svgElement("text", {
        x: box.x + NODE_PAD_X,
        y: box.y + NODE_PAD_Y + row * LINE_HEIGHT + FONT_SIZE,
      });
      for (const run of line) {
        const span = svgElement("tspan", {});
        span.textContent = run.text;
        if (run.bold) span.setAttribute("font-weight", "600");
        if (run.italic) span.setAttribute("font-style", "italic");
        if (run.dim) span.setAttribute("class", "stml-diagram-dim");
        if (run.color) span.style.fill = run.color;
        text.append(span);
      }
      group.append(text);
    });
    nodeLayer.append(group);
  }

  svg.append(edgeLayer, nodeLayer, labelLayer);
  figure.append(svg);
  return figure;
}

/** Build the DOM for one parsed element by its role. */
function renderElement(node: StmlElement): Node {
  const role = stmlTagRole(node.tag);
  if (!role) {
    // Unknown tags keep their content and lose their meaning, as in the terminal.
    const fragment = document.createDocumentFragment();
    for (const child of node.children) fragment.append(renderNode(child));
    return fragment;
  }
  if (role === "diagram") return renderDiagram(node);
  if (role === "diagram-edge") return document.createDocumentFragment();
  const element = document.createElement(ROLE_ELEMENTS[role]);
  element.className = `stml-${role}`;
  switch (role) {
    case "container":
    case "card":
      applyBoxAttributes(element, node.attrs, role === "card");
      break;
    case "row": {
      const gap = cells(node.attrs.gap);
      if (gap !== undefined) element.style.gap = `${gap}ch`;
      break;
    }
    case "spacer":
      element.style.height = `${(cells(node.attrs.size, 4) ?? 1) * 1.4}em`;
      break;
    case "badge": {
      const color = stmlCssColor(node.attrs.color ?? node.attrs.bg) ?? "var(--hunk-accent)";
      element.style.background = color;
      break;
    }
    case "link":
      if (node.attrs.href) element.title = revealReviewHiddenText(node.attrs.href);
      break;
    case "list":
      if (node.attrs.marker) element.dataset.marker = node.attrs.marker;
      break;
    case "code":
      if (node.attrs.title) element.dataset.title = node.attrs.title;
      break;
    default:
      break;
  }
  // A badge's `color` is its fill, set above; every other run's is its text color.
  if (role === "badge") {
    applyInlineAttributes(element, { ...node.attrs, color: "", bg: "" });
  } else if (role !== "container" && role !== "card") {
    applyInlineAttributes(element, node.attrs);
  }
  if (role === "code") {
    element.textContent = node.children
      .map((child) => (child.type === "text" ? child.value : ""))
      .join("");
    return element;
  }
  for (const child of node.children) element.append(renderNode(child));
  return element;
}

/** Build the DOM for one parsed node. */
function renderNode(node: StmlNode): Node {
  return node.type === "text" ? document.createTextNode(node.value) : renderElement(node);
}

/**
 * Render one note's markup, or return nothing when it parses to nothing visible, so the
 * caller falls back to the plain summary and rationale as the terminal does.
 */
export function renderStmlNoteBody(markup: string): HTMLElement | undefined {
  const { nodes } = parseStml(markup);
  const visible = nodes.some((node) => node.type === "element" || node.value.trim().length > 0);
  if (!visible) return undefined;
  const body = document.createElement("div");
  body.className = "stml";
  for (const node of nodes) body.append(renderNode(node));
  return body;
}
