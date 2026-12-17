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

const CHANGES: Readonly<Record<string, CallstackChange>> = {
  added: "added",
  add: "added",
  new: "added",
  "+": "added",
  removed: "removed",
  remove: "removed",
  deleted: "removed",
  "-": "removed",
  changed: "changed",
  change: "changed",
  modified: "changed",
  "~": "changed",
};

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
      const change = rawChange === undefined ? undefined : CHANGES[rawChange];
      if (rawChange !== undefined && change === undefined) {
        errors.push(`<frame change="${rawChange}"> is not added, removed, or changed`);
      }
      const label = child.children.filter(
        (node) => node.type === "text" || stmlTagRole(node.tag) !== "callstack-frame",
      );
      frames.push({
        children: label,
        at: child.attrs.at?.trim() || undefined,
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
