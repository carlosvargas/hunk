/**
 * Drives the review page against a real headless session through the agent's own commands.
 *
 * Covers what the shared-state route brings the page: sidecar and live notes (added, batched,
 * replied to, removed, cleared) appearing and disappearing live, a reviewer reply threaded
 * under an agent note, STML markup, agent highlights, `hunk session navigate` moving the page,
 * annotated navigation, a custom theme from config with the session-theme override, the page's
 * position reported to `hunk session context`, and a reload keeping notes and position.
 */
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import {
  openTestThemeMenu,
  startTestWebReview,
  waitForTestCondition,
  watchTestPageProblems,
  type TestWebReview,
  type TestWebReviewOptions,
} from "./webTestHarness";

let review: TestWebReview | undefined;
let problems: string[] = [];

test.use({ viewport: { width: 1440, height: 900 } });

test.afterEach(async () => {
  // Check the page before stopping (a stopped daemon cuts its event stream), but always stop.
  try {
    expect(problems).toEqual([]);
  } finally {
    await review?.stop();
    review = undefined;
  }
});

/** Agent context for the rich scenario's first file: one plain note and one STML note. */
const MAIN_CONTEXT: TestWebReviewOptions["context"] = {
  "src/app/main.ts": {
    summary: "Raises the threshold and adds a formatter.",
    annotations: [
      {
        newRange: [13, 13],
        summary: "Threshold raised from 5 to 10.",
        rationale: "Matches the new defaults.",
        author: "sonnet",
      },
      {
        newRange: [45, 47],
        summary: "describe() is new.",
        markup:
          '<box border title="Check"><text><badge color="success">OK</badge> <b>describe</b> is new</text></box>',
      },
    ],
  },
};

/** Start the rich review with agent notes showing, and open the page on it. */
async function openTestReview(page: Page, options: TestWebReviewOptions = {}) {
  review = await startTestWebReview("--rich", {
    ...options,
    args: ["--agent-notes", ...(options.args ?? [])],
  });
  problems = await watchTestPageProblems(page);
  await page.goto(review.url);
  await expect(page.locator('.toolbar [data-state="connected"]')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("load-progress")).toHaveCount(0, { timeout: 30_000 });
}

/** Add one live comment and return its id. */
async function addTestComment(file: string, line: number, summary: string, extra: string[] = []) {
  const output = await review!.hunk([
    "session",
    "comment",
    "add",
    review!.sessionId,
    "--file",
    file,
    "--new-line",
    String(line),
    "--summary",
    summary,
    "--json",
    ...extra,
  ]);
  return (JSON.parse(output) as { result: { commentId: string } }).result.commentId;
}

/** The note card with one summary. */
function noteCard(page: Page, summary: string) {
  return page.locator(".note-card", { hasText: summary });
}

test("renders sidecar notes, STML markup, and the session title", async ({ page }) => {
  await openTestReview(page, { args: ["--experimental"], context: MAIN_CONTEXT });

  const plain = noteCard(page, "Threshold raised from 5 to 10.");
  await expect(plain).toBeVisible();
  await expect(plain.locator(".note-author")).toHaveText("sonnet");
  await expect(plain.locator(".note-role")).toHaveText("agent");
  await expect(plain.locator(".note-avatar")).toHaveAttribute("data-kind", "agent");
  await expect(plain.locator(".note-range")).toHaveText("line 13");
  await expect(plain.locator(".note-rationale")).toHaveText("Matches the new defaults.");
  await expect(page.locator(".note-card .stml-badge")).toHaveText("OK");
  await expect(page.locator(".note-card .stml-box-title")).toHaveText("Check");
  await expect(page.locator(".review-title")).toHaveText("review-repo staged changes");

  await page.getByRole("radio", { name: "Flat" }).click();
  await expect(
    page.locator(".flat-file", { hasText: "main.ts" }).locator("[data-badge]").first(),
  ).toHaveText("2 notes");
});

