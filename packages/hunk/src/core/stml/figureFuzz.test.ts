// Seeded random checks for STML figures: every generated note must lay out quickly, fit the
// note width, never print NaN or undefined, and keep box borders aligned; placement must keep
// boxes finite, apart, and inside their frames. HUNK_STML_FUZZ_CASES and HUNK_STML_FUZZ_SEED
// run more cases or another seed locally.
import { describe, expect, test } from "bun:test";
import { measureTextWidth, textClusters } from "../../lib/text";
import { placeDiagram, type DiagramClusterInput, type DiagramPlacementOptions } from "./diagram";
import { layoutStml, type StmlLine } from "./layout";
import { placeSequence } from "./sequence";

const CASES = Number(process.env.HUNK_STML_FUZZ_CASES ?? 60);
const SEED = Number(process.env.HUNK_STML_FUZZ_SEED ?? 1);

/** A small seeded generator (mulberry32), so every failure replays. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  "a",
  "fetch",
  "PlansController",
  "→",
  "漢字",
  "中文标签",
  "ᄀᄀᄀ",
  "👩‍💻",
  "é",
  "x".repeat(70),
  "",
  "id uuid",
  "<b>bold</b>",
  "&amp;",
  "ok?",
];

/** Random STML for each figure kind, from one generator. */
function figureMarkup(random: () => number) {
  const int = (max: number) => Math.floor(random() * (max + 1));
  const pick = <T>(list: readonly T[]) => list[int(list.length - 1)]!;
  // Now and then a label far past any cap, to keep runaway input cheap.
  const label = () =>
    random() < 0.02
      ? "y".repeat(500 + int(5000))
      : Array.from({ length: int(3) }, () => pick(WORDS)).join(" ");
  const tone = () => pick(["", ' tone="accent"', ' tone="danger"', ' tone="bogus"']);
  const attr = (text: string) => text.replaceAll('"', "").replaceAll("<", "").replaceAll(">", "");

  const diagram = () => {
    const ids: string[] = [];
    const fields = new Map<string, string[]>();
    let groups = 0;
    const node = (): string => {
      const id = random() < 0.05 ? pick(ids.length ? ids : ["dup"]) : `n${ids.length}`;
      ids.push(id);
      if (random() < 0.3) {
        const names = Array.from({ length: int(5) }, (_, i) => `f${i}`);
        fields.set(id, names);
        const rows = names.map(
          (name) =>
            `<field${random() < 0.4 ? ` key="${pick(["pk", "fk", "zz"])}"` : ""}>${name} ${label()}</field>`,
        );
        const title = random() < 0.5 ? ` label="${attr(label())}"` : "";
        return `<entity id="${id}"${tone()}${title}>${rows.join("")}</entity>`;
      }
      const second = random() < 0.2 ? `<br/>${label()}` : "";
      return `<node id="${id}"${tone()}>${label()}${second}</node>`;
    };
    const block = (depth: number): string => {
      const parts: string[] = [];
      for (let i = int(5); i >= 0; i--) {
        const roll = random();
        if (roll < 0.2 && depth < 4 && groups < 20) {
          groups++;
          const tag = random() < 0.3 ? "lane" : "group";
          parts.push(`<${tag} label="${attr(label())}"${tone()}>${block(depth + 1)}</${tag}>`);
        } else if (roll < 0.25) {
          parts.push(random() < 0.5 ? "stray text" : "<box>x</box>");
        } else {
          parts.push(node());
        }
      }
      return parts.join("\n");
    };
    const body = block(0);
    const ref = () => {
      if (ids.length === 0 || random() < 0.05) return "missing";
      const id = pick(ids);
      const own = fields.get(id);
      if (own && own.length > 0 && random() < 0.5) {
        return `${id}.${random() < 0.9 ? pick(own) : "nope"}`;
      }
      return id;
    };
    const edges = Array.from({ length: int(Math.min(90, ids.length * 3)) }, () => {
      const style = random() < 0.3 ? ' style="dashed"' : "";
      const text = random() < 0.5 ? ` label="${attr(label())}"` : "";
      return `<edge from="${ref()}" to="${ref()}"${style}${text}${tone()}/>`;
    });
    return `<diagram>${body}${edges.join("")}</diagram>`;
  };

  const sequence = () => {
    const actors = Array.from(
      { length: int(10) },
      (_, i) => `<actor id="a${i}"${tone()}>${label()}</actor>`,
    );
    const ref = () => (random() < 0.05 ? "ghost" : `a${int(Math.max(0, actors.length - 1))}`);
    const messages = Array.from(
      { length: int(45) },
      () =>
        `<msg from="${ref()}" to="${ref()}"${random() < 0.3 ? ' style="dashed"' : ""}>${label()}</msg>`,
    );
    return `<sequence>${actors.join("")}${messages.join("")}${random() < 0.1 ? "junk" : ""}</sequence>`;
  };

  const callstack = () => {
    let count = 0;
    const frames = (depth: number): string =>
      Array.from({ length: depth > 14 || count > 80 ? 0 : int(3) }, () => {
        count++;
        const change =
          random() < 0.5
            ? ` change="${pick(["added", "removed", "changed", "+", "-", "~", "weird", "constructor"])}"`
            : "";
        const at = random() < 0.4 ? ` at="${pick(["a.rb:1", "x".repeat(90), ""])}"` : "";
        return `<frame${change}${at}>${label()}${frames(depth + 1)}</frame>`;
      }).join("");
    return `<callstack>${frames(0)}</callstack>`;
  };

  return { diagram, sequence, callstack, int };
}

