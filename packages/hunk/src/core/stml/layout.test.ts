import { describe, expect, test } from "bun:test";
import { measureTextWidth, textClusters } from "../../lib/text";
import { layoutStml, layoutStmlCached, type StmlLine } from "./layout";

function lineText(line: StmlLine): string {
  return line.spans.map((span) => span.text).join("");
}

function frameText(lines: StmlLine[]): string[] {
  return lines.map(lineText);
}

describe("layoutStml", () => {
  test("wraps plain text to the given width", () => {
    const { lines, errors } = layoutStml("one two three four five", 10);
    expect(errors).toHaveLength(0);
    expect(frameText(lines)).toEqual(["one two", "three four", "five"]);
  });

  test("is deterministic: same input, same lines", () => {
    const markup = '<card title="t"><list><item>alpha beta</item></list></card>';
    const a = layoutStml(markup, 30);
    const b = layoutStml(markup, 30);
    expect(a).toEqual(b);
  });

  test("carries inline styles through wrapping", () => {
    const { lines } = layoutStml("<b>bold and long words here</b>", 12);
    expect(lines.length).toBeGreaterThan(1);
    for (const line of lines) {
      for (const span of line.spans) {
        expect(span.bold).toBe(true);
      }
    }
  });

  test("flows the color tags inline and keeps their styling attributes", () => {
    for (const tag of ["c", "color", "span"]) {
      const markup = `one <${tag} fg="success">two</${tag}> three`;
      const { lines, errors } = layoutStml(markup, 20);
      expect(errors).toEqual([]);
      expect(frameText(lines)).toEqual(["one two three"]);
      expect(lines[0]!.spans.find((span) => span.text === "two")?.fg).toBe("success");
      // Note heights are measured before mount, so a repeat must match exactly.
      expect(layoutStml(markup, 20)).toEqual({ lines, errors });
    }
  });

  test("treats an inline color tag inside <row> as loose text, not a column", () => {
    const { lines } = layoutStml('<row><c fg="accent">label</c><box border>a</box></row>', 20);
    const rows = frameText(lines);
    expect(rows[0]).toBe("label");
    expect(rows[1]).toBe(`┌${"─".repeat(18)}┐`);
  });

  test("decodes entities in flowing text", () => {
    const { lines } = layoutStml("<text>a &rarr; b &amp; c</text>", 30);
    expect(lineText(lines[0]!)).toBe("a → b & c");
  });

  test("honors explicit <br> line breaks", () => {
    const { lines } = layoutStml("first<br>second", 40);
    expect(frameText(lines)).toEqual(["first", "second"]);
  });

  test("renders a bordered card with a title, filling the exact width", () => {
    const { lines } = layoutStml('<card title="Plan">hi</card>', 20);
    const rows = frameText(lines);
    expect(rows[0]).toContain("╭─ Plan ");
    expect(rows[rows.length - 1]).toBe(`╰${"─".repeat(18)}╯`);
    for (const row of rows) {
      expect(row.length).toBe(20);
    }
    // card = top border + padding row + content + padding row + bottom border
    expect(rows).toHaveLength(5);
  });

  test("box without border attribute stays frameless", () => {
    const { lines } = layoutStml("<box>hi</box>", 20);
    expect(frameText(lines)).toEqual(["hi" + " ".repeat(18)]);
  });

  test("double border style uses double glyphs", () => {
    const { lines } = layoutStml('<box border border-style="double">x</box>', 10);
    expect(lineText(lines[0]!)).toBe(`╔${"═".repeat(8)}╗`);
  });

  test("lays out row columns side by side with a gap", () => {
    const { lines } = layoutStml("<row><box border>aa</box><box border>bb</box></row>", 21);
    const rows = frameText(lines);
    expect(rows[0]).toBe(`┌${"─".repeat(8)}┐ ┌${"─".repeat(8)}┐`);
    expect(rows[1]).toContain("│aa");
    expect(rows[1]).toContain("│bb");
  });

  test("row honors fixed column widths", () => {
    const { lines } = layoutStml(
      '<row gap="1"><box border width="6">a</box><box border>b</box></row>',
      20,
    );
    const top = lineText(lines[0]!);
    expect(top.startsWith(`┌${"─".repeat(4)}┐ ┌`)).toBe(true);
    expect(top.length).toBe(20);
  });

  test("degrades a too-narrow row to stacked blocks with a note", () => {
    const { lines, errors } = layoutStml("<row>" + "<box border>x</box>".repeat(6) + "</row>", 9);
    expect(errors.some((error) => error.includes("too narrow"))).toBe(true);
    expect(lines.length).toBeGreaterThan(6);
  });

  test("renders ordered and unordered lists with hanging indents", () => {
    const { lines } = layoutStml(
      "<ol><item>first item that wraps around</item><item>second</item></ol>",
      16,
    );
    const rows = frameText(lines);
    expect(rows[0]!.startsWith("1. first")).toBe(true);
    expect(rows[1]!.startsWith("   ")).toBe(true);
    expect(rows[rows.length - 1]!.startsWith("2. second")).toBe(true);
  });

  test("keeps code blocks verbatim, clipped instead of wrapped", () => {
    const markup = `<code>
      const value = 1;
      const aVeryLongLineThatShouldClipInsteadOfWrappingAnywhereAtAll = true;
    </code>`;
    const { lines } = layoutStml(markup, 24);
    const rows = frameText(lines);
    expect(rows[1]).toContain("const value = 1;");
    // 2 border rows + 2 code lines, no soft wrap
    expect(rows).toHaveLength(4);
    for (const row of rows) {
      expect(row.length).toBeLessThanOrEqual(24);
    }
  });

  test("hr fills the width", () => {
    const { lines } = layoutStml("<hr>", 12);
    expect(lineText(lines[0]!)).toBe("─".repeat(12));
  });

  test("headings are bold and h1 is underlined", () => {
    const { lines } = layoutStml("<h1>Title</h1><h2>Sub</h2>", 20);
    expect(lines[0]!.spans[0]).toMatchObject({ bold: true, underline: true, fg: "heading" });
    expect(lines[1]!.spans[0]).toMatchObject({ bold: true, fg: "heading" });
  });

  test("badges pad their label and default to accent background", () => {
    const { lines } = layoutStml("<badge>OK</badge>", 20);
    const spans = lines[0]!.spans;
    expect(lineText(lines[0]!)).toBe(" OK ");
    expect(spans.every((span) => span.bg === "accent")).toBe(true);
  });

  test("unknown tags degrade to their children plus an error note", () => {
    const { lines, errors } = layoutStml("<wat>content</wat>", 20);
    expect(frameText(lines)).toEqual(["content"]);
    expect(errors.some((error) => error.includes("unknown tag"))).toBe(true);
  });

  test("returns no lines below the minimum width", () => {
    const { lines, errors } = layoutStml("hello", 3);
    expect(lines).toHaveLength(0);
    expect(errors.length).toBeGreaterThan(0);
  });

  test("spacer emits blank rows", () => {
    const { lines } = layoutStml('a<spacer size="2"/>b', 10);
    expect(frameText(lines)).toEqual(["a", "", "", "b"]);
  });

  test("hard-slices a single word wider than the line", () => {
    const { lines } = layoutStml("abcdefghijklmnop", 8);
    expect(frameText(lines)).toEqual(["abcdefgh", "ijklmnop"]);
  });

  test("bg fills padded box rows", () => {
    const { lines } = layoutStml('<box bg="subtle" padding="1">x</box>', 12);
    for (const line of lines) {
      expect(lineText(line).length).toBe(12);
      for (const span of line.spans) {
        expect(span.bg).toBe("subtle");
      }
    }
  });

  test("cached layout returns stable results", () => {
    const markup = "<text>cache me</text>";
    expect(layoutStmlCached(markup, 20)).toBe(layoutStmlCached(markup, 20));
    expect(layoutStmlCached(markup, 20)).not.toBe(layoutStmlCached(markup, 24));
  });
});

