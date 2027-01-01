import { afterEach, describe, expect, it } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { parseJournal } from "../src/journal.js";
import { parsePipeline } from "../src/parse.js";
import { renderBoard } from "../src/render.js";

const here = dirname(fileURLToPath(import.meta.url));
const distCliPath = resolve(here, "..", "dist", "cli.js");
const journalHappyRepo = resolve(here, "fixtures", "journal-happy");
const journalHappyPipeline = join(journalHappyRepo, ".pipeline");

const temps: string[] = [];
afterEach(() => {
  while (temps.length) {
    rmSync(temps.pop()!, { recursive: true, force: true });
  }
});

function makeTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pdash-next-"));
  temps.push(dir);
  return dir;
}

function entryMarkdown(
  seq: number,
  from: string,
  to: string,
  handoffBody: string | null,
  status = "completed",
): string {
  const lines = [
    `## seq=${seq} · 2026-06-18T0${seq}:00:00Z · ${from}→${to} · ${status} · by=tester`,
    `done: step ${seq}`,
    "--- handoff ---",
  ];
  if (handoffBody !== null) {
    lines.push(">>> NEXT", handoffBody, "<<< END");
  }
  return lines.join("\n");
}

function writeTarget(
  feature: string,
  cacheStage: string,
  entriesMarkdown: string[],
): { targetRepo: string; pipelineDir: string } {
  const targetRepo = makeTempDir();
  const pipelineDir = join(targetRepo, ".pipeline");
  mkdirSync(join(pipelineDir, feature, "tasks"), { recursive: true });
  writeFileSync(
    join(pipelineDir, "current.json"),
    JSON.stringify({
      repo: "https://github.com/acme/widget",
      branch: "feat/login",
      pr: "none",
      feature,
      stage: cacheStage,
    }),
    "utf8",
  );
  writeFileSync(
    join(pipelineDir, feature, "journal.md"),
    `# run journal — ${feature}\n\n${entriesMarkdown.join("\n\n")}\n`,
    "utf8",
  );
  return { targetRepo, pipelineDir };
}

function parseSingleHandoff(handoffBody: string | null) {
  const warnings: string[] = [];
  const entries = parseJournal(entryMarkdown(1, "task", "impl", handoffBody), warnings);
  expect(warnings).toEqual([]);
  expect(entries).toHaveLength(1);
  return entries[0]!;
}

function liveHtmlForHandoff(handoffBody: string | null): string {
  const { pipelineDir } = writeTarget("login", "task", [
    entryMarkdown(1, "task", "impl", handoffBody),
  ]);
  const state = parsePipeline(pipelineDir);
  expect(state.stageSource).toBe("journal");
  return renderBoard(state);
}

function snapshotTree(root: string): Record<string, string> {
  const snapshot: Record<string, string> = {};
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        snapshot[full.slice(root.length + 1)] = readFileSync(full, "utf8");
      }
    }
  };
  walk(root);
  return snapshot;
}

function runDistCli(targetRepo: string, outFile: string): number {
  try {
    execFileSync(process.execPath, [distCliPath, targetRepo, "--out", outFile], {
      stdio: "pipe",
    });
    return 0;
  } catch (error) {
    return (error as { status?: number }).status ?? 1;
  }
}