/** Agent context with one STML note holding a diagram, a sequence, and a call stack. */
const FIGURE_CONTEXT: TestWebReviewOptions["context"] = {
  "src/app/main.ts": {
    annotations: [
      {
        newRange: [45, 47],
        summary: "Checkout flow.",
        markup: [
          '<diagram><node id="cart">Cart</node><node id="pay" tone="accent">Checkout &amp; pay</node>',
          '<node id="queue"> <br/> </node><edge from="pay" to="queue"/>',
          '<edge from="cart" to="pay" label="submit" tone="success"/></diagram>',
          '<sequence><actor id="web">Browser</actor><actor id="api">Rails</actor>',
          '<actor id="db"> </actor><msg from="web" to="api">POST /pay</msg>',
          '<msg from="api" to="db">SELECT</msg></sequence>',
          '<callstack><frame at="pay.rb:3">Pay#create<frame change="added">Offer.for &amp; co</frame>',
          '<frame>Render <diagram><node id="inner">Inner</node></diagram></frame>',
          "</frame></callstack>",
        ].join(""),
      },
    ],
  },
};

test("draws STML diagrams, sequences, and call stacks", async ({ page }) => {
  await openTestReview(page, { args: ["--experimental"], context: FIGURE_CONTEXT });

  // The markup replaces the summary in the card, so find the card by its figure.
  const card = page.locator(".note-card", { has: page.locator("figure.stml-diagram") });
  const diagram = card.locator('svg[aria-label^="Diagram"]');
  await expect(diagram).toHaveAttribute("aria-label", "Diagram: Cart, Checkout & pay, queue");
  await expect(diagram.locator("g.stml-diagram-node")).toHaveCount(3);
  // A box whose label is only spaces and breaks shows its id, as in the terminal.
  await expect(diagram.locator("g.stml-diagram-node", { hasText: "queue" })).toHaveCount(1);
  await expect(diagram.locator(".stml-diagram-edge")).toHaveCount(2);
  await expect(diagram.locator(".stml-diagram-edge-label")).toHaveText("submit");
  // A toned arrow gets an arrowhead of its own color, by a marker id unique to the page.
  const markers = await page.locator("marker").evaluateAll((all) => all.map((m) => m.id));
  expect(new Set(markers).size).toBe(markers.length);

  const sequence = card.locator('svg[aria-label^="Sequence"]');
  await expect(sequence).toHaveAttribute("aria-label", "Sequence: Browser, Rails, db");
  await expect(sequence.locator(".stml-sequence-label")).toHaveText(["POST /pay", "SELECT"]);
  await expect(sequence.getByText("db", { exact: true })).toHaveCount(1);

  const added = card.locator('.stml-callstack-frame[data-change="added"]');
  await expect(added.locator(".stml-callstack-label")).toHaveText("Offer.for & co");
  await expect(added.locator(".stml-callstack-marker")).toHaveText("+");
  await expect(card.locator(".stml-callstack-at")).toHaveText("pay.rb:3");
  // A figure in a frame's label is only text there, as in the terminal.
  const render = card.locator(".stml-callstack-label", { hasText: "Render" });
  await expect(render).toHaveText("Render Inner");
  await expect(render.locator("svg, figure")).toHaveCount(0);
});