/** The terminal column each glyph of a line starts at, wide characters taking two. */
function glyphColumns(line: StmlLine): { glyph: string; column: number }[] {
  const glyphs: { glyph: string; column: number }[] = [];
  let column = 0;
  for (const glyph of textClusters(lineText(line))) {
    glyphs.push({ glyph, column });
    column += measureTextWidth(glyph);
  }
  return glyphs;
}

describe("layoutStml figures: regressions", () => {
  test("boxes with wide and combining characters keep their borders aligned", () => {
    const { lines, errors } = layoutStml(
      '<diagram><node id="a">中文标签</node><node id="b">é 👩‍💻 x</node><edge from="a" to="b" label="标签"/></diagram>',
      40,
    );
    expect(errors).toEqual([]);
    // Every box row's right border sits in the column of the corner above it.
    const corners = lines.flatMap((line, row) =>
      glyphColumns(line)
        .filter(({ glyph }) => glyph === "╮")
        .map(({ column }) => ({ row, column })),
    );
    expect(corners).toHaveLength(2);
    for (const { row, column } of corners) {
      const below = glyphColumns(lines[row + 1]!).find((glyph) => glyph.column === column);
      expect(below?.glyph).toBe("│");
    }
  });

  test("a runaway edge label stays cheap and is cut, not drawn 57,000 cells wide", () => {
    const markup = `<diagram><node id="a">${"a<br/>".repeat(990)}</node><node id="b">b</node><edge from="a" to="b" label="${"y".repeat(57_000)}"/></diagram>`;
    const started = performance.now();
    const { lines, errors } = layoutStml(markup, 56);
    expect(performance.now() - started).toBeLessThan(500);
    expect(Math.max(...lines.map((line) => measureTextWidth(lineText(line))))).toBeLessThanOrEqual(
      56,
    );
    expect(errors.join("\n")).toContain("cut short");
  });

  test("a figure written inside a paragraph or heading is drawn as a figure", () => {
    const { lines, errors } = layoutStml(
      '<p>Before <diagram><node id="a">A</node></diagram> after</p>',
      30,
    );
    expect(errors).toEqual([]);
    expect(frameText(lines).map((line) => line.trim())).toEqual([
      "Before",
      "╭───╮",
      "│ A │",
      "╰───╯",
      "after",
    ]);
  });

  test("a figure buried in inline text is lifted out and drawn as a figure", () => {
    const { lines, errors } = layoutStml(
      '<p><b>see <diagram><node id="a">A</node></diagram> here</b></p>',
      30,
    );
    expect(errors).toEqual([]);
    expect(frameText(lines).map((line) => line.trim())).toEqual([
      "see",
      "╭───╮",
      "│ A │",
      "╰───╯",
      "here",
    ]);
    expect(lines[0]!.spans.find((span) => span.text.includes("see"))?.bold).toBe(true);
  });

  test("a call stack deeper than the note is wide says it clipped", () => {
    const deep =
      "<callstack>" + "<frame>abcdefghijkl ".repeat(12) + "</frame>".repeat(12) + "</callstack>";
    const { lines, errors } = layoutStml(deep, 20);
    expect(errors.join("\n")).toContain("frames are clipped");
    expect(Math.max(...lines.map((line) => measureTextWidth(lineText(line))))).toBeLessThanOrEqual(
      20,
    );
  });

  test("an entity field wider than the note says it clipped, and a break reads as a space", () => {
    const { lines, errors } = layoutStml(
      `<diagram><entity id="t"><field>a<br/>b</field><field>${"w".repeat(40)}</field></entity></diagram>`,
      20,
    );
    expect(errors.join("\n")).toContain('field of <entity id="t"> is wider than the note');
    expect(frameText(lines).some((line) => line.includes("│ a b"))).toBe(true);
  });

  test("a repeated note is reported once", () => {
    const { errors } = layoutStml(
      '<diagram><node id="a">a</node><edge from="a" to="x"/><edge from="a" to="x"/></diagram>',
      40,
    );
    expect(errors.filter((error) => error.includes('to="x"'))).toHaveLength(1);
  });
});