/** One line's plain text. */
const lineText = (line: StmlLine) => line.spans.map((span) => span.text).join("");

/** The glyph starting at each terminal column of a line; wide glyphs take two columns. */
function glyphAt(line: StmlLine): Map<number, string> {
  const glyphs = new Map<number, string>();
  let column = 0;
  for (const glyph of textClusters(lineText(line))) {
    glyphs.set(column, glyph);
    column += measureTextWidth(glyph);
  }
  return glyphs;
}

describe("STML figure fuzz: terminal layout", () => {
  for (const kind of ["diagram", "sequence", "callstack"] as const) {
    test(`${kind}: random notes lay out quickly, within the width, aligned, without NaN`, () => {
      const generate = figureMarkup(seeded(SEED * 1000 + kind.length));
      for (let i = 0; i < CASES; i++) {
        const markup = generate[kind]();
        const width = 8 + generate.int(150);
        const where = `case ${i} (seed ${SEED}, width ${width})\n${markup.slice(0, 2000)}`;
        const started = performance.now();
        const result = layoutStml(markup, width);
        const took = performance.now() - started;
        if (took > 1000) throw new Error(`took ${Math.round(took)}ms: ${where}`);
        const rows = result.lines.map(glyphAt);
        result.lines.forEach((line) => {
          const text = lineText(line);
          if (measureTextWidth(text) > width) throw new Error(`line past width: ${text}\n${where}`);
          if (/NaN|undefined|Infinity/.test(text) && !/NaN|undefined|Infinity/.test(markup)) {
            throw new Error(`printed NaN or undefined: ${text}\n${where}`);
          }
        });
        // A box's top-right corner always has its right border under it, whatever its label
        // holds, unless the whole figure was clipped to the note.
        if (kind === "diagram" && !result.errors.some((error) => error.includes("clipped"))) {
          rows.forEach((row, y) => {
            for (const [column, glyph] of row) {
              if (glyph !== "╮") continue;
              const below = rows[y + 1]?.get(column);
              if (below !== "│") throw new Error(`border misaligned at row ${y + 1}: ${where}`);
            }
          });
        }
      }
      expect(true).toBe(true);
    }, 60_000);
  }
});

