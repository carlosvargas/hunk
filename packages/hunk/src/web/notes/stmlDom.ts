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
import {
  diagramGrouping,
  diagramPorts,
  spreadBusRows,
  placeDiagram,
  readDiagram,
  type DiagramSize,
} from "../../core/stml/diagram";
import { placeSequence, readSequence } from "../../core/stml/sequence";
import {
  CALLSTACK_CHANGE_STYLE,
  readCallstack,
  type CallstackFrameSpec,
} from "../../core/stml/callstack";
import {
  isInlineStmlRole,
  stmlColorTarget,
  stmlTagRole,
  type StmlTagRole,
} from "../../core/review/stml";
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
  "diagram-group": "div",
  "diagram-lane": "div",
  "diagram-entity": "div",
  "diagram-field": "div",
  sequence: "figure",
  "sequence-actor": "div",
  "sequence-message": "div",
  callstack: "div",
  "callstack-frame": "div",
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
/** Vertical space between layers; arrows turn halfway across it. */
const LAYER_GAP = 44;
/** Extra space per row when unrelated arrows between two layers need rows of their own. */
const BUS_ROW_GAP = 10;
let diagramSerial = 0;

interface WebLabelRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  dim?: boolean;
  color?: string;
}

/** An SVG element with its attributes set; the only way this file builds SVG. */
function svgElement<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number>,
): SVGElementTagNameMap[K] {
  const element = document.createElementNS(SVG_NS, tag);
  for (const [name, value] of Object.entries(attrs)) element.setAttribute(name, String(value));
  return element;
}

/** Whether runs show anything: a label of only spaces or breaks falls back to its id. */
function visible(runs: WebLabelRun[]): boolean {
  return runs.some((run) => run.text.trim() !== "");
}