describe("layoutStml figures: round-two regressions", () => {
  test("a figure lifted out of a heading keeps the note's style, not the heading's", () => {
    const { lines } = layoutStml('<h2>Flow <diagram><node id="a">A</node></diagram></h2>', 30);
    const label = lines.flatMap((line) => line.spans).find((span) => span.text === "A");
    expect(label?.bold).toBeFalsy();
  });
});

describe("layoutStml figures: round-five regressions", () => {
  test("a figure inside inline markup outside a paragraph is drawn as a figure", () => {
    for (const markup of [
      '<b><diagram><node id="a">A</node></diagram></b>',
      '<list><item><b>see <diagram><node id="a">A</node></diagram> after</b></item></list>',
    ]) {
      const { lines, errors } = layoutStml(markup, 30);
      expect(errors).toEqual([]);
      expect(frameText(lines).some((line) => line.includes("│ A │"))).toBe(true);
    }
    // In a list the lifted figure stays inside its item: one bullet, then the item's text.
    const { lines } = layoutStml(
      '<list><item><b>see <diagram><node id="a">A</node></diagram> after</b></item></list>',
      30,
    );
    expect(frameText(lines).filter((line) => line.includes("•"))).toHaveLength(1);
  });

  test("a figure or a stray diagram part in a label says it shows only as text", () => {
    const cases = [
      '<callstack><frame>see <diagram><node id="x">inner</node></diagram></frame></callstack>',
      '<diagram><node id="a">A <edge from="a" to="b"/></node><node id="b">B</node></diagram>',
      '<sequence><actor id="a"><list><item>A</item></list></actor></sequence>',
    ];
    for (const markup of cases) {
      expect(layoutStml(markup, 40).errors.join("\n")).toContain("shows only its text there");
    }
    // Code in a label is still just text.
    const { errors } = layoutStml(
      '<diagram><node id="a"><code>fetch()</code></node></diagram>',
      40,
    );
    expect(errors).toEqual([]);
  });

  test("a field of only spaces or breaks shows its id", () => {
    const { lines } = layoutStml(
      '<diagram><entity id="t">T<field id="owner"> <br/> </field></entity></diagram>',
      30,
    );
    expect(frameText(lines).some((line) => line.includes("owner"))).toBe(true);
  });

  test("a grapheme wider than two cells keeps box borders aligned", () => {
    const { lines } = layoutStml(
      '<diagram><node id="a">ᄀᄀᄀ x</node><node id="b">b</node><edge from="a" to="b" label="ᄀᄀᄀ"/></diagram>',
      40,
    );
    const corners = lines.flatMap((line, row) =>
      glyphColumns(line)
        .filter(({ glyph }) => glyph === "╮")
        .map(({ column }) => ({ row, column })),
    );
    expect(corners).toHaveLength(2);
    for (const { row, column } of corners) {
      const below = glyphColumns(lines[row + 1]!).find((glyph) => glyph.column === column);
      expect(below?.glyph).toBe("│");
    }
  });

  test("a box with more arrows than columns is widened, so no two arrows share a column", () => {
    const { lines } = layoutStml(
      '<diagram><node id="a">A</node><node id="b">B</node><node id="c">C</node><node id="d">D</node>' +
        '<edge from="a" to="d"/><edge from="b" to="d"/><edge from="c" to="d"/></diagram>',
      60,
    );
    const heads = frameText(lines).find((line) => line.includes("▼"))!;
    expect(heads.match(/▼/g)).toHaveLength(3);
  });
});

