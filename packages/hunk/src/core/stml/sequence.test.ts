import { describe, expect, test } from "bun:test";
import { parseStml, type StmlElement } from "./parse";
import { placeSequence, readSequence } from "./sequence";

const elementOf = (markup: string) => parseStml(markup).nodes[0] as StmlElement;

describe("readSequence", () => {
  test("reads actors and messages, including self-messages and label attributes", () => {
    const spec = readSequence(
      elementOf(
        '<sequence><actor id="a">A</actor><actor id="b" label="Bee"/><msg from="a" to="b">go</msg><msg from="b" to="b" label="think"/><msg from="b" to="a" style="dashed">ok</msg></sequence>',
      ),
    );
    expect(spec.errors).toEqual([]);
    expect(spec.actors.map((actor) => actor.id)).toEqual(["a", "b"]);
    expect(spec.messages.map((message) => [message.from, message.to, message.dashed])).toEqual([
      [0, 1, false],
      [1, 1, false],
      [1, 0, true],
    ]);
  });

  test("drops messages to unknown actors and says why", () => {
    const spec = readSequence(
      elementOf('<sequence><actor id="a">A</actor><msg from="a" to="z">lost</msg>stray</sequence>'),
    );
    expect(spec.messages).toHaveLength(0);
    expect(spec.errors.join("\n")).toContain("isn't in the sequence");
    expect(spec.errors.join("\n")).toContain("bare text");
  });
});

describe("placeSequence", () => {
  const spacing = { gap: 2, labelPad: 2, loopWidth: 4 };

  test("keeps neighbouring actor boxes apart", () => {
    const { centers } = placeSequence([10, 10, 10], [], spacing);
    expect(centers).toEqual([5, 17, 29]);
  });

  test("spreads columns so a long label fits between the lifelines it joins", () => {
    const { centers } = placeSequence([6, 6, 6], [{ from: 0, to: 2, labelWidth: 40 }], spacing);
    expect(centers[2]! - centers[0]!).toBeGreaterThanOrEqual(44);
    expect(centers[1]! - centers[0]!).toBe(8);
  });

  test("leaves room right of a lifeline for a self-message", () => {
    const { centers, width } = placeSequence(
      [6, 6],
      [
        { from: 0, to: 0, labelWidth: 10 },
        { from: 1, to: 1, labelWidth: 10 },
      ],
      spacing,
    );
    expect(centers[1]! - centers[0]!).toBeGreaterThanOrEqual(18);
    expect(width - centers[1]!).toBeGreaterThanOrEqual(18);
  });
});

describe("readSequence edge cases", () => {
  const sequenceOf = (markup: string) => parseStml(markup).nodes[0] as StmlElement;

  test("a generated actor id never takes one written later", () => {
    const spec = readSequence(
      sequenceOf('<sequence><actor>Web</actor><actor id="actor-1">API</actor></sequence>'),
    );
    expect(spec.errors).toEqual([]);
    expect(spec.actors.map((actor) => actor.id)).toEqual(["actor-2", "actor-1"]);
  });

  test("cuts a runaway message label", () => {
    const spec = readSequence(
      sequenceOf(
        `<sequence><actor id="a">A</actor><msg from="a" to="a">${"m".repeat(9000)}</msg></sequence>`,
      ),
    );
    const label = spec.messages[0]!.children[0] as { value: string };
    expect(label.value.length).toBeLessThanOrEqual(60);
    expect(spec.errors.join("\n")).toContain("cut short");
  });
});