test("shows live comments as an agent adds, replies to, removes, and clears them", async ({
  page,
}) => {
  await openTestReview(page);

  const first = await addTestComment("src/app/main.ts", 13, "First live note", [
    "--author",
    "opus",
  ]);
  await expect(noteCard(page, "First live note")).toBeVisible();
  await expect(noteCard(page, "First live note").locator(".note-author")).toHaveText("opus");
  await expect(noteCard(page, "First live note").locator(".note-age")).toHaveText("now");

  await review!.hunk([
    "session",
    "comment",
    "add",
    review!.sessionId,
    "--reply-to",
    first,
    "--summary",
    "Agent reply",
  ]);
  await expect(noteCard(page, "Agent reply")).toHaveAttribute("data-depth", "1");
  // A reply is a message inside its root's card, not a card of its own.
  const thread = page.locator(".note-thread", { hasText: "First live note" });
  await expect(thread.locator(".note-card")).toHaveCount(2);
  await expect(thread.locator(".note-card").nth(1)).toContainText("Agent reply");

  // A reply written through the review link (as another browser tab would) threads under the
  // agent's note and is labelled by where it came from.
  const state = (await review!.readApi("state")).state as {
    notes: { note: { id: string; fileKey: string; anchor: { ownerHunkIndex?: number } } }[];
  };
  const parent = state.notes.find((entry) => entry.note.id === first)!.note;
  const response = await review!.postAction({
    type: "notes/add-user",
    fileKey: parent.fileKey,
    hunkIndex: parent.anchor.ownerHunkIndex ?? 0,
    parentId: first,
    body: "Reviewer reply",
  });
  expect(response.ok).toBe(true);
  const reply = noteCard(page, "Reviewer reply");
  await expect(reply).toHaveAttribute("data-source", "user");
  await expect(reply.locator(".note-author")).toHaveText("Reviewer");
  await expect(reply.locator(".note-role")).toHaveText("browser");
  await expect(reply.locator(".note-avatar")).toHaveAttribute("data-kind", "person");

  await review!.hunk(
    ["session", "comment", "apply", review!.sessionId, "--stdin"],
    JSON.stringify({
      comments: [
        { filePath: "src/gen/module-03.ts", newLine: 2, summary: "Batch one" },
        { filePath: "src/gen/module-04.ts", newLine: 2, summary: "Batch two" },
      ],
    }),
  );
  await page.getByRole("radio", { name: "Flat" }).click();
  await expect(page.locator(".flat-file", { hasText: "module-03.ts" })).toContainText("1 note");
  await page.locator(".flat-file", { hasText: "module-04.ts" }).click();
  await expect(noteCard(page, "Batch two")).toBeVisible();

  // A note with replies stays; a leaf note can be removed.
  await page.locator(".flat-file", { hasText: "main.ts" }).click();
  const removable = await addTestComment("src/app/main.ts", 46, "Removable note");
  await expect(noteCard(page, "Removable note")).toBeVisible();
  await review!.hunk(["session", "comment", "rm", review!.sessionId, removable]);
  await expect(noteCard(page, "Removable note")).toHaveCount(0);
  await expect(noteCard(page, "First live note")).toBeVisible();

  // Agent notes with a reviewer's reply cannot be cleared alone; `--all` clears both.
  await review!.hunk(["session", "comment", "clear", review!.sessionId, "--all", "--yes"]);
  await expect(page.locator(".note-card")).toHaveCount(0);
  await expect(page.locator(".flat-file", { hasText: "module-04.ts" })).not.toContainText("*");
});

test("follows hunk session navigate and highlights", async ({ page }) => {
  await openTestReview(page);

  await review!.hunk([
    "session",
    "navigate",
    review!.sessionId,
    "--file",
    "src/gen/module-30.ts",
    "--hunk",
    "1",
  ]);
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-30.ts",
  );
  await expect(page.getByTestId("selected-hunk")).toBeInViewport();

  await review!.hunk([
    "session",
    "highlight",
    "add",
    review!.sessionId,
    "--file",
    "src/gen/module-30.ts",
    "--new-line",
    "2",
    "--start",
    "7",
    "--end",
    "12",
    "--tone",
    "warning",
  ]);
  const mark = page.locator('.agent-highlight[data-tone="warning"]');
  await expect(mark).toHaveCount(1);
  await expect(mark).toBeInViewport();
});

