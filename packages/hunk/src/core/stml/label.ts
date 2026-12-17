// Length caps for the labels inside diagrams, sequences, and call stacks. A label is measured,
// wrapped, and drawn by each renderer, so an unbounded one costs time and memory in both; the
// readers cut every label here, once, before either renderer sees it.

import { isInlineStmlRole, stmlTagRole } from "../review/stml";
import { decodeStmlEntities, type StmlNode } from "./parse";

/** Most characters a box, actor, or frame label may hold. */
export const MAX_LABEL_CHARS = 120;
/** Most characters an arrow, message, field, or group label may hold. */
export const MAX_SHORT_LABEL_CHARS = 60;

const ELLIPSIS = "…";
const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const ENTITY = /(&(?:#x?[0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]+);)/;

/** The user-visible characters of `text`, so a cut never splits an emoji or an accent. */
function clusters(text: string): string[] {
  return Array.from(graphemes.segment(text), (part) => part.segment);
}

/**
 * Raw STML text as the characters it shows: an entity that decodes is one, a whitespace run is
 * one space, and everything else is one grapheme (an unknown `&name;` shows as typed, so it
 * counts as typed). Joining units back gives valid raw text.
 */
function rawUnits(value: string): string[] {
  return value
    .split(ENTITY)
    .flatMap((part, index) =>
      index % 2 === 1 && decodeStmlEntities(part) !== part
        ? [part]
        : clusters(part.replace(/\s+/g, " ")),
    );
}

/**
 * Cut `text` to at most `max` characters, ending in an ellipsis when anything was cut. Runs of
 * whitespace collapse to one space, as every renderer shows them.
 */
export function clampText(text: string, max: number): { text: string; clipped: boolean } {
  const collapsed = text.replace(/\s+/g, " ");
  const chars = clusters(collapsed);
  if (chars.length <= max) return { text: collapsed, clipped: false };
  return { text: chars.slice(0, Math.max(0, max - 1)).join("") + ELLIPSIS, clipped: true };
}

/**
 * Plain text as one STML text node. Attribute values arrive decoded, so a literal `&` is
 * escaped again, or `label="AT&amp;amp;T"` would be decoded twice.
 */
export function textNode(value: string): StmlNode {
  return { type: "text", value: value.replaceAll("&", "&amp;") };
}

/**
 * Children with the removed ones taken out and the markup layout around them tidied: the
 * whitespace that stood between removed children (indentation between pretty-printed `<field>`s
 * or `<frame>`s) merges into one space between the words it separated, or goes at either end.
 */
export function withoutLayoutWhitespace(
  children: StmlNode[],
  removed: (node: StmlNode) => boolean,
): StmlNode[] {
  const blank = (node: StmlNode) => node.type === "text" && node.value.trim() === "";
  const kept: StmlNode[] = [];
  for (const node of children) {
    if (removed(node)) continue;
    if (blank(node) && kept.length > 0 && blank(kept[kept.length - 1]!)) continue;
    kept.push(blank(node) ? { type: "text", value: " " } : node);
  }
  while (kept.length > 0 && blank(kept[0]!)) kept.shift();
  while (kept.length > 0 && blank(kept[kept.length - 1]!)) kept.pop();
  return kept;
}

export interface ClampedInline {
  nodes: StmlNode[];
  /** Cut for length: more than `max` visible characters. */
  clipped: boolean;
  /** Cut for holding more than `4 × max` tags. */
  tooManyTags: boolean;
}

interface Taken {
  nodes: StmlNode[];
  /** More text than `limit` followed. */
  overflow: boolean;
  /** More tags than the cap followed. */
  tooManyTags: boolean;
}

/**
 * The longest start of inline STML that shows at most `limit` characters and holds at most
 * `tags` tags. An entity that decodes counts once, a whitespace run once (and only once something
 * shows after it on its line, since every renderer trims line ends), a padded badge or key two
 * more for its padding, and other tags nothing.
 */
function takeInline(nodes: StmlNode[], limit: number, tags: number): Taken {
  let room = limit;
  let tagsLeft = tags;
  let lineStarted = false;
  let pendingSpace = false;
  let overflow = false;
  let tooManyTags = false;

  const visit = (list: StmlNode[]): StmlNode[] => {
    const kept: StmlNode[] = [];
    for (const node of list) {
      if (overflow || tooManyTags) break;
      if (node.type === "text") {
        const units = rawUnits(node.value);
        const taken: string[] = [];
        let spaces: string[] = [];
        for (const unit of units) {
          if (unit === " ") {
            if (lineStarted) pendingSpace = true;
            spaces.push(unit);
            continue;
          }
          const cost = pendingSpace ? 2 : 1;
          if (cost > room) {
            overflow = true;
            break;
          }
          room -= cost;
          pendingSpace = false;
          lineStarted = true;
          taken.push(...spaces, unit);
          spaces = [];
        }
        // Spaces that nothing followed stay only when the whole node fit; a cut drops them.
        const value = overflow ? taken.join("") : taken.concat(spaces).join("");
        if (!overflow && value === node.value.replace(/\s+/g, " ")) kept.push(node);
        else if (value !== "") kept.push({ type: "text", value });
        continue;
      }
      if (tagsLeft <= 0) {
        tooManyTags = true;
        break;
      }
      tagsLeft -= 1;
      const role = stmlTagRole(node.tag);
      if (role === "line-break") {
        kept.push(node);
        lineStarted = false;
        pendingSpace = false;
        continue;
      }
      if (role === "badge" || role === "key") {
        if (room < 3) {
          overflow = true;
          break;
        }
        room -= 2;
      }
      kept.push({ ...node, children: visit(node.children) });
    }
    return kept;
  };

  return { nodes: visit(nodes), overflow, tooManyTags };
}

/** Drop the whitespace, breaks, and emptied tags that a cut left at the end of inline STML. */
function trimEnd(nodes: StmlNode[]): StmlNode[] {
  const out = [...nodes];
  while (out.length > 0) {
    const last = out[out.length - 1]!;
    if (last.type === "text") {
      const value = last.value.replace(/\s+$/, "");
      if (value !== "") {
        out[out.length - 1] = { type: "text", value };
        break;
      }
      out.pop();
      continue;
    }
    // A break the cut left last would put the ellipsis on a line of its own.
    if (stmlTagRole(last.tag) === "line-break") {
      out.pop();
      continue;
    }
    const children = trimEnd(last.children);
    // A tag the cut emptied shows nothing; drop it and keep trimming before it.
    if (children.length === 0) {
      out.pop();
      continue;
    }
    out[out.length - 1] = { ...last, children };
    break;
  }
  return out;
}

/** End inline STML in an ellipsis, inside its last styled run so it keeps that style. */
function withEllipsis(nodes: StmlNode[]): StmlNode[] {
  const last = nodes[nodes.length - 1];
  if (last?.type === "text") {
    return [...nodes.slice(0, -1), { type: "text", value: last.value + ELLIPSIS }];
  }
  if (last && last.children.length > 0 && stmlTagRole(last.tag) !== "line-break") {
    return [...nodes.slice(0, -1), { ...last, children: withEllipsis(last.children) }];
  }
  return [...nodes, { type: "text", value: ELLIPSIS }];
}

/**
 * Cut inline STML to at most `max` visible characters, the ellipsis included, ending in "…"
 * when anything was cut; at most `4 × max` tags are kept, so empty ones cannot pile up
 * unbounded either. Characters count as `takeInline` counts them.
 */
export function clampInline(nodes: StmlNode[], max: number): ClampedInline {
  const tags = max * 4;
  const whole = takeInline(nodes, max, tags);
  if (!whole.overflow && !whole.tooManyTags) {
    return { nodes, clipped: false, tooManyTags: false };
  }
  // It doesn't fit: take one character less, so the ellipsis fits too.
  const cut = takeInline(nodes, max - 1, tags);
  return {
    nodes: withEllipsis(trimEnd(cut.nodes)),
    clipped: cut.overflow || whole.overflow,
    tooManyTags: whole.tooManyTags && !whole.overflow,
  };
}

/**
 * The first tag in a label that isn't a run of text (a figure, a list, a stray `<edge>`), which a
 * label can only show as its text. Code counts as text.
 */
function blockInLabel(nodes: StmlNode[]): string | undefined {
  for (const node of nodes) {
    if (node.type !== "element") continue;
    const role = stmlTagRole(node.tag);
    if (role !== undefined && role !== "code" && !isInlineStmlRole(role)) return node.tag;
    const inner = blockInLabel(node.children);
    if (inner) return inner;
  }
  return undefined;
}

/** A note for a label holding a block, a figure, or a part of one, which shows only as text. */
export function blockNote(owner: string, label: StmlNode[]): string | undefined {
  const tag = blockInLabel(label);
  return tag ? `${owner} has <${tag}> in its label, which shows only its text there` : undefined;
}

/** The note a cut label leaves for its author, or nothing when it was not cut. */
export function clampNote(owner: string, max: number, clamped: ClampedInline): string | undefined {
  if (clamped.tooManyTags) return `${owner} has a label with over ${max * 4} tags; cut short`;
  if (clamped.clipped) return `${owner} has a label over ${max} characters; cut short`;
  return undefined;
}
