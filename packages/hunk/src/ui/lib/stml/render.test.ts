import { describe, expect, test } from "bun:test";
import { resolveTheme } from "../../themes";
import { renderStmlToAnsi, renderStmlToText } from "./render";

describe("renderStmlToText", () => {
  test("renders markup to plain rows without trailing whitespace", () => {
    const { lines, errors } = renderStmlToText("<box border>hi</box>", 12);
    expect(errors).toEqual([]);
    expect(lines).toEqual([`┌${"─".repeat(10)}┐`, "│hi        │", `└${"─".repeat(10)}┘`]);
  });

  test("surfaces render notes for degraded markup", () => {
    const { errors } = renderStmlToText("<wat>x</wat>", 40);
    expect(errors.some((error) => error.includes("unknown tag"))).toBe(true);
  });
});

describe("renderStmlToAnsi", () => {
  const theme = resolveTheme("github-dark-default", null);

  test("emits truecolor SGR sequences for styled spans", () => {
    const { lines } = renderStmlToAnsi('<c fg="success">ok</c>', 20, theme);
    expect(lines[0]).toMatch(/\x1b\[38;2;\d+;\d+;\d+mok\x1b\[0m/);
  });

  test("emits attribute codes for bold text", () => {
    const { lines } = renderStmlToAnsi("<b>bold</b>", 20, theme);
    expect(lines[0]).toContain("\x1b[1m");
  });

  test("leaves plain spans free of escape codes", () => {
    const { lines } = renderStmlToAnsi("plain", 20, theme);
    expect(lines[0]).toBe("plain");
  });
});

describe("diagrams", () => {
  test("draws boxes and an arrow between them", () => {
    const { lines, errors } = renderStmlToText(
      '<diagram><node id="a">Alpha</node><node id="b">Beta</node><edge from="a" to="b" label="go"/></diagram>',
      40,
    );
    expect(errors).toEqual([]);
    const text = lines.join("\n");
    expect(text).toContain("│ Alpha │");
    expect(text).toContain("│ Beta │");
    expect(text).toContain("▼");
    expect(text).toContain("go");
  });

  test("clips a diagram wider than the note and says so", () => {
    const wide = Array.from(
      { length: 6 },
      (_, i) => `<node id="n${i}">node number ${i}</node>`,
    ).join("");
    const edges = Array.from({ length: 5 }, (_, i) => `<edge from="n0" to="n${i + 1}"/>`).join("");
    const { lines, errors } = renderStmlToText(`<diagram>${wide}${edges}</diagram>`, 30);
    expect(errors.some((error) => error.includes("clipped"))).toBe(true);
    expect(Math.max(...lines.map((line) => line.length))).toBeLessThanOrEqual(30);
  });
});

describe("groups, sequences, and call stacks", () => {
  test("frames a group with its label and draws an entity's fields", () => {
    const { lines, errors } = renderStmlToText(
      '<diagram><group label="Data"><node id="a">Repo</node><entity id="t" label="orders"><field key="pk">id</field></entity></group><edge from="a" to="t.id"/></diagram>',
      56,
    );
    expect(errors).toEqual([]);
    const text = lines.join("\n");
    expect(text).toContain("Data");
    expect(text).toContain("┆");
    expect(text).toContain("│ orders │");
    expect(text).toContain("◆ id");
  });

  test("draws a sequence's lifelines, arrows, and self-message", () => {
    const { lines, errors } = renderStmlToText(
      '<sequence><actor id="a">Web</actor><actor id="b">API</actor><msg from="a" to="b">GET</msg><msg from="b" to="b">check</msg><msg from="b" to="a" style="dashed">200</msg></sequence>',
      56,
    );
    expect(errors).toEqual([]);
    const text = lines.join("\n");
    expect(text).toContain("│ Web │");
    expect(text).toContain("►");
    expect(text).toContain("◄┄");
    expect(text).toContain("╮ check");
  });

  test("indents a call stack with connectors and change markers", () => {
    const { lines, errors } = renderStmlToText(
      '<callstack><frame at="a.rb:1">outer<frame change="added">inner</frame><frame change="removed">gone</frame></frame></callstack>',
      56,
    );
    expect(errors).toEqual([]);
    expect(lines).toEqual(["  outer  a.rb:1", "├─ + inner", "└─ − gone"]);
  });

  test("reports a sequence child used on its own", () => {
    const { errors } = renderStmlToText('<msg from="a" to="b">x</msg>', 40);
    expect(errors.join("\n")).toContain("belongs inside a <sequence>");
  });
});
