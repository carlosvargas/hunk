import { describe, expect, test } from "bun:test";
import { parseStml, type StmlElement } from "./parse";
import { placeDiagram, readDiagram } from "./diagram";

const diagramOf = (markup: string) => parseStml(markup).nodes[0] as StmlElement;

describe("readDiagram", () => {
  test("reads nodes and edges, including edges that name later nodes", () => {
    const spec = readDiagram(
      diagramOf(
        '<diagram><edge from="a" to="b" label="go"/><node id="a">A</node><node id="b">B</node></diagram>',
      ),
    );
    expect(spec.errors).toEqual([]);
    expect(spec.nodes.map((node) => node.id)).toEqual(["a", "b"]);
    expect(spec.edges).toEqual([
      { from: "a", to: "b", label: "go", dashed: false, tone: undefined },
    ]);
  });

  test("drops what it can't draw and says why", () => {
    const spec = readDiagram(
      diagramOf(
        '<diagram>loose<node id="a">A</node><node id="a">again</node><edge from="a" to="z"/><edge from="a" to="a"/><box>x</box></diagram>',
      ),
    );
    expect(spec.nodes).toHaveLength(1);
    expect(spec.edges).toHaveLength(0);
    expect(spec.errors.join("\n")).toContain("bare text");
    expect(spec.errors.join("\n")).toContain("appears twice");
    expect(spec.errors.join("\n")).toContain("isn't in the diagram");
    expect(spec.errors.join("\n")).toContain("loops to itself");
    expect(spec.errors.join("\n")).toContain("ignores <box>");
  });
});

describe("placeDiagram", () => {
  const sizes = (ids: string[]) => new Map(ids.map((id) => [id, { width: 10, height: 3 }]));
  const options = { nodeGap: 2, layerGap: 3, waypointWidth: 1 };

  test("puts each node one layer below its lowest parent", () => {
    const placed = placeDiagram(
      ["a", "b", "c"],
      [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
        { from: "a", to: "c" },
      ],
      sizes(["a", "b", "c"]),
      options,
    );
    expect(["a", "b", "c"].map((id) => placed.nodes.get(id)!.layer)).toEqual([0, 1, 2]);
    // a → c skips layer 1, so it runs through one waypoint there.
    expect(placed.chains[2]!.ids).toHaveLength(3);
    expect(placed.nodes.get(placed.chains[2]!.ids[1]!)!.dummy).toBe(true);
  });

  test("breaks a cycle by reversing the edge that closes it", () => {
    const placed = placeDiagram(
      ["a", "b"],
      [
        { from: "a", to: "b" },
        { from: "b", to: "a" },
      ],
      sizes(["a", "b"]),
      options,
    );
    expect(placed.chains.map((chain) => chain.reversed)).toEqual([false, true]);
    expect(placed.chains[1]!.ids).toEqual(["a", "b"]);
  });

  test("keeps boxes in one layer apart", () => {
    const placed = placeDiagram(
      ["root", "l", "r"],
      [
        { from: "root", to: "l" },
        { from: "root", to: "r" },
      ],
      sizes(["root", "l", "r"]),
      options,
    );
    const [left, right] = [placed.nodes.get("l")!, placed.nodes.get("r")!].sort(
      (a, b) => a.x - b.x,
    );
    expect(right!.x - (left!.x + left!.width)).toBeGreaterThanOrEqual(2);
  });
});