describe("layoutStml figures: round-five risks", () => {
  test("a message wider than the note ends in an ellipsis and says it was cut", () => {
    const { lines, errors } = layoutStml(
      `<sequence><actor id="a">A</actor><actor id="b">B</actor><msg from="a" to="b">${"word ".repeat(20)}</msg></sequence>`,
      30,
    );
    expect(errors).toContain("a <msg> label is wider than the note; cut short");
    expect(frameText(lines).some((line) => line.includes("…"))).toBe(true);
  });

  test("closing a tag that never holds anything is not noted", () => {
    const { errors } = layoutStml(
      '<diagram><node id="a">A</node><node id="b">B</node><edge from="a" to="b"></edge></diagram>',
      30,
    );
    expect(errors).toEqual([]);
  });
});

describe("layoutStml figures: round-six regressions", () => {
  test("a line cut inside a wide character doesn't fill the gap with later text", () => {
    const { lines } = layoutStml(
      '<diagram><node id="a">aaaaaaaaaaaa</node><node id="b">漢字</node></diagram>',
      23,
    );
    // The clipped box keeps no right border inside the note.
    expect(frameText(lines)[1]).not.toMatch(/漢.*│$/);
    const message = layoutStml(
      '<sequence><actor id="a">A</actor><actor id="b">B</actor><msg from="a" to="b">aaaaaa<b>漢</b>bbbb</msg></sequence>',
      16,
    );
    expect(frameText(message.lines).some((line) => line.includes("aaaaaab"))).toBe(false);
  });

  test("an entity field whose name can't be an edge target still shows", () => {
    const { lines, errors } = layoutStml(
      '<diagram><entity id="logs"><field key="pk">@timestamp</field><field>email?</field><field>level</field></entity><node id="x">x</node><edge from="x" to="logs.level"/></diagram>',
      50,
    );
    expect(errors).toEqual([]);
    const text = frameText(lines).join("\n");
    expect(text).toContain("@timestamp");
    expect(text).toContain("email?");
  });

  test("a label of only zero-width characters shows its id", () => {
    const { lines } = layoutStml('<diagram><node id="ghost">&#8203;</node></diagram>', 30);
    expect(frameText(lines).some((line) => line.includes("ghost"))).toBe(true);
  });

  test("breaks at either end of a label draw no blank line", () => {
    const { lines } = layoutStml('<diagram><node id="a"><br/>A<br/></node></diagram>', 30);
    expect(frameText(lines).map((line) => line.trim())).toEqual(["╭───╮", "│ A │", "╰───╯"]);
  });

  test("a stray </br> is still noted; text inside an <edge> points to label=", () => {
    expect(layoutStml("a</br>", 30).errors.join("\n")).toContain("stray closing tag </br>");
    const { errors } = layoutStml(
      '<diagram><node id="a">A</node><node id="b">B</node><edge from="a" to="b">calls</edge></diagram>',
      30,
    );
    expect(errors.join("\n")).toContain('label="…"');
  });
});