// Intent: an agent's line reveal is exact for its own reveal only; a later hunk jump in the
// same file lands on its hunk instead of being pulled back to the agent's line.
test("lands a later hunk jump on its own hunk after an agent reveal", async ({ page }) => {
  await openTestReview(page);
  const railHunk = () =>
    page.locator('[data-testid="selected-hunk"]').getAttribute("data-hunk-index");

  await review!.hunk([
    "session",
    "navigate",
    review!.sessionId,
    "--file",
    "src/app/main.ts",
    "--new-line",
    "46",
  ]);
  await expect.poll(railHunk).toBe("1");
  await page.keyboard.press("[");

  await waitForTestCondition(
    "hunk 0 to be revealed under the header",
    () =>
      page.evaluate(() => {
        const rail = document.querySelector<HTMLElement>('[data-testid="selected-hunk"]');
        const header = document.querySelector<HTMLElement>("section[data-selected] .file-header");
        if (!rail || !header || rail.dataset.hunkIndex !== "0") return undefined;
        const gap = rail.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
        return gap >= 0 && gap <= 20 ? true : undefined;
      }),
    10_000,
  );
});

test("walks annotated hunks with the keyboard", async ({ page }) => {
  await openTestReview(page);
  await addTestComment("src/gen/module-10.ts", 2, "Tenth module note");
  await addTestComment("src/gen/module-20.ts", 2, "Twentieth module note");
  await page.getByRole("radio", { name: "Flat" }).click();
  await expect(page.locator(".flat-file", { hasText: "module-20.ts" })).toContainText("1 note");

  await page.keyboard.press("}");
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-10.ts",
  );
  await expect(noteCard(page, "Tenth module note")).toBeInViewport();
  await page.keyboard.press("}");
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-20.ts",
  );
  await page.keyboard.press("{");
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-10.ts",
  );
});

test("tours the agent's guide in the order it was written", async ({ page }) => {
  await openTestReview(page);
  // The story starts in a later file, so guide order is not file order.
  await addTestComment("src/gen/module-20.ts", 2, "Guide: start with the module");
  await addTestComment("src/app/main.ts", 13, "Guide: then the threshold");
  await addTestComment("src/gen/module-10.ts", 2, "Guide: finally its sibling");
  const selectedFile = page.locator("section[data-selected] .file-path");
  const step = (summary: string) => noteCard(page, summary).locator(".note-guide");

  await expect(step("Guide: then the threshold")).toContainText("Step 2 of 3");

  // `)` starts the guide at its first step, wherever the reader is.
  await page.keyboard.press(")");
  await expect(selectedFile).toHaveText("src/gen/module-20.ts");
  await expect(noteCard(page, "Guide: start with the module")).toBeInViewport();
  await expect(noteCard(page, "Guide: start with the module")).toHaveAttribute("data-active", "");
  await expect(step("Guide: start with the module")).toContainText("Step 1 of 3");
  await expect(
    step("Guide: start with the module").getByRole("button", { name: /Previous step/ }),
  ).toBeDisabled();

  await page.keyboard.press(")");
  await expect(selectedFile).toHaveText("src/app/main.ts");
  await expect(noteCard(page, "Guide: then the threshold")).toBeInViewport();

  // The card's own buttons step from that card.
  await step("Guide: then the threshold")
    .getByRole("button", { name: /Next step/ })
    .click();
  await expect(selectedFile).toHaveText("src/gen/module-10.ts");
  await expect(noteCard(page, "Guide: finally its sibling")).toBeInViewport();
  await expect(
    step("Guide: finally its sibling").getByRole("button", { name: /Next step/ }),
  ).toBeDisabled();

  await page.keyboard.press("(");
  await expect(selectedFile).toHaveText("src/app/main.ts");
  await step("Guide: then the threshold")
    .getByRole("button", { name: /Previous step/ })
    .click();
  await expect(selectedFile).toHaveText("src/gen/module-20.ts");
});

test("starts from a custom session theme and lets this browser override it", async ({ page }) => {
  await openTestReview(page, {
    config: [
      'theme = "ocean"',
      "",
      "[themes.ocean]",
      'base = "nord"',
      'label = "Ocean"',
      'accent = "#7fd1ff"',
      "",
    ].join("\n"),
  });
  const accent = () =>
    page.evaluate(() =>
      getComputedStyle(document.documentElement).getPropertyValue("--hunk-accent").trim(),
    );
  await expect.poll(accent).toBe("#7fd1ff");
  await expect(page.getByTestId("theme-picker")).toContainText("Theme: Ocean");

  await openTestThemeMenu(page);
  await page.locator('[role="option"][data-theme-id="dracula"]').click();
  await expect.poll(accent).not.toBe("#7fd1ff");
  await page.reload();
  await expect(page.getByTestId("theme-picker")).toContainText("Theme: dracula");

  await openTestThemeMenu(page);
  await page.getByRole("option", { name: /Use session theme/ }).click();
  await expect.poll(accent).toBe("#7fd1ff");
});