describe("STML figure fuzz: placement", () => {
  const unitSets: { name: string; options: DiagramPlacementOptions }[] = [
    {
      name: "cells",
      options: {
        nodeGap: 2,
        layerGap: 3,
        waypointWidth: 1,
        clusterPadX: 2,
        clusterPadTop: 2,
        clusterPadBottom: 2,
        clusterGap: 2,
      },
    },
    {
      name: "pixels",
      options: {
        nodeGap: 28,
        layerGap: 44,
        waypointWidth: 12,
        clusterPadX: 14,
        clusterPadTop: 30,
        clusterPadBottom: 14,
        clusterGap: 24,
      },
    },
  ];
  type Box = { x: number; y: number; width: number; height: number };
  const overlap = (p: Box, q: Box) =>
    p.x < q.x + q.width && q.x < p.x + p.width && p.y < q.y + q.height && q.y < p.y + p.height;
  const inside = (inner: Box, outer: Box) =>
    inner.x >= outer.x &&
    inner.y >= outer.y &&
    inner.x + inner.width <= outer.x + outer.width &&
    inner.y + inner.height <= outer.y + outer.height;

  for (const { name, options } of unitSets) {
    test(`${name}: boxes stay finite, apart, and inside their frames; frames nest`, () => {
      const random = seeded(SEED * 7 + name.length);
      const int = (max: number) => Math.floor(random() * (max + 1));
      for (let i = 0; i < CASES; i++) {
        const count = 1 + int(30);
        const ids = Array.from({ length: count }, (_, k) => `n${k}`);
        const edges = Array.from({ length: int(count * 2) }, () => ({
          from: `n${int(count - 1)}`,
          to: `n${int(count - 1)}`,
        })).filter((edge) => edge.from !== edge.to);
        const sizes = new Map(ids.map((id) => [id, { width: 1 + int(60), height: 1 + int(8) }]));
        let grouping: DiagramClusterInput | undefined;
        const clusterCount = int(6);
        if (clusterCount > 0) {
          const clusters = Array.from({ length: clusterCount }, (_, k) => ({
            parent: k > 0 && random() < 0.4 ? int(k - 1) : undefined,
            lane: false,
            minWidth: int(40),
          }));
          for (const cluster of clusters) {
            if (cluster.parent === undefined && random() < 0.3) cluster.lane = true;
          }
          const clusterOf = new Map<string, number>();
          for (const id of ids) if (random() < 0.7) clusterOf.set(id, int(clusterCount - 1));
          grouping = { clusterOf, clusters };
        }
        const where = `case ${i} (seed ${SEED})`;
        const placed = placeDiagram(ids, edges, sizes, options, grouping);
        const finite = (n: number) => Number.isFinite(n) && n >= 0;
        expect(finite(placed.width) && finite(placed.height)).toBe(true);
        const boxes = [...placed.nodes.values()].filter((box) => !box.dummy);
        if (boxes.length !== ids.length) throw new Error(`placed ${boxes.length}: ${where}`);
        for (const box of placed.nodes.values()) {
          if (![box.x, box.y, box.width, box.height].every(finite)) {
            throw new Error(`box not finite: ${where}`);
          }
          if (box.x + box.width > placed.width + 0.001) throw new Error(`box past width: ${where}`);
        }
        for (let a = 0; a < boxes.length; a++) {
          for (let b = a + 1; b < boxes.length; b++) {
            if (overlap(boxes[a]!, boxes[b]!)) throw new Error(`boxes overlap: ${where}`);
          }
        }
        const frames = new Map(placed.clusters.map((frame) => [frame.index, frame]));
        const parentOf = (index: number) => grouping!.clusters[index]!.parent;
        for (const box of boxes) {
          for (let at = grouping?.clusterOf.get(box.id); at !== undefined; at = parentOf(at)) {
            const frame = frames.get(at);
            if (!frame || !inside(box, frame)) throw new Error(`box outside its frame: ${where}`);
          }
        }
        const descends = (child: number, ancestor: number) => {
          for (let at = parentOf(child); at !== undefined; at = parentOf(at)) {
            if (at === ancestor) return true;
          }
          return false;
        };
        for (const frame of placed.clusters) {
          const parent = parentOf(frame.index);
          if (parent !== undefined && frames.has(parent) && !inside(frame, frames.get(parent)!)) {
            throw new Error(`frame outside its parent: ${where}`);
          }
          for (const other of placed.clusters) {
            if (other.index <= frame.index) continue;
            if (descends(frame.index, other.index) || descends(other.index, frame.index)) continue;
            if (overlap(frame, other)) throw new Error(`unrelated frames overlap: ${where}`);
          }
        }
      }
    }, 60_000);
  }

  test("sequence columns increase and fit their labels", () => {
    const random = seeded(SEED * 13);
    const int = (max: number) => Math.floor(random() * (max + 1));
    const spacing = { gap: 2, labelPad: 2, loopWidth: 4 };
    for (let i = 0; i < CASES; i++) {
      const widths = Array.from({ length: 1 + int(9) }, () => 1 + int(40));
      const messages = Array.from({ length: int(40) }, () => ({
        from: int(widths.length - 1),
        to: int(widths.length - 1),
        labelWidth: int(80),
      }));
      const { centers, width } = placeSequence(widths, messages, spacing);
      for (let k = 1; k < centers.length; k++) expect(centers[k]!).toBeGreaterThan(centers[k - 1]!);
      for (const message of messages) {
        if (message.from === message.to) continue;
        const span = Math.abs(centers[message.to]! - centers[message.from]!);
        expect(span).toBeGreaterThanOrEqual(message.labelWidth + spacing.labelPad * 2);
      }
      expect(Number.isFinite(width)).toBe(true);
    }
  });
});