describe("layoutStml figures: round-seven regressions", () => {
  const figure =
    '<diagram><node id="A">Alpha</node><node id="B">Beta</node><edge from="A" to="B"/></diagram>';

  test("a span starting with a zero-width character doesn't end the line", () => {
    for (const [markup, shown] of [
      [
        "<callstack><frame><b>&#8203;x</b> handle <i>request</i> now</frame></callstack>",
        "x handle request now",
      ],
      ["<callstack><frame>a<i>&#x200F;b</i> c d</frame></callstack>", "ab c d"],
    ] as const) {
      expect(frameText(layoutStml(markup, 60).lines).join("\n")).toContain(shown);
    }
  });

  test("a figure inside a block inside inline text says it was drawn as text", () => {
    const { errors } = layoutStml(`<b><ul><li>${figure}</li></ul></b>`, 50);
    expect(errors.join("\n")).toContain("drawn as text");
  });

  test("figures wrapped in inline markup in a row sit side by side", () => {
    const { lines, errors } = layoutStml(`<row><b>${figure}</b><b>${figure}</b></row>`, 60);
    expect(errors).toEqual([]);
    expect(frameText(lines).some((line) => (line.match(/Alpha/g) ?? []).length === 2)).toBe(true);
  });

  test("invisible field rows are dropped; an arrow to an unnamed field says why", () => {
    const { lines, errors } = layoutStml(
      '<diagram><entity id="e"><field>&#8203;</field><field>&nbsp;</field><field>id</field></entity><node id="a">a</node><edge from="a" to="e.email?"/></diagram>',
      40,
    );
    expect(frameText(lines).filter((line) => /^\s*│\s+│\s*$/.test(line))).toEqual([]);
    expect(errors).toContain('a field of <entity id="e"> is empty; dropped');
    expect(errors.join("\n")).toContain("has no id for; check the name");
  });
});

describe("layoutStml figures: round-eight regressions", () => {
  const figure = '<diagram><node id="A">Alpha</node></diagram>';

  test("pretty-printed space around figures in a row is not bare text", () => {
    const { errors } = layoutStml(`<row><b>\n  ${figure}\n</b><b> ${figure}</b></row>`, 40);
    expect(errors).toEqual([]);
  });

  test("a row too narrow for its columns still draws its loose text", () => {
    const { lines } = layoutStml(
      `<row gap="40"><b>caption ${figure}</b><b>${figure}</b></row>`,
      40,
    );
    expect(frameText(lines)[0]).toContain("caption");
  });

  test("field rows of only marks, selectors, or fillers are dropped", () => {
    const { errors } = layoutStml(
      '<diagram><entity id="e"><field>&#xFE0F;</field><field>&#x301;</field><field>&#x3164;</field><field>id</field></entity></diagram>',
      40,
    );
    expect(errors).toEqual(['a field of <entity id="e"> is empty; dropped']);
  });

  test("an edge with both ends unresolved says why for each", () => {
    const { errors } = layoutStml(
      '<diagram><entity id="e"><field>email</field></entity><edge from="e.emial" to="ghost"/></diagram>',
      40,
    );
    expect(errors.join("\n")).toContain("has no id for");
    expect(errors.join("\n")).toContain("names a node that isn't in the diagram");
  });
});
