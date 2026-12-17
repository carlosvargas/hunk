import { describe, expect, test } from "bun:test";
import { parseStml, type StmlElement } from "./parse";
import {
  diagramPorts,
  placeDiagram,
  readDiagram,
  spreadBusRows,
  type DiagramSize,
  type PlacedDiagram,
} from "./diagram";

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

describe("readDiagram edge cases", () => {
  test("accepts ids and field names in any script", () => {
    const spec = readDiagram(
      diagramOf(
        '<diagram><node id="café">Café</node><entity id="usuários"><field>código</field></entity>' +
          '<edge from="café" to="usuários.código"/></diagram>',
      ),
    );
    expect(spec.errors).toEqual([]);
    expect(spec.edges).toEqual([
      { from: "café", to: "usuários", label: "código", dashed: false, toField: "código" },
    ]);
  });

  test("a generated id never takes one written later in the diagram", () => {
    const spec = readDiagram(
      diagramOf('<diagram><node>first</node><node id="node-1">named</node></diagram>'),
    );
    expect(spec.errors).toEqual([]);
    expect(spec.nodes.map((node) => node.id)).toEqual(["node-2", "node-1"]);
  });

  test("says a field edge back to its own entity isn't drawn yet", () => {
    const spec = readDiagram(
      diagramOf(
        '<diagram><entity id="users"><field>id</field><field>manager_id</field></entity>' +
          '<edge from="users.manager_id" to="users.id"/></diagram>',
      ),
    );
    expect(spec.edges).toEqual([]);
    expect(spec.errors.join("\n")).toContain("self-references aren't drawn yet");
  });

  test("cuts runaway labels and refs before any renderer sees them", () => {
    const long = "y".repeat(57_000);
    const spec = readDiagram(
      diagramOf(
        `<diagram><node id="a">${"a ".repeat(2000)}</node><node id="b">b</node>` +
          `<group label="${long}"><node id="c">c</node></group>` +
          `<edge from="a" to="b" label="${long}"/><edge from="${long}" to="b"/></diagram>`,
      ),
    );
    expect(spec.edges[0]!.label!.length).toBeLessThanOrEqual(60);
    expect(spec.clusters[0]!.label.length).toBeLessThanOrEqual(60);
    const text = spec.nodes[0]!.children.map((node) => (node.type === "text" ? node.value : ""));
    expect(text.join("").length).toBeLessThanOrEqual(120);
    expect(Math.max(...spec.errors.map((error) => error.length))).toBeLessThan(200);
  });

  test("generated ids never collide with each other either", () => {
    const spec = readDiagram(
      diagramOf(
        '<diagram><node>A</node><node>B</node><node>C</node><node id="node-2">D</node></diagram>',
      ),
    );
    expect(spec.errors).toEqual([]);
    expect(spec.nodes.map((node) => node.id)).toEqual(["node-1", "node-3", "node-4", "node-2"]);
  });

  test("indentation between pretty-printed fields stays out of an entity's title", () => {
    const fields = Array.from({ length: 16 }, (_, i) => `\n      <field>col_${i}</field>`).join("");
    const spec = readDiagram(
      diagramOf(`<diagram><entity id="t">orders${fields}\n</entity></diagram>`),
    );
    expect(spec.errors).toEqual([]);
    const title = spec.nodes[0]!.children;
    expect(title).toHaveLength(1);
    expect((title[0] as { value: string }).value.trim()).toBe("orders");
  });

  test("a label attribute is decoded once, like every other attribute", () => {
    const spec = readDiagram(diagramOf('<diagram><entity id="t" label="AT&amp;amp;T"/></diagram>'));
    expect(spec.nodes[0]!.children).toEqual([{ type: "text", value: "AT&amp;amp;T" }]);
  });

  test("an unusable id is echoed without splitting a character", () => {
    const spec = readDiagram(
      diagramOf(`<diagram><node id="a${"𝐀".repeat(70)}">x</node></diagram>`),
    );
    expect(spec.errors[0]).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
});

describe("diagramPorts", () => {
  const box = (id: string, x: number, y: number, width: number, layer: number) => ({
    id,
    x,
    y,
    width,
    height: 3,
    layer,
    dummy: false,
  });
  const placedOf = (nodes: ReturnType<typeof box>[], chains: string[][]): PlacedDiagram => ({
    nodes: new Map(nodes.map((node) => [node.id, node])),
    layers: [],
    chains: chains.map((ids) => ({ ids, reversed: false })),
    clusters: [],
    width: 60,
    height: 20,
  });

  test("a lone arrow between boxes that overlap sideways drops straight", () => {
    const ports = diagramPorts(
      placedOf([box("a", 0, 0, 20, 0), box("b", 6, 6, 20, 1)], [["a", "b"]]),
      2,
    );
    expect(ports.get("0:1")).toEqual({ exit: 10, entry: 10 });
  });

  test("a port on a box's inset edge does not count as over the box", () => {
    // a exits at 24, exactly b's right inset edge (6 + 20 - 2), so b's entry stays put and the
    // arrow straightens onto a instead, where 16 is well inside.
    const ports = diagramPorts(
      placedOf([box("a", 14, 0, 20, 0), box("b", 6, 6, 20, 1)], [["a", "b"]]),
      2,
    );
    expect(ports.get("0:1")).toEqual({ exit: 16, entry: 16 });
  });

  test("an arrow into a box with several arrivals keeps its own spread port", () => {
    const ports = diagramPorts(
      placedOf(
        [box("a", 0, 0, 10, 0), box("c", 30, 0, 10, 0), box("b", 0, 6, 40, 1)],
        [
          ["a", "b"],
          ["c", "b"],
        ],
      ),
      2,
    );
    // b takes two arrows, so neither may pull b's ports together.
    expect(ports.get("0:1")!.entry).not.toBe(ports.get("1:1")!.entry);
  });
});

describe("spreadBusRows", () => {
  const options = {
    nodeGap: 2,
    layerGap: 3,
    waypointWidth: 1,
    clusterPadX: 2,
    clusterPadTop: 2,
    clusterPadBottom: 2,
    clusterGap: 2,
  };

  /** Every pair of runs that share a row and overlap but aren't one fan, as drawn in cells. */
  function mergedRuns(ids: string[], edges: { from: string; to: string }[]) {
    // Boxes wide enough for a column per arrow, as the terminal sizes them.
    const sizes = new Map<string, DiagramSize>(ids.map((id) => [id, { width: 5, height: 3 }]));
    const degree = (id: string) =>
      Math.max(
        edges.filter((edge) => edge.from === id).length,
        edges.filter((edge) => edge.to === id).length,
      );
    for (const id of ids) sizes.set(id, { width: Math.max(5, 4 * degree(id) + 3), height: 3 });
    const placed = placeDiagram(ids, edges, sizes, options);
    const ports = diagramPorts(placed, 2);
    const rows = spreadBusRows(placed, ports, 1, 1, Math.floor);
    const runs = placed.chains.flatMap((chain, index) =>
      chain.ids.slice(1).map((lower, at) => {
        const key = `${index}:${at + 1}`;
        const port = ports.get(key)!;
        const [exit, entry] = [Math.floor(port.exit), Math.floor(port.entry)];
        return {
          index,
          layer: placed.nodes.get(chain.ids[at]!)!.layer,
          upper: chain.ids[at]!,
          lower,
          reversed: chain.reversed,
          row: rows.get(key)!,
          left: Math.min(exit, entry),
          right: Math.max(exit, entry),
        };
      }),
    );
    return runs.flatMap((a, i) =>
      runs.slice(i + 1).filter((b) => {
        if (a.index === b.index || a.layer !== b.layer || a.row !== b.row) return false;
        if (a.left === a.right || b.left === b.right) return false;
        if (a.reversed === b.reversed && (a.upper === b.upper || a.lower === b.lower)) return false;
        return Math.min(a.right, b.right) - Math.max(a.left, b.left) >= 1;
      }),
    );
  }

  /** Pairs of unrelated runs joined into one line on a row through a chain of overlaps. */
  function sharedLines(ids: string[], edges: { from: string; to: string }[]) {
    // Sized as the terminal sizes one-letter boxes: a column per arrow, a cell apart.
    const arrows = (id: string) =>
      Math.max(
        edges.filter((edge) => edge.from === id).length,
        edges.filter((edge) => edge.to === id).length,
      );
    const sizes = new Map<string, DiagramSize>(
      ids.map((id) => [id, { width: Math.max(5, 2 * arrows(id) + 3), height: 3 }]),
    );
    const placed = placeDiagram(ids, edges, sizes, options);
    const ports = diagramPorts(placed, 2);
    const rows = spreadBusRows(placed, ports, 1, 1, Math.floor);
    const runs = placed.chains.flatMap((chain, index) =>
      chain.ids.slice(1).map((lower, at) => {
        const port = ports.get(`${index}:${at + 1}`)!;
        const [exit, entry] = [Math.floor(port.exit), Math.floor(port.entry)];
        return {
          layer: placed.nodes.get(chain.ids[at]!)!.layer,
          row: rows.get(`${index}:${at + 1}`)!,
          upper: chain.ids[at]!,
          lower,
          reversed: chain.reversed,
          left: Math.min(exit, entry),
          right: Math.max(exit, entry),
        };
      }),
    );
    type Run = (typeof runs)[number];
    const touch = (a: Run, b: Run) =>
      a.layer === b.layer && a.row === b.row && a.left - 1 < b.right && b.left - 1 < a.right;
    const related = (a: Run, b: Run) =>
      a.reversed === b.reversed && (a.upper === b.upper || a.lower === b.lower);
    const bad: [string, string][] = [];
    runs.forEach((run) => {
      const line = new Set([run]);
      for (let grew = true; grew; ) {
        grew = false;
        for (const other of runs) {
          if (!line.has(other) && [...line].some((member) => touch(member, other))) {
            line.add(other);
            grew = true;
          }
        }
      }
      for (const other of line) {
        if (!related(run, other))
          bad.push([`${run.upper}→${run.lower}`, `${other.upper}→${other.lower}`]);
      }
    });
    return bad;
  }

  test("arrows into one box from opposite directions get rows of their own", () => {
    const edges = [
      { from: "A", to: "B" },
      { from: "C", to: "B" },
      { from: "B", to: "A" },
    ];
    expect(mergedRuns(["A", "B", "C"], edges)).toEqual([]);
  });

  test("a run that must sit above another is placed there", () => {
    const edges = [
      { from: "E", to: "C" },
      { from: "D", to: "C" },
      { from: "E", to: "B" },
      { from: "C", to: "B" },
      { from: "A", to: "B" },
    ];
    expect(mergedRuns(["A", "B", "C", "D", "E"], edges)).toEqual([]);
  });

  test("a chain of fans doesn't join into one line on a row", () => {
    // B fans out to A, E, and C; D→C fans in with B→C, but D→C and B→E are unrelated, so the
    // three can't share one line, or D→C reads as D→E.
    const edges = [
      { from: "B", to: "A" },
      { from: "B", to: "E" },
      { from: "D", to: "C" },
      { from: "B", to: "C" },
    ];
    expect(sharedLines(["A", "B", "C", "D", "E"], edges)).toEqual([]);
  });

  test("no two unrelated runs share a row where they overlap, over many small graphs", () => {
    let seed = 42;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31;
      return seed / 2 ** 31;
    };
    const int = (max: number) => Math.floor(random() * (max + 1));
    for (let round = 0; round < 400; round++) {
      const ids = Array.from({ length: 3 + int(4) }, (_, k) => String.fromCharCode(65 + k));
      const edges: { from: string; to: string }[] = [];
      for (let count = 2 + int(5); count > 0; count--) {
        const [a, b] = [int(ids.length - 1), int(ids.length - 1)];
        if (a !== b) edges.push({ from: ids[a]!, to: ids[b]! });
      }
      expect({ edges, merged: mergedRuns(ids, edges) }).toEqual({ edges, merged: [] });
    }
  });
});
