import { spawnSync } from "node:child_process";
import {
  cpSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync,
  rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

import { parsePipeline } from "../src/parse.js";

const original = "reviews/integration-01.md";
const orderedReports = [
  original,
  "reviews/integration-2.md",
  "reviews/InTeGrAtIoN-003.MD",
  "reviews/integration-10.md",
  "reviews/integration-1234.md",
];

function createTarget(fixture = "journal-integration-incident") {
  const root = mkdtempSync(join(tmpdir(), "integration-reports-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "target");
  cpSync(join(import.meta.dirname, "fixtures", fixture), target, { recursive: true });
  return { target, reviews: join(target, ".pipeline", "login", "reviews") };
}

function recoveredTarget() {
  const { target, reviews } = createTarget("journal-incident-recovered");
  writeFileSync(join(reviews, "integration-2.md"), "");
  writeFileSync(join(reviews, "integration-draft.md"), "");
  return target;
}

function addValidReports(reviews: string) {
  writeFileSync(join(reviews, "integration-1234.md"), "arbitrary text");
  writeFileSync(join(reviews, "integration-10.md"), "");
  writeFileSync(join(reviews, "InTeGrAtIoN-003.MD"), "# Incident");
  writeFileSync(join(reviews, "integration-2.md"), "");
}

function addInvalidNames(reviews: string) {
  for (const name of [
    "integration-draft.md", "integration-.md", "integration-2-extra.md", "integration-3.md.bak",
    "x-integration-4.md", "integration-5.txt", "integration-６.md", "integration-٧.md",
  ]) {
    writeFileSync(join(reviews, name), "");
  }
}

function addDirectories(reviews: string) {
  mkdirSync(join(reviews, "integration-07.md"));
  mkdirSync(join(reviews, "sub"));
  writeFileSync(join(reviews, "sub", "integration-8.md"), "");
  const other = join(reviews, "..", "..", "other", "reviews");
  mkdirSync(other, { recursive: true });
  writeFileSync(join(other, "integration-9.md"), "");
}

function addLinks(reviews: string) {
  symlinkSync("integration-01.md", join(reviews, "integration-08.md"));
  symlinkSync("missing.md", join(reviews, "integration-09.md"));
}

function snapshot(target: string) {
  const entries: unknown[] = [];
  function visit(dir: string) {
    for (const name of readdirSync(join(target, dir)).sort()) {
      const relative = join(dir, name);
      const path = join(target, relative);
      const stat = lstatSync(path);
      if (stat.isDirectory()) {
        entries.push([relative, "directory"]);
        visit(relative);
      } else if (stat.isSymbolicLink()) {
        entries.push([relative, "link", readlinkSync(path)]);
      } else if (stat.isFile()) {
        entries.push([relative, "file", readFileSync(path)]);
      } else {
        throw new Error("Unexpected file type in snapshot: " + path);
      }
    }
  }
  visit("");
  return entries;
}

function parseTarget(target: string) {
  const before = snapshot(target);
  const state = parsePipeline(join(target, ".pipeline"));
  expect(snapshot(target)).toStrictEqual(before);
  return state;
}

function runCli(target: string) {
  const distCliPath = join(import.meta.dirname, "..", "dist", "cli.js");
  const out = join(target, "..", "board.html");
  const before = snapshot(target);
  const result = spawnSync(process.execPath, [distCliPath, target, "--out", out], {
    encoding: "utf8",
  });
  expect(snapshot(target)).toStrictEqual(before);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
  const html = readFileSync(out, "utf8");
  expect(html.length).toBeGreaterThan(0);
  return html;
}

function blockedBanner(html: string) {
  const banners = [...html.matchAll(/<section class="blocked-banner" role="alert">(.*?)<\/section>/gs)];
  expect(banners).toHaveLength(1);
  return banners[0]![1]!;
}

it("T1: keeps the original report during a review incident", () => {
  const state = parseTarget(createTarget().target);
  expect(state.featureBlocked).toBe(true);
  expect(state.stage).toBe("review");
  expect(state.integrationReports).toStrictEqual([original]);
});

it("T2: preserves report names in numeric order regardless of content", () => {
  const { target, reviews } = createTarget();
  addValidReports(reviews);
  expect(parseTarget(target).integrationReports).toStrictEqual(orderedReports);
});

it("T3: rejects malformed names and non-ASCII digits", () => {
  const { target, reviews } = createTarget();
  addInvalidNames(reviews);
  expect(parseTarget(target).integrationReports).toStrictEqual([original]);
});

it("T4: excludes directories, nested reports and reports from other features", () => {
  const { target, reviews } = createTarget();
  addDirectories(reviews);
  const state = parseTarget(target);
  expect(state.feature).toBe("login");
  expect(state.integrationReports).toStrictEqual([original]);
});

it("T5: ignores and preserves both valid and dangling symlinks", () => {
  const { target, reviews } = createTarget();
  addLinks(reviews);
  expect(parseTarget(target).integrationReports).toStrictEqual([original]);
});

it.each(["missing", "empty", "file"])("T6: stays blocked with reviews %s", (kind) => {
  const { target, reviews } = createTarget();
  rmSync(reviews, { recursive: true });
  if (kind === "empty") mkdirSync(reviews);
  if (kind === "file") writeFileSync(reviews, "");
  const state = parseTarget(target);
  expect(state.integrationReports).toStrictEqual([]);
  expect(state.featureBlocked).toBe(true);
});

it("T7: retains valid reports after recovery without blocking", () => {
  const state = parseTarget(recoveredTarget());
  expect(state.stage).toBe("done");
  expect(state.featureBlocked).toBe(false);
  expect(state.integrationReports).toStrictEqual([original, "reviews/integration-2.md"]);
});

it("T8: CLI lists only valid reports in order inside the blocked banner", () => {
  const { target, reviews } = createTarget();
  addValidReports(reviews);
  addInvalidNames(reviews);
  addDirectories(reviews);
  addLinks(reviews);
  const banner = blockedBanner(runCli(target));
  const lists = [...banner.matchAll(/<ul class="blocked-banner__reports">(.*?)<\/ul>/gs)];
  expect(lists).toHaveLength(1);
  const list = lists[0]![1]!;
  const paths = [...list.matchAll(/<li><code>([^<]*)<\/code><\/li>/g)].map((item) => item[1]);
  expect(paths).toStrictEqual(orderedReports);
  expect(list.match(/<li\b/g)).toHaveLength(orderedReports.length);
});

it("T9: CLI keeps the blocked banner without a list when only invalid entries remain", () => {
  const { target, reviews } = createTarget();
  rmSync(join(reviews, "integration-01.md"));
  writeFileSync(join(reviews, "integration-draft.md"), "");
  mkdirSync(join(reviews, "integration-07.md"));
  symlinkSync("missing.md", join(reviews, "integration-09.md"));
  const state = parseTarget(target);
  expect(state.integrationReports).toStrictEqual([]);
  expect(state.featureBlocked).toBe(true);
  expect(blockedBanner(runCli(target))).not.toContain('<ul class="blocked-banner__reports"');
});

it("T10: CLI renders done without a blocked banner or report list after recovery", () => {
  const html = runCli(recoveredTarget());
  expect(html).toContain('data-current-stage="done"');
  expect(html).not.toContain('<section class="blocked-banner"');
  expect(html).not.toContain('<ul class="blocked-banner__reports"');
});
