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

  test("a change named like an Object property is unknown, not a crash", () => {
    for (const change of ["constructor", "__proto__", "toString"]) {
      const spec = readCallstack(
        elementOf(`<callstack><frame change="${change}">x</frame></callstack>`),
      );
      expect(spec.frames[0]!.change).toBeUndefined();
      expect(spec.errors.join("\n")).toContain("not added, removed, or changed");
    }
  });

  test("cuts a runaway label and location", () => {
    const spec = readCallstack(
      elementOf(
        `<callstack><frame at="${"a".repeat(5000)}">${"x".repeat(5000)}</frame></callstack>`,
      ),
    );
    const frame = spec.frames[0]!;
    expect(frame.at!.length).toBeLessThanOrEqual(120);
    expect((frame.children[0] as { value: string }).value.length).toBeLessThanOrEqual(120);
    expect(spec.errors.join("\n")).toContain("cut short");
  });

  test("indentation between pretty-printed frames is not part of the label", () => {
    const children = Array.from({ length: 20 }, (_, i) => `\n    <frame>child${i}</frame>`).join(
      "",
    );
    const spec = readCallstack(
      elementOf(`<callstack><frame>Parent#call${children}\n  </frame></callstack>`),
    );
    expect(spec.errors).toEqual([]);
    const label = spec.frames[0]!.children;
    expect(label).toHaveLength(1);
    expect((label[0] as { value: string }).value.trim()).toBe("Parent#call");
  });
});
