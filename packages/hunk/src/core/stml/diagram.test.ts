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

describe("groups and entities", () => {
  test("reads nested groups, lanes, entities, and field edges", () => {
    const spec = readDiagram(
      diagramOf(
        '<diagram><lane label="Web"><node id="a">A</node></lane><group label="Svc"><group label="Data"><entity id="t" label="orders"><field key="pk">id</field><field>user_id int</field></entity></group></group><edge from="a" to="t.user_id"/></diagram>',
      ),
    );
    expect(spec.errors).toEqual([]);
    expect(spec.clusters).toEqual([
      { label: "Web", tone: undefined, lane: true, parent: undefined },
      { label: "Svc", tone: undefined, lane: false, parent: undefined },
      { label: "Data", tone: undefined, lane: false, parent: 1 },
    ]);
    expect(spec.nodes.map((node) => [node.id, node.cluster])).toEqual([
      ["a", 0],
      ["t", 2],
    ]);
    expect(spec.nodes[1]!.fields!.map((field) => [field.id, field.key])).toEqual([
      ["id", "pk"],
      ["user_id", undefined],
    ]);
    expect(spec.edges[0]).toMatchObject({
      from: "a",
      to: "t",
      toField: "user_id",
      label: "user_id",
    });
  });

  test("a lane inside a group becomes a group, and an empty group is reported", () => {
    const spec = readDiagram(
      diagramOf(
        '<diagram><group label="G"><lane label="L"><node id="a">A</node></lane></group><group label="Empty"></group></diagram>',
      ),
    );
    expect(spec.clusters[1]!.lane).toBe(false);
    expect(spec.errors.join("\n")).toContain("drawn as a <group>");
    expect(spec.errors.join("\n")).toContain("holds no nodes");
  });

  test("groups become columns, and groups that share no layer stack in one", () => {
    const sizes = new Map(["a", "b", "c"].map((id) => [id, { width: 10, height: 3 }]));
    const options = {
      nodeGap: 2,
      layerGap: 3,
      waypointWidth: 1,
      clusterPadX: 2,
      clusterPadTop: 2,
      clusterPadBottom: 2,
      clusterGap: 2,
    };
    const grouping = {
      clusterOf: new Map([
        ["a", 0],
        ["b", 1],
        ["c", 2],
      ]),
      clusters: [0, 1, 2].map(() => ({ lane: false, minWidth: 4 })),
    };
    // a -> b -> c: three groups on three layers share one column, framed one above another.
    const stacked = placeDiagram(
      ["a", "b", "c"],
      [
        { from: "a", to: "b" },
        { from: "b", to: "c" },
      ],
      sizes,
      options,
      grouping,
    );
    expect(new Set([...stacked.nodes.values()].map((node) => node.x)).size).toBe(1);
    const frames = stacked.clusters.sort((p, q) => p.y - q.y);
    for (let i = 1; i < frames.length; i++) {
      expect(frames[i]!.y).toBeGreaterThanOrEqual(frames[i - 1]!.y + frames[i - 1]!.height);
    }
    // a -> b, a -> c: b and c share a layer, so their groups sit side by side.
    const split = placeDiagram(
      ["a", "b", "c"],
      [
        { from: "a", to: "b" },
        { from: "a", to: "c" },
      ],
      sizes,
      options,
      grouping,
    );
    const b = split.clusters.find((frame) => frame.index === 1)!;
    const c = split.clusters.find((frame) => frame.index === 2)!;
    expect(b.x + b.width <= c.x || c.x + c.width <= b.x).toBe(true);
    // Every node sits inside its own frame.
    for (const [id, index] of grouping.clusterOf) {
      const node = split.nodes.get(id)!;
      const frame = split.clusters.find((candidate) => candidate.index === index)!;
      expect(node.x).toBeGreaterThan(frame.x);
      expect(node.x + node.width).toBeLessThan(frame.x + frame.width);
      expect(node.y).toBeGreaterThan(frame.y);
      expect(node.y + node.height).toBeLessThan(frame.y + frame.height);
    }
  });

  test("lanes never share a column and span every layer", () => {
    const sizes = new Map(["a", "b"].map((id) => [id, { width: 8, height: 3 }]));
    const placed = placeDiagram(
      ["a", "b"],
      [{ from: "a", to: "b" }],
      sizes,
      { nodeGap: 2, layerGap: 3, waypointWidth: 1 },
      {
        clusterOf: new Map([
          ["a", 0],
          ["b", 1],
        ]),
        clusters: [
          { lane: true, minWidth: 4 },
          { lane: true, minWidth: 4 },
        ],
      },
    );
    const [first, second] = placed.clusters.sort((p, q) => p.x - q.x);
    expect(first!.x + first!.width).toBeLessThanOrEqual(second!.x);
    expect(first!.y).toBe(second!.y);
    expect(first!.height).toBe(second!.height);
  });
});