describe("parseJournal — nextCommand only from first non-empty handoff line (T1-T7)", () => {
  it("T1: extracts command from first line 'Run pipeline-impl.' and trailing explanations", () => {
    const periodEntry = parseSingleHandoff("Run pipeline-impl.\nrepo=acme/widget");
    expect(periodEntry.nextCommand).toBe("pipeline-impl");
    expect(liveHtmlForHandoff("Run pipeline-impl.")).toContain("next: <code>pipeline-impl</code>");

    expect(parseSingleHandoff("Run pipeline-arch on a FRESH session.").nextCommand).toBe(
      "pipeline-arch",
    );
  });

  it("T2: handles leading whitespace, tabs/multiple spaces, blank first lines and CRLF", () => {
    const entry = parseSingleHandoff("\r\n  \r\n\t Run\t\tpipeline-review on a FRESH session.\r\nctx");
    expect(entry.nextCommand).toBe("pipeline-review");
    expect(entry.handoff).toBe("Run\t\tpipeline-review on a FRESH session.\nctx");

    expect(parseSingleHandoff("\t Run   pipeline-impl.").nextCommand).toBe("pipeline-impl");
  });

  it("T3: matches Run case-insensitively and preserves captured command casing", () => {
    expect(parseSingleHandoff("run pipeline-review").nextCommand).toBe("pipeline-review");
    expect(parseSingleHandoff("RUN PIPELINE-REVIEW").nextCommand).toBe("PIPELINE-REVIEW");
    expect(parseSingleHandoff("RUN pipeline-IMPL").nextCommand).toBe("pipeline-IMPL");
  });

  it("T4: ignores 'Do not run pipeline-impl.' first line even with 'Run pipeline-review' later", () => {
    const body = "Do not run pipeline-impl.\nRun pipeline-review";
    const entry = parseSingleHandoff(body);
    expect(entry.nextCommand).toBeNull();
    expect(entry.handoff).toBe(body);

    const html = liveHtmlForHandoff(body);
    expect(html).toContain("no next command");
    expect(html).not.toContain("next: <code>");
  });

  it("T5: ignores example 'Run pipeline-review' when first line is a wait confirmation", () => {
    const body = "Please wait for confirmation.\nExample next step:\nRun pipeline-review";
    const entry = parseSingleHandoff(body);
    expect(entry.nextCommand).toBeNull();
    expect(entry.handoff).toBe(body);

    const html = liveHtmlForHandoff(body);
    expect(html).toContain("no next command");
    expect(html).not.toContain("next: <code>");
  });

  it("T6: forbids cross-line Run joining and requires space/tab after Run", () => {
    const splitBody = "Run\npipeline-impl";
    const splitEntry = parseSingleHandoff(splitBody);
    expect(splitEntry.nextCommand).toBeNull();
    expect(splitEntry.handoff).toBe(splitBody);
    expect(liveHtmlForHandoff(splitBody)).toContain("no next command");

    for (const body of ["Runpipeline-impl", "Run: pipeline-impl", "Run-pipeline-impl"]) {
      const entry = parseSingleHandoff(body);
      expect(entry.nextCommand).toBeNull();
      expect(entry.handoff).toBe(body);
      expect(liveHtmlForHandoff(body)).toContain("no next command");
    }
  });

  it("T7: returns null and renders 'no next command' for empty/blank/missing NEXT block", () => {
    for (const body of ["", "   \n\t  \n  ", null]) {
      const entry = parseSingleHandoff(body);
      expect(entry.nextCommand).toBeNull();
      const html = liveHtmlForHandoff(body);
      expect(html).toContain("no next command");
      expect(html).not.toContain("next: <code>");
    }
  });
});

