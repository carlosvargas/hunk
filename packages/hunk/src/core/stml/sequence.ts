// STML sequence diagrams: actors across the top, messages between them in order. As with
// <diagram>, the agent names actors and messages and Hunk places them; this module reads the
// element and spaces the actor columns so every message label fits, in any unit.
//
//   <sequence>
//     <actor id="web">Browser</actor>
//     <actor id="api">Rails</actor>
//     <msg from="web" to="api">POST /checkout</msg>
//     <msg from="api" to="api">validate cart</msg>
//     <msg from="api" to="web" style="dashed">302 /thanks</msg>
//   </sequence>

import { stmlTagRole } from "../review/stml";
import { explicitIds, freeId } from "./diagram";
import {
  blockNote,
  clampInline,
  clampNote,
  clampText,
  MAX_LABEL_CHARS,
  MAX_SHORT_LABEL_CHARS,
  textNode,
} from "./label";
import type { StmlElement, StmlNode } from "./parse";

/** Most actors one sequence may hold. */
export const MAX_SEQUENCE_ACTORS = 8;
/** Most messages one sequence may hold. */
export const MAX_SEQUENCE_MESSAGES = 40;

export interface SequenceActorSpec {
  id: string;
  tone?: string;
  /** The actor's label: inline STML. */
  children: StmlNode[];
}

export interface SequenceMessageSpec {
  /** Actor indexes; equal for a message an actor sends itself. */
  from: number;
  to: number;
  /** The label: inline STML, or the `label` attribute as text. */
  children: StmlNode[];
  dashed: boolean;
  tone?: string;
}

export interface SequenceSpec {
  actors: SequenceActorSpec[];
  messages: SequenceMessageSpec[];
  errors: string[];
}

const ID_PATTERN = /^[\p{L}\p{N}_.:-]{1,64}$/u;

/** Read a <sequence> element's <actor> and <msg> children into a spec. */
export function readSequence(el: StmlElement): SequenceSpec {
  const errors: string[] = [];
  const actors: SequenceActorSpec[] = [];
  const index = new Map<string, number>();
  const messageElements: StmlElement[] = [];
  const written = explicitIds(el.children, ["sequence-actor"]);

  /** Cut a label to `max` characters, noting that it was cut. */
  const clampLabel = (label: StmlNode[], max: number, owner: string) => {
    const flat = blockNote(owner, label);
    if (flat) errors.push(flat);
    const clamped = clampInline(label, max);
    const note = clampNote(owner, max, clamped);
    if (note) errors.push(note);
    return clamped.nodes;
  };

  for (const child of el.children) {
    if (child.type === "text") {
      if (child.value.trim() !== "") errors.push("<sequence> ignores bare text; put it in a <msg>");
      continue;
    }
    const role = stmlTagRole(child.tag);
    if (role === "sequence-actor") {
      if (actors.length >= MAX_SEQUENCE_ACTORS) {
        errors.push(`<sequence> holds at most ${MAX_SEQUENCE_ACTORS} actors; the rest are dropped`);
        continue;
      }
      const id = child.attrs.id?.trim() || freeId("actor", actors.length + 1, written);
      if (!ID_PATTERN.test(id)) {
        errors.push(
          `<actor id="${clampText(id, 20).text}"> has an unusable id; use letters, digits, - _ . :`,
        );
        continue;
      }
      if (index.has(id)) {
        errors.push(`<actor id="${id}"> appears twice; the second is dropped`);
        continue;
      }
      index.set(id, actors.length);
      const label = child.attrs.label;
      actors.push({
        id,
        tone: child.attrs.tone ?? child.attrs.color,
        children: clampLabel(
          label ? [textNode(label)] : child.children,
          MAX_LABEL_CHARS,
          `<actor id="${id}">`,
        ),
      });
      continue;
    }
    if (role === "sequence-message") {
      messageElements.push(child);
      continue;
    }
    errors.push(`<sequence> ignores <${child.tag}>; it holds <actor> and <msg>`);
  }

  const messages: SequenceMessageSpec[] = [];
  for (const child of messageElements) {
    const fromId = child.attrs.from?.trim() ?? "";
    const toId = child.attrs.to?.trim() ?? "";
    const from = index.get(fromId);
    const to = index.get(toId);
    // Refs are echoed in notes, so a runaway one is cut there too.
    const name = `<msg from="${clampText(fromId, 40).text}" to="${clampText(toId, 40).text}">`;
    if (from === undefined || to === undefined) {
      errors.push(`${name} names an actor that isn't in the sequence`);
      continue;
    }
    if (messages.length >= MAX_SEQUENCE_MESSAGES) {
      errors.push(
        `<sequence> holds at most ${MAX_SEQUENCE_MESSAGES} messages; the rest are dropped`,
      );
      break;
    }
    const style = child.attrs.style ?? "";
    const label = child.attrs.label;
    messages.push({
      from,
      to,
      children: clampLabel(label ? [textNode(label)] : child.children, MAX_SHORT_LABEL_CHARS, name),
      dashed: style === "dashed" || style === "dotted" || "dashed" in child.attrs,
      tone: child.attrs.tone ?? child.attrs.color,
    });
  }

  if (actors.length === 0) errors.push("<sequence> has no <actor> children");
  return { actors, messages, errors };
}

export interface SequenceSpacing {
  /** Least space between neighbouring actor boxes. */
  gap: number;
  /** Space kept clear on each side of a message label. */
  labelPad: number;
  /** How far a self-message loop reaches right of its lifeline, before its label. */
  loopWidth: number;
}

/**
 * Lifeline centers for each actor, left to right, so neighbouring boxes keep `gap` apart and
 * every message label fits between the lifelines it joins (a self-message's label fits right
 * of its loop). Each column only ever moves right, so this is a longest path over the actors.
 */
export function placeSequence(
  actorWidths: readonly number[],
  messages: readonly { from: number; to: number; labelWidth: number }[],
  spacing: SequenceSpacing,
): { centers: number[]; width: number } {
  const count = actorWidths.length;
  const selfNeed = Array.from({ length: count }, () => 0);
  for (const message of messages) {
    if (message.from === message.to) {
      selfNeed[message.from] = Math.max(
        selfNeed[message.from]!,
        spacing.loopWidth + spacing.labelPad + message.labelWidth + spacing.labelPad,
      );
    }
  }
  const centers: number[] = [];
  for (let column = 0; column < count; column++) {
    if (column === 0) {
      centers.push(Math.ceil(actorWidths[0]! / 2));
      continue;
    }
    let at =
      centers[column - 1]! +
      Math.ceil(actorWidths[column - 1]! / 2 + actorWidths[column]! / 2) +
      spacing.gap;
    at = Math.max(at, centers[column - 1]! + selfNeed[column - 1]!);
    for (const message of messages) {
      const left = Math.min(message.from, message.to);
      const right = Math.max(message.from, message.to);
      if (right !== column || left === right) continue;
      at = Math.max(at, centers[left]! + message.labelWidth + spacing.labelPad * 2);
    }
    centers.push(at);
  }
  const last = count - 1;
  const width =
    count === 0
      ? 0
      : Math.max(
          centers[last]! + Math.ceil(actorWidths[last]! / 2),
          centers[last]! + selfNeed[last]!,
        );
  return { centers, width };
}