test("reports where the reader is to hunk session context", async ({ page }) => {
  await openTestReview(page);
  await page.locator(".review-stream").hover();
  await page.mouse.wheel(0, 2_400);
  const selected = await waitForTestCondition("the selection to follow the scroll", async () => {
    const path = await page.locator("section[data-selected] .file-path").textContent();
    return path?.startsWith("src/gen/") ? path : undefined;
  });
  await waitForTestCondition("the session to report the page's position", async () => {
    const context = JSON.parse(
      await review!.hunk(["session", "context", review!.sessionId, "--json"]),
    ) as { context?: { selectedFile?: { path?: string } } };
    return JSON.stringify(context).includes(selected) ? true : undefined;
  });
});

// Intent: a jump moves the reader without a scroll the stream settles on, and the session
// must still learn where the reader went.
test("reports a sidebar jump to hunk session context", async ({ page }) => {
  await openTestReview(page);
  await page.getByRole("radio", { name: "Flat" }).click();
  await page.locator(".flat-file", { hasText: "module-30.ts" }).click();
  await expect(page.locator("section[data-selected] .file-path")).toHaveText(
    "src/gen/module-30.ts",
  );

  await waitForTestCondition(
    "the session to report the jump",
    async () => {
      const context = await review!.hunk(["session", "context", review!.sessionId, "--json"]);
      return context.includes("src/gen/module-30.ts") ? true : undefined;
    },
    15_000,
  );
});

test("keeps notes and the reader's place across a reload", async ({ page }) => {
  await openTestReview(page, { context: MAIN_CONTEXT });
  await addTestComment("src/gen/module-20.ts", 2, "Survives the reload");
  await page.evaluate(() => {
    const stream = document.querySelector<HTMLElement>(".review-stream")!;
    const section = Array.from(
      document.querySelectorAll<HTMLElement>("section[data-file-key]"),
    ).find((candidate) => candidate.textContent?.includes("src/gen/module-20.ts"))!;
    stream.scrollTop = section.offsetTop;
  });
  await expect(noteCard(page, "Survives the reload")).toBeVisible({ timeout: 15_000 });
  const generation = await page.locator(".review-app").getAttribute("data-generation");

  await review!.reload();
  await expect(page.locator(".review-app")).not.toHaveAttribute(
    "data-generation",
    generation ?? "",
    {
      timeout: 30_000,
    },
  );
  await expect(noteCard(page, "Survives the reload")).toBeInViewport({ timeout: 15_000 });
  await page.getByRole("radio", { name: "Flat" }).click();
  await page.locator(".flat-file", { hasText: "main.ts" }).click();
  await expect(noteCard(page, "Threshold raised from 5 to 10.")).toBeVisible({
    timeout: 15_000,
  });
});

test("has no serious accessibility violations with notes showing", async ({ page }) => {
  await openTestReview(page, { args: ["--experimental"], context: MAIN_CONTEXT });
  await addTestComment("src/app/main.ts", 46, "A live note");
  await expect(noteCard(page, "A live note")).toBeVisible();
  const results = await new AxeBuilder({ page })
    .exclude("diffs-container")
    .exclude("file-tree-container")
    .analyze();
  const serious = results.violations
    .filter((violation) => violation.impact === "serious" || violation.impact === "critical")
    .map(
      (violation) =>
        `${violation.id}: ${violation.nodes
          .map((node) => node.target.join(" "))
          .slice(0, 3)
          .join(", ")}`,
    );
  expect(serious).toEqual([]);
});