describe("parsePipeline — non-command handoff leaves state fields untouched (T8, T9)", () => {
  it("T8: preserves handoff text, stage, stageSource, liveStatus, featureBlocked and warnings", () => {
    const handoff = "Do not run pipeline-impl.\nHold for human review.";
    const { pipelineDir } = writeTarget("login", "impl", [
      entryMarkdown(1, "task", "impl", "Run pipeline-impl."),
      entryMarkdown(2, "impl", "impl", handoff, "failed"),
    ]);
    const state = parsePipeline(pipelineDir);
    const tail = state.journal.at(-1)!;

    expect(state.journal).toHaveLength(2);
    expect(tail.seq).toBe(2);
    expect(tail.handoff).toBe(handoff);
    expect(tail.nextCommand).toBeNull();
    expect(state.stage).toBe("impl");
    expect(state.stageSource).toBe("journal");
    expect(state.liveStatus).toBe("failed");
    expect(state.featureBlocked).toBe(true);
    expect(state.warnings).toEqual([]);

    // Same transition with a command handoff has identical state fields besides nextCommand.
    const { pipelineDir: controlDir } = writeTarget("login", "impl", [
      entryMarkdown(1, "task", "impl", "Run pipeline-impl."),
      entryMarkdown(2, "impl", "impl", "Run pipeline-impl.", "failed"),
    ]);
    const control = parsePipeline(controlDir);
    expect(state.warnings).toEqual(control.warnings);
    expect({ ...state, nextCommand: null }).toEqual({
      ...control,
      journal: state.journal,
      nextCommand: null,
    });

    const html = renderBoard(state);
    expect(html).toContain("no next command");
    expect(html).toContain('class="live live--failed"');
    expect(html).toContain("Feature blocked");
  });

  it("T9: physical tail (non-command) wins over older 'Run pipeline-arch' tail; journal-happy stays pipeline-impl", () => {
    const { pipelineDir } = writeTarget("login", "arch", [
      entryMarkdown(1, "arch", "task", "Run pipeline-arch on a FRESH session."),
      entryMarkdown(2, "task", "impl", "Do not run pipeline-impl.\nRun pipeline-review"),
    ]);
    const state = parsePipeline(pipelineDir);
    expect(state.journal.map((e) => e.seq)).toEqual([1, 2]);
    expect(state.journal[0]?.nextCommand).toBe("pipeline-arch");
    expect(state.nextCommand).toBeNull();
    expect(renderBoard(state)).toContain("no next command");

    // Control: with the Run pipeline-arch entry physically last, it becomes authoritative.
    const { pipelineDir: archTailDir } = writeTarget("login", "task", [
      entryMarkdown(1, "task", "impl", "Do not run pipeline-impl."),
      entryMarkdown(2, "arch", "task", "Run pipeline-arch on a FRESH session."),
    ]);
    const archTailState = parsePipeline(archTailDir);
    expect(archTailState.nextCommand).toBe("pipeline-arch");
    expect(renderBoard(archTailState)).toContain("next: <code>pipeline-arch</code>");

    // Existing fixture (read-only) still yields pipeline-impl from its physical tail.
    const happyBefore = snapshotTree(journalHappyPipeline);
    const happy = parsePipeline(join(journalHappyPipeline));
    expect(happy.nextCommand).toBe("pipeline-impl");
    expect(renderBoard(happy)).toContain("next: <code>pipeline-impl</code>");
    expect(snapshotTree(journalHappyPipeline)).toEqual(happyBefore);
  });
});

describe("compiled CLI dist/cli.js — read-only end-to-end board generation (T10)", () => {
  it("exits 0 with next command for positive handoff and never modifies target .pipeline", () => {
    const { targetRepo, pipelineDir } = writeTarget("login", "task", [
      entryMarkdown(1, "task", "impl", "Run pipeline-impl on a FRESH session."),
    ]);
    const outFile = join(makeTempDir(), "board-positive.html");
    const before = snapshotTree(pipelineDir);

    const code = runDistCli(targetRepo, outFile);

    expect(code).toBe(0);
    expect(existsSync(outFile)).toBe(true);
    const html = readFileSync(outFile, "utf8");
    expect(html).toContain("next: <code>pipeline-impl</code>");
    expect(html).not.toContain("no next command");
    expect(snapshotTree(pipelineDir)).toEqual(before);
  });

  it("exits 0 with 'no next command' for incidental Run mention and never modifies target .pipeline", () => {
    const { targetRepo, pipelineDir } = writeTarget("login", "impl", [
      entryMarkdown(1, "task", "impl", "Run pipeline-impl."),
      entryMarkdown(
        2,
        "impl",
        "review",
        "Do not run pipeline-impl.\nInstead the reviewer example is:\nRun pipeline-review",
      ),
    ]);
    const outFile = join(makeTempDir(), "nested", "board-negative.html");
    const before = snapshotTree(pipelineDir);

    const code = runDistCli(targetRepo, outFile);

    expect(code).toBe(0);
    expect(existsSync(outFile)).toBe(true);
    const html = readFileSync(outFile, "utf8");
    expect(html).toContain("no next command");
    expect(html).not.toContain("next: <code>pipeline-impl</code>");
    expect(html).not.toContain("next: <code>pipeline-review</code>");
    expect(snapshotTree(pipelineDir)).toEqual(before);
  });
});

