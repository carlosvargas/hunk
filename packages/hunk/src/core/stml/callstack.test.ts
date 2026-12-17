import { describe, expect, test } from "bun:test";
import { parseStml, type StmlElement } from "./parse";
import { readCallstack } from "./callstack";

const elementOf = (markup: string) => parseStml(markup).nodes[0] as StmlElement;

describe("readCallstack", () => {
  test("reads nested frames with their change and location", () => {
    const spec = readCallstack(
      elementOf(
        '<callstack><frame at="a.rb:1">outer<frame change="added">inner</frame><frame change="-">gone</frame></frame></callstack>',
      ),
    );
    expect(spec.errors).toEqual([]);
    expect(spec.frames).toHaveLength(1);
    const outer = spec.frames[0]!;
    expect(outer.at).toBe("a.rb:1");
    expect(outer.children).toEqual([{ type: "text", value: "outer" }]);
    expect(outer.frames.map((frame) => frame.change)).toEqual(["added", "removed"]);
  });

  test("notes an unknown change and stray content", () => {
    const spec = readCallstack(
      elementOf('<callstack>loose<frame change="maybe">x</frame></callstack>'),
    );
    expect(spec.frames[0]!.change).toBeUndefined();
    expect(spec.errors.join("\n")).toContain("not added, removed, or changed");
    expect(spec.errors.join("\n")).toContain("only <frame>s");
  });
});
