// STML call stacks: nested <frame>s, outermost caller first, each optionally marked as added,
// removed, or changed by the change under review, with where it lives. Renderers draw the
// tree their own way: connectors in the terminal, a nested list in the browser.
//
//   <callstack>
//     <frame at="app/controllers/plans_controller.rb:12">PlansController#show
//       <frame change="changed">Eligibility.check
//         <frame change="added" at="app/models/offer.rb:40">Offer.for</frame>
//         <frame change="removed">LegacyOffer.for</frame>
//       </frame>
//     </frame>
//   </callstack>

import { stmlTagRole } from "../review/stml";
import {
  blockNote,
  clampInline,
  clampNote,
  clampText,
  MAX_LABEL_CHARS,
  withoutLayoutWhitespace,
} from "./label";
import type { StmlElement, StmlNode } from "./parse";

/** Most frames one call stack may hold. */
export const MAX_CALLSTACK_FRAMES = 60;
/** How deep frames may nest. */
export const MAX_CALLSTACK_DEPTH = 12;

export type CallstackChange = "added" | "removed" | "changed";

export interface CallstackFrameSpec {
  /** The frame's label: the inline STML before and between its nested frames. */
  children: StmlNode[];
  /** Where the frame lives, such as `path/to/file.rb:12`; shown, not followed. */
  at?: string;
  change?: CallstackChange;
  tone?: string;
  frames: CallstackFrameSpec[];
}

export interface CallstackSpec {
  frames: CallstackFrameSpec[];
  errors: string[];
}

// A Map, not an object: `change="constructor"` must miss, not find Object.prototype's.
const CHANGES: ReadonlyMap<string, CallstackChange> = new Map([
  ["added", "added"],
  ["add", "added"],
  ["new", "added"],
  ["+", "added"],
  ["removed", "removed"],
  ["remove", "removed"],
  ["deleted", "removed"],
  ["-", "removed"],
  ["changed", "changed"],
  ["change", "changed"],
  ["modified", "changed"],
  ["~", "changed"],
]);

/** Read a <callstack> element's nested <frame>s into a spec. */
export function readCallstack(el: StmlElement): CallstackSpec {
  const errors: string[] = [];
  let count = 0;

  const read = (children: StmlNode[], depth: number, owner: string): CallstackFrameSpec[] => {
    const frames: CallstackFrameSpec[] = [];
    for (const child of children) {
      if (child.type !== "element" || stmlTagRole(child.tag) !== "callstack-frame") {
        if (owner === "callstack" && (child.type === "element" || child.value.trim() !== "")) {
          errors.push("<callstack> holds only <frame>s; the rest is ignored");
        }
        continue;
      }
      if (count >= MAX_CALLSTACK_FRAMES) {
        errors.push(
          `<callstack> holds at most ${MAX_CALLSTACK_FRAMES} frames; the rest are dropped`,
        );
        break;
      }
      if (depth >= MAX_CALLSTACK_DEPTH) {
        errors.push(`frames nest at most ${MAX_CALLSTACK_DEPTH} deep; deeper ones are dropped`);
        continue;
      }
      count++;
      const rawChange = child.attrs.change?.trim().toLowerCase();
      const change = rawChange === undefined ? undefined : CHANGES.get(rawChange);
      if (rawChange !== undefined && change === undefined) {
        errors.push(
          `<frame change="${clampText(rawChange, 20).text}"> is not added, removed, or changed`,
        );
      }
      const text = withoutLayoutWhitespace(
        child.children,
        (node) => node.type === "element" && stmlTagRole(node.tag) === "callstack-frame",
      );
      const flat = blockNote("a <frame>", text);
      if (flat) errors.push(flat);
      const label = clampInline(text, MAX_LABEL_CHARS);
      const at = clampText(child.attrs.at?.trim() ?? "", MAX_LABEL_CHARS);
      const note =
        clampNote("a <frame>", MAX_LABEL_CHARS, label) ??
        (at.clipped
          ? `a <frame> has an at over ${MAX_LABEL_CHARS} characters; cut short`
          : undefined);
      if (note) errors.push(note);
      frames.push({
        children: label.nodes,
        at: at.text || undefined,
        change,
        tone: child.attrs.tone ?? child.attrs.color,
        frames: read(child.children, depth + 1, "frame"),
      });
    }
    return frames;
  };

  const frames = read(el.children, 0, "callstack");
  if (frames.length === 0) errors.push("<callstack> has no <frame> children");
  return { frames, errors };
}

/** The marker, color word, and meaning each change draws with. */
export const CALLSTACK_CHANGE_STYLE: Readonly<
  Record<CallstackChange, { marker: string; tone: string; title: string }>
> = {
  added: { marker: "+", tone: "success", title: "added" },
  removed: { marker: "−", tone: "danger", title: "removed" },
  changed: { marker: "~", tone: "warning", title: "changed" },
};