/** Flatten a node's inline markup into styled runs; "\n" runs are line breaks. */
function labelRuns(children: StmlNode[], inherited: Omit<WebLabelRun, "text"> = {}): WebLabelRun[] {
  const runs: WebLabelRun[] = [];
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

/** A run's width in pixels in `family`, by canvas, or estimated where canvas is missing. */
function measureRun(run: WebLabelRun, family: string) {
  if (measureContext === undefined) {
    measureContext = document.createElement("canvas").getContext("2d");
  }
  if (!measureContext) return run.text.length * FONT_SIZE * 0.6;
  measureContext.font = `${run.italic ? "italic " : ""}${run.bold ? 600 : 400} ${FONT_SIZE}px ${family}`;
  return measureContext.measureText(run.text).width;
}

/** Break runs into lines at "\n", then word-wrap each line to the label width. */
function labelLines(runs: WebLabelRun[], family: string): WebLabelRun[][] {
  const hard: WebLabelRun[][] = [[]];
  for (const run of runs) {
    if (run.text === "\n") hard.push([]);
    else hard[hard.length - 1]!.push(run);
  }
  const lines: WebLabelRun[][] = [];
  for (const line of hard) {
    const words = line.flatMap((run) => run.text.split(/(?<= )/).map((text) => ({ ...run, text })));
    let current: WebLabelRun[] = [];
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
    .filter((line, index, all) => {
      // Breaks at either end draw nothing; a blank line between two lines of text stays.
      const shown = (other: WebLabelRun[]) => other.length > 0;
      return shown(line) || (all.slice(0, index).some(shown) && all.slice(index + 1).some(shown));
    });
}

/** Append styled runs to an SVG <text> as <tspan>s. */
function appendRuns(text: SVGTextElement, runs: WebLabelRun[]) {
  for (const run of runs) {
    const span = svgElement("tspan", {});
    span.textContent = run.text;
    if (run.bold) span.setAttribute("font-weight", "600");
    if (run.italic) span.setAttribute("font-style", "italic");
    if (run.dim) span.setAttribute("class", "stml-diagram-dim");
    if (run.color) span.style.fill = run.color;
    text.append(span);
  }
}

/** A line of runs' width in pixels. */
const runsWidth = (runs: WebLabelRun[], family: string) =>
  runs.reduce((total, run) => total + measureRun(run, family), 0);

/** One-line runs: line breaks become spaces. */
const oneLine = (runs: WebLabelRun[]) =>
  runs.map((run) => ({ ...run, text: run.text === "\n" ? " " : run.text }));

/** The page's UI font stack, which labels are measured and drawn in. */
function uiFont() {
  return (
    getComputedStyle(document.documentElement).getPropertyValue("--ui-font").trim() ||
    "system-ui, sans-serif"
  );
}

/**
 * Arrowhead markers for one SVG, one per color, each with an id unique to this page. Returns a
 * lookup from an arrow's CSS color (none for the default) to its `marker-*` reference.
 */
function arrowMarkers(svg: SVGSVGElement): (color: string | undefined) => string {
  const defs = svgElement("defs", {});
  svg.append(defs);
  const made = new Map<string, string>();
  return (color) => {
    const known = made.get(color ?? "");
    if (known) return known;
    const markerId = `stml-diagram-arrow-${++diagramSerial}`;
    const marker = svgElement("marker", {
      id: markerId,
      viewBox: "0 0 10 10",
      refX: 9,
      refY: 5,
      markerWidth: 7,
      markerHeight: 7,
      orient: "auto-start-reverse",
    });
    const head = svgElement("path", { d: "M0,0 L10,5 L0,10 z", class: "stml-diagram-arrowhead" });
    if (color) head.style.fill = color;
    marker.append(head);
    defs.append(marker);
    const reference = `url(#${markerId})`;
    made.set(color ?? "", reference);
    return reference;
  };
}

/** Plain text of inline markup, entities decoded, for an accessible name. */
function plainLabel(children: StmlNode[]): string {
  return children
    .map((child) =>
      child.type === "text" ? decodeStmlEntities(child.value) : ` ${plainLabel(child.children)} `,
    )
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

/** Name an SVG figure for screen readers: its kind, then its parts' labels, kept short. */
function nameFigure(svg: SVGSVGElement, kind: string, parts: string[]) {
  const named = parts.filter(Boolean);
  const list = named.slice(0, 12).join(", ") + (named.length > 12 ? ", …" : "");
  svg.setAttribute("aria-label", revealReviewHiddenText(list ? `${kind}: ${list}` : kind));
}

/** Color a box by its tone: the tone's stroke over a faint wash of it. */
function applyTone(rect: SVGElement, tone: string | undefined) {
  const color = stmlCssColor(tone);
  if (!color) return;
  rect.style.stroke = color;
  rect.style.fill = `color-mix(in srgb, ${color} 14%, var(--hunk-panel))`;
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

interface WebRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Whether two rectangles share any area. */
const overlaps = (a: WebRect, b: WebRect) =>
  a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

const FIELD_RULE_GAP = 8;
const GROUP_LABEL_SIZE = 12;

/** Draw a <diagram> as an SVG figure, placed by the shared layered layout. */
function renderDiagram(node: StmlElement): Node {
  const spec = readDiagram(node);
  // Nothing to draw draws nothing, as in the terminal.
  if (spec.nodes.length === 0) return document.createDocumentFragment();
  const figure = document.createElement("figure");
  figure.className = "stml-diagram";

  const family = uiFont();
  const lines = new Map<string, WebLabelRun[][]>();
  const fieldLines = new Map<string, WebLabelRun[][]>();
  const sizes = new Map<string, DiagramSize>();
  for (const box of spec.nodes) {
    const runs = labelRuns(box.children, box.fields ? { bold: true } : {});
    const wrapped = labelLines(visible(runs) ? runs : [{ text: box.id }], family);
    lines.set(box.id, wrapped);
    let rows: WebLabelRun[][] = [];
    if (box.fields) {
      const keyed = box.fields.some((field) => field.key);
      rows = box.fields.map((field) => {
        const marker: WebLabelRun[] = !keyed
          ? []
          : field.key === "pk"
            ? [{ text: "◆ ", color: "var(--hunk-accent)" }]
            : field.key === "fk"
              ? [{ text: "◇ ", dim: true }]
              : [{ text: "◇ ", color: "transparent" }];
        const text = oneLine(labelRuns(field.children));
        return [...marker, ...(visible(text) ? text : [{ text: field.id }])];
      });
      fieldLines.set(box.id, rows);
    }
    const width = Math.max(
      24,
      ...wrapped.map((line) => runsWidth(line, family)),
      ...rows.map((line) => runsWidth(line, family)),
    );
    sizes.set(box.id, {
      width: Math.ceil(width) + NODE_PAD_X * 2,
      height:
        (wrapped.length + rows.length) * LINE_HEIGHT +
        NODE_PAD_Y * 2 +
        (box.fields ? FIELD_RULE_GAP : 0),
    });
  }

  const grouping = diagramGrouping(spec, (cluster) =>
    cluster.label
      ? Math.ceil(
          measureRun({ text: revealReviewHiddenText(cluster.label), bold: true }, family) *
            (GROUP_LABEL_SIZE / FONT_SIZE),
        ) + 36
      : 28,
  );
  const placed = placeDiagram(
    spec.nodes.map((box) => box.id),
    spec.edges,
    sizes,
    {
      nodeGap: 28,
      layerGap: LAYER_GAP,
      waypointWidth: 12,
      clusterPadX: 14,
      clusterPadTop: 30,
      clusterPadBottom: 14,
      clusterGap: 24,
    },
    grouping,
  );
  const ports = diagramPorts(placed, 14);
  const busRows = spreadBusRows(placed, ports, BUS_ROW_GAP, 6);
  const margin = 4;
  // Edge labels widen the canvas as they are placed, only as far as they reach.
  let width = placed.width + margin * 2;
  const height = placed.height + margin * 2;
  const svg = svgElement("svg", {
    class: "stml-diagram-svg",
    viewBox: `${-margin} ${-margin} ${width} ${height}`,
    width,
    height,
    role: "img",
  });
  nameFigure(
    svg,
    "Diagram",
    spec.nodes.map((box) => plainLabel(box.children) || box.id),
  );
  const arrowFor = arrowMarkers(svg);

  // Group and lane frames sit behind everything, outermost first.
  const frameLayer = svgElement("g", { class: "stml-diagram-groups" });
  const groupLabels = svgElement("g", { class: "stml-diagram-group-labels" });
  const titles: WebRect[] = [];
  for (const frame of placed.clusters) {
    const cluster = spec.clusters[frame.index]!;
    const rect = svgElement("rect", {
      x: frame.x,
      y: frame.y,
      width: frame.width,
      height: frame.height,
      rx: 10,
      class: cluster.lane ? "stml-diagram-lane" : "stml-diagram-group",
    });
    const tone = stmlCssColor(cluster.tone);
    if (tone) {
      rect.style.stroke = tone;
      rect.style.fill = `color-mix(in srgb, ${tone} 6%, transparent)`;
    }
    frameLayer.append(rect);
    if (cluster.label) {
      const text = svgElement("text", {
        x: frame.x + 12,
        y: frame.y + 19,
        class: "stml-diagram-group-label",
      });
      text.textContent = revealReviewHiddenText(cluster.label);
      if (tone) text.style.fill = tone;
      groupLabels.append(text);
      const titleWidth =
        measureRun({ text: text.textContent, bold: true }, family) * (GROUP_LABEL_SIZE / FONT_SIZE);
      titles.push({ x: frame.x + 10, y: frame.y + 6, width: titleWidth + 4, height: 17 });
    }
  }

  const edgeLayer = svgElement("g", { class: "stml-diagram-edges" });
  const labelLayer = svgElement("g", { class: "stml-diagram-labels" });
  // Boxes and group titles: an edge label never covers either.
  const taken: WebRect[] = [...placed.nodes.values()].filter((box) => !box.dummy);
  taken.push(...titles);
  const boxCount = taken.length;
  // Every arrow's segments, as thin rects a label should stay off; labels go on after all of
  // them are drawn, so an early label can't land on a later arrow.
  const lineRects: WebRect[] = [];
  const placeLabels: (() => void)[] = [];
  placed.chains.forEach((chain, index) => {
    const edge = spec.edges[index]!;
    const points: [number, number][] = [];
    for (let hop = 1; hop < chain.ids.length; hop++) {
      const upper = placed.nodes.get(chain.ids[hop - 1]!)!;
      const lower = placed.nodes.get(chain.ids[hop]!)!;
      const port = ports.get(`${index}:${hop}`)!;
      const band = placed.layers[upper.layer]!;
      const bus = band.bus + LAYER_GAP / 2 + busRows.get(`${index}:${hop}`)! * BUS_ROW_GAP;
      const start = upper.dummy ? upper.y : upper.y + upper.height;
      points.push([port.exit, start], [port.exit, bus], [port.entry, bus], [port.entry, lower.y]);
      if (lower.dummy) points.push([port.entry, lower.y + lower.height]);
    }
    const tone = stmlCssColor(edge.tone);
    const path = svgElement("path", {
      d: roundedPath(simplify(points), 8),
      class: "stml-diagram-edge",
      [chain.reversed ? "marker-start" : "marker-end"]: arrowFor(tone),
    });
    if (edge.dashed) path.setAttribute("stroke-dasharray", "5 4");
    if (tone) path.style.stroke = tone;
    edgeLayer.append(path);
    const corners = simplify(points);
    for (let at = 1; at < corners.length; at++) {
      const [ax, ay] = corners[at - 1]!;
      const [bx, by] = corners[at]!;
      lineRects.push({
        x: Math.min(ax, bx) - 1,
        y: Math.min(ay, by) - 1,
        width: Math.abs(ax - bx) + 2,
        height: Math.abs(ay - by) + 2,
      });
    }

    const label = edge.label;
    if (label)
      placeLabels.push(() => {
        // Beside the line where it leaves its box: right, then left, then a row further along;
        // then the same beside its arrowhead, skipping spots that would cover another label, a
        // box, or an arrow.
        const [x, y] = chain.reversed ? points[points.length - 1]! : points[0]!;
        const [headX, headY] = chain.reversed ? points[0]! : points[points.length - 1]!;
        const labelText = revealReviewHiddenText(label);
        const labelWidth = measureRun({ text: labelText, italic: true }, family) * (12 / FONT_SIZE);
        const step = chain.reversed ? -16 : 16;
        const firstBaseline = chain.reversed ? y - 10 : y + 14;
        const candidates: [number, number][] = [];
        for (let row = 0; row < 4; row++) {
          candidates.push(
            [x + 6, firstBaseline + row * step],
            [x - 6 - labelWidth, firstBaseline + row * step],
          );
        }
        const headBaseline = chain.reversed ? headY + 14 : headY - 10;
        for (let row = 0; row < 2; row++) {
          candidates.push(
            [headX + 6, headBaseline - row * step],
            [headX - 6 - labelWidth, headBaseline - row * step],
          );
        }
        const rectAt = ([left, baseline]: [number, number]): WebRect => ({
          x: left - 2,
          y: baseline - 11,
          width: labelWidth + 4,
          height: 15,
        });
        const onCanvas = (rect: WebRect) => rect.x >= -margin;
        const boxes = taken.slice(0, boxCount);
        /** The first spot on the label's first row, right of the arrow, past every box. */
        const pastBoxes = (): [number, number] => {
          const spot: [number, number] = [x + 6, firstBaseline];
          for (let blocker = boxes.find((box) => overlaps(rectAt(spot), box)); blocker; ) {
            spot[0] = blocker.x + blocker.width + 6;
            blocker = boxes.find((box) => overlaps(rectAt(spot), box));
          }
          return spot;
        };
        // Clear of every box, label, and arrow; else clear of the boxes and labels, crossing an
        // arrow; else clear of the boxes, overlapping only a label; else past the boxes on its
        // row, widening the canvas. Never over a box.
        const clear = (candidate: [number, number], blockers: WebRect[]) => {
          const rect = rectAt(candidate);
          return onCanvas(rect) && !blockers.some((other) => overlaps(rect, other));
        };
        const spot =
          candidates.find((candidate) => clear(candidate, [...taken, ...lineRects])) ??
          candidates.find((candidate) => clear(candidate, taken)) ??
          candidates.find((candidate) => {
            const rect = rectAt(candidate);
            return onCanvas(rect) && !boxes.some((other) => overlaps(rect, other));
          }) ??
          pastBoxes();
        const rect = rectAt(spot);
        taken.push(rect);
        width = Math.max(width, Math.ceil(rect.x + rect.width) + margin * 2);
        const text = svgElement("text", {
          x: spot[0],
          y: spot[1],
          class: "stml-diagram-edge-label",
        });
        text.textContent = labelText;
        labelLayer.append(text);
      });
  });
  for (const place of placeLabels) place();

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
    applyTone(rect, toneOf.get(box.id));
    group.append(rect);
    const title = lines.get(box.id)!;
    title.forEach((line, row) => {
      const text = svgElement("text", {
        x: box.x + NODE_PAD_X,
        y: box.y + NODE_PAD_Y + row * LINE_HEIGHT + FONT_SIZE,
      });
      appendRuns(text, line);
      group.append(text);
    });
    const rows = fieldLines.get(box.id);
    if (rows) {
      const ruleY = box.y + NODE_PAD_Y + title.length * LINE_HEIGHT + FIELD_RULE_GAP / 2;
      group.append(
        svgElement("line", {
          x1: box.x,
          x2: box.x + box.width,
          y1: ruleY,
          y2: ruleY,
          class: "stml-diagram-rule",
        }),
      );
      rows.forEach((line, row) => {
        const text = svgElement("text", {
          x: box.x + NODE_PAD_X,
          y: ruleY + FIELD_RULE_GAP / 2 + row * LINE_HEIGHT + FONT_SIZE,
          class: "stml-diagram-field",
        });
        appendRuns(text, line);
        group.append(text);
      });
    }
    nodeLayer.append(group);
  }

  // A label pushed past the boxes may have widened the canvas.
  svg.setAttribute("width", String(width));
  svg.setAttribute("viewBox", `${-margin} ${-margin} ${width} ${height}`);
  svg.append(frameLayer, edgeLayer, nodeLayer, groupLabels, labelLayer);
  figure.append(svg);
  return figure;
}

// --- sequence diagrams -------------------------------------------------------------------

const MESSAGE_ROW = 40;
const LOOP_WIDTH = 26;

/** Draw a <sequence> as an SVG figure: actor boxes, lifelines, and messages in order. */
function renderSequence(node: StmlElement): Node {
  const spec = readSequence(node);
  if (spec.actors.length === 0) return document.createDocumentFragment();
  const figure = document.createElement("figure");
  figure.className = "stml-diagram stml-sequence";

  const family = uiFont();
  const actorLines = spec.actors.map((actor) => {
    const runs = labelRuns(actor.children, { bold: true });
    return labelLines(visible(runs) ? runs : [{ text: actor.id, bold: true }], family);
  });
  const actorWidths = actorLines.map(
    (lines) =>
      Math.ceil(Math.max(24, ...lines.map((line) => runsWidth(line, family)))) + NODE_PAD_X * 2,
  );
  const headerHeight =
    Math.max(...actorLines.map((lines) => lines.length)) * LINE_HEIGHT + NODE_PAD_Y * 2;
  const messageRuns = spec.messages.map((message) => oneLine(labelRuns(message.children)));
  const { centers, width: contentWidth } = placeSequence(
    actorWidths,
    spec.messages.map((message, index) => ({
      from: message.from,
      to: message.to,
      labelWidth: Math.ceil(runsWidth(messageRuns[index]!, family)),
    })),
    { gap: 24, labelPad: 10, loopWidth: LOOP_WIDTH },
  );

  const margin = 4;
  const contentHeight = headerHeight + 12 + spec.messages.length * MESSAGE_ROW + 8;
  const width = contentWidth + margin * 2;
  const height = contentHeight + margin * 2;
  const svg = svgElement("svg", {
    class: "stml-diagram-svg",
    viewBox: `${-margin} ${-margin} ${width} ${height}`,
    width,
    height,
    role: "img",
  });
  nameFigure(
    svg,
    "Sequence",
    spec.actors.map((actor) => plainLabel(actor.children) || actor.id),
  );
  const arrowFor = arrowMarkers(svg);

  const lifelines = svgElement("g", { class: "stml-sequence-lifelines" });
  const actors = svgElement("g", { class: "stml-diagram-nodes" });
  spec.actors.forEach((actor, index) => {
    const center = centers[index]!;
    lifelines.append(
      svgElement("line", {
        x1: center,
        x2: center,
        y1: headerHeight,
        y2: contentHeight,
        class: "stml-sequence-lifeline",
      }),
    );
    const boxWidth = actorWidths[index]!;
    const group = svgElement("g", { class: "stml-diagram-node" });
    const rect = svgElement("rect", {
      x: center - boxWidth / 2,
      y: 0,
      width: boxWidth,
      height: headerHeight,
      rx: 8,
    });
    applyTone(rect, actor.tone);
    group.append(rect);
    actorLines[index]!.forEach((line, row) => {
      const text = svgElement("text", {
        x: center,
        y: NODE_PAD_Y + row * LINE_HEIGHT + FONT_SIZE,
        "text-anchor": "middle",
      });
      appendRuns(text, line);
      group.append(text);
    });
    actors.append(group);
  });

  const messages = svgElement("g", { class: "stml-diagram-edges" });
  const labels = svgElement("g", { class: "stml-sequence-labels" });
  spec.messages.forEach((message, index) => {
    const top = headerHeight + 12 + index * MESSAGE_ROW;
    const lineY = top + 26;
    const from = centers[message.from]!;
    const to = centers[message.to]!;
    let d: string;
    let labelX: number;
    let anchor: "start" | "middle";
    if (message.from === message.to) {
      d = roundedPath(
        [
          [from, lineY - 12],
          [from + LOOP_WIDTH, lineY - 12],
          [from + LOOP_WIDTH, lineY + 6],
          [from + 2, lineY + 6],
        ],
        6,
      );
      labelX = from + LOOP_WIDTH + 10;
      anchor = "start";
    } else {
      const toward = Math.sign(to - from);
      d = `M ${from} ${lineY} L ${to - toward * 2} ${lineY}`;
      labelX = (from + to) / 2;
      anchor = "middle";
    }
    const tone = stmlCssColor(message.tone);
    const path = svgElement("path", {
      d,
      class: "stml-diagram-edge",
      "marker-end": arrowFor(tone),
    });
    if (message.dashed) path.setAttribute("stroke-dasharray", "5 4");
    if (tone) path.style.stroke = tone;
    messages.append(path);
    const text = svgElement("text", {
      x: labelX,
      y: message.from === message.to ? lineY - 2 : lineY - 7,
      "text-anchor": anchor,
      class: "stml-sequence-label",
    });
    appendRuns(text, messageRuns[index]!);
    labels.append(text);
  });

  svg.append(lifelines, messages, actors, labels);
  figure.append(svg);
  return figure;
}

// --- call stacks -------------------------------------------------------------------------

/** Inline markup with its text's entities decoded, as the terminal shows it. */
function decodedNodes(nodes: StmlNode[]): StmlNode[] {
  return nodes.map((node) =>
    node.type === "text"
      ? { ...node, value: revealReviewHiddenText(decodeStmlEntities(node.value)) }
      : { ...node, children: decodedNodes(node.children) },
  );
}

/**
 * A label's markup as a run of text: inline runs keep their look, and anything else (a figure, a
 * list, a card) gives up its shape and keeps only its text, as the terminal draws it.
 */
function inlineOnly(nodes: StmlNode[]): StmlNode[] {
  return nodes.flatMap((node) => {
    if (node.type === "text") return [node];
    const role = stmlTagRole(node.tag);
    return isInlineStmlRole(role)
      ? [{ ...node, children: inlineOnly(node.children) }]
      : inlineOnly(node.children);
  });
}

/** Draw a <callstack> as nested lists, outermost caller first, changes marked. */
function renderCallstack(node: StmlElement): Node {
  const spec = readCallstack(node);
  if (spec.frames.length === 0) return document.createDocumentFragment();
  const root = document.createElement("div");
  root.className = "stml-callstack";
  const build = (frames: CallstackFrameSpec[]) => {
    const list = document.createElement("ul");
    list.className = "stml-callstack-list";
    for (const frame of frames) {
      const item = document.createElement("li");
      item.className = "stml-callstack-frame";
      const row = document.createElement("div");
      row.className = "stml-callstack-row";
      if (frame.change) {
        const change = CALLSTACK_CHANGE_STYLE[frame.change];
        item.dataset.change = frame.change;
        const marker = document.createElement("span");
        marker.className = "stml-callstack-marker";
        marker.textContent = change.marker;
        marker.title = change.title;
        marker.style.color = stmlCssColor(change.tone) ?? "";
        row.append(marker);
      }
      const label = document.createElement("span");
      label.className = "stml-callstack-label";
      const tone = stmlCssColor(frame.tone);
      if (tone) label.style.color = tone;
      for (const child of decodedNodes(inlineOnly(frame.children))) label.append(renderNode(child));
      row.append(label);
      if (frame.at) {
        const at = document.createElement("span");
        at.className = "stml-callstack-at";
        at.textContent = revealReviewHiddenText(frame.at);
        row.append(at);
      }
      item.append(row);
      if (frame.frames.length > 0) item.append(build(frame.frames));
      list.append(item);
    }
    return list;
  };
  root.append(build(spec.frames));
  return root;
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
  if (role === "sequence") return renderSequence(node);
  if (role === "callstack") return renderCallstack(node);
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
    case "diagram-node": {
      const tone = stmlCssColor(node.attrs.tone ?? node.attrs.color);
      if (tone) element.style.borderColor = tone;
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
