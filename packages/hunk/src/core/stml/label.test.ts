import { describe, expect, test } from "bun:test";
import { clampInline, clampText, withoutLayoutWhitespace } from "./label";
import { decodeStmlEntities, parseStml, type StmlNode } from "./parse";

describe("clampText", () => {
  test("keeps short text and cuts long text to the cap, ellipsis included", () => {
    expect(clampText("short", 10)).toEqual({ text: "short", clipped: false });
    expect(clampText("abcdefghijkl", 5)).toEqual({ text: "abcd…", clipped: true });
  });

  test("never splits a surrogate pair or a joined emoji", () => {
    expect(clampText("😀😀😀", 2).text).toBe("😀…");
    expect(clampText("ab👨‍👩‍👧cd", 4).text).toBe("ab👨‍👩‍👧…");
  });

  test("collapses whitespace runs, so an echoed value stays on one line", () => {
    expect(clampText("a\n\n  b", 10)).toEqual({ text: "a b", clipped: false });
  });
});

describe("clampInline", () => {
  test("returns short markup unchanged", () => {
    const { nodes } = parseStml("<b>ok</b> fine");
    expect(clampInline(nodes, 40)).toEqual({ nodes, clipped: false, tooManyTags: false });
  });

  test("cuts across elements and keeps their styling", () => {
    const { nodes } = parseStml("<b>abcdef</b>ghijkl");
    const clamped = clampInline(nodes, 5);
    expect(clamped.clipped).toBe(true);
    expect(clamped.nodes).toEqual([
      { type: "element", tag: "b", attrs: {}, children: [{ type: "text", value: "abcd…" }] },
    ]);
  });

  test("counts an entity as the one character it shows, and never cuts inside it", () => {
    expect(clampInline([{ type: "text", value: "abcd&amp;" }], 5).clipped).toBe(false);
    const clamped = clampInline([{ type: "text", value: "ab &amp; cd" }], 6);
    expect(clamped.nodes).toEqual([{ type: "text", value: "ab &amp;…" }]);
  });

  test("caps elements too, so empty tags cannot pile up unbounded", () => {
    const clamped = clampInline(parseStml("<b></b>".repeat(500)).nodes, 10);
    expect(clamped.tooManyTags).toBe(true);
    expect(clamped.nodes.length).toBeLessThanOrEqual(41);
  });

  test("counts a whitespace run once, as it shows", () => {
    const clamped = clampInline([{ type: "text", value: `a${" \n ".repeat(200)}b` }], 5);
    expect(clamped.clipped).toBe(false);
  });

  test("keeps a literal ampersand when cutting near it", () => {
    const clamped = clampInline([{ type: "text", value: `R&D ${"x".repeat(200)}` }], 20);
    expect((clamped.nodes[0] as { value: string }).value).toBe(`R&D ${"x".repeat(15)}…`);
  });

  test("does not charge the indentation a renderer trims", () => {
    const nodes = parseStml(`\n  <b>${"y".repeat(120)}</b>\n`).nodes;
    expect(clampInline(nodes, 120).clipped).toBe(false);
  });

  test("charges a badge's padding", () => {
    expect(clampInline(parseStml("<badge>x</badge>".repeat(50)).nodes, 120).clipped).toBe(true);
  });

  test("an unknown entity counts as the characters it shows, so it can't slip past the cap", () => {
    const clamped = clampInline([{ type: "text", value: `&${"a".repeat(57_000)};` }], 120);
    expect(clamped.clipped).toBe(true);
    expect((clamped.nodes[0] as { value: string }).value.length).toBeLessThanOrEqual(120);
  });

  test("a cut label is never longer than the cap, ellipsis included, nor ends in a space", () => {
    const shown = (nodes: StmlNode[]): string =>
      nodes
        .map((node) =>
          node.type === "text" ? decodeStmlEntities(node.value) : shown(node.children),
        )
        .join("");
    for (const [markup, max] of [
      ["abcde fgh", 5],
      ["<b>12345</b>6789", 5],
      ["xxxxxxxxxx AT&amp;T rocks", 15],
      ["abcd efgh", 6],
      ["&amp;  <b> y </b><b> y </b>", 2],
      [`ab${"<b></b>".repeat(9)}`, 2],
    ] as const) {
      const clamped = clampInline(parseStml(markup).nodes, max);
      const text = shown(clamped.nodes);
      expect(clamped.clipped).toBe(true);
      expect(Array.from(text).length).toBeLessThanOrEqual(max);
      expect(text).not.toMatch(/\s…$/);
    }
  });

  test("a cut right after a break doesn't leave the ellipsis on a line of its own", () => {
    const clamped = clampInline(parseStml("abcd<br/>efgh").nodes, 5);
    expect(clamped.nodes).toEqual([{ type: "text", value: "abcd…" }]);
  });
});

describe("withoutLayoutWhitespace", () => {
  const isField = (node: StmlNode) => node.type === "element" && node.tag === "field";

  test("keeps one space between the words a removed child separated", () => {
    const { nodes } = parseStml("<b>Orders</b> <field>id</field> <i>table</i>");
    const kept = withoutLayoutWhitespace(nodes, isField);
    expect(kept.map((node) => (node.type === "text" ? node.value : node.tag))).toEqual([
      "b",
      " ",
      "i",
    ]);
  });

  test("drops the layout whitespace at either end", () => {
    const { nodes } = parseStml("\n  <field>a</field>\n  title\n  <field>b</field>\n");
    const kept = withoutLayoutWhitespace(nodes, isField);
    expect(kept).toHaveLength(1);
    expect((kept[0] as { value: string }).value.trim()).toBe("title");
  });
});
