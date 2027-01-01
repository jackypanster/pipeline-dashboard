import { spawnSync } from "node:child_process";
import {
  mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";

import { parsePipeline } from "../src/parse.js";

const paddedNull = " \t\nnull\n\t ";
const missingFeature = "no active feature: current.json.feature is missing or empty";
const malformed = /^no active feature: malformed current\.json \(.+\)$/s;
const emptyState = {
  repo: "",
  branch: "",
  feature: "",
  pr: null,
  stage: "prd",
  stageSource: "current.json",
  stageOrder: ["prd", "arch", "task", "impl", "review", "done"],
  cards: [],
  lanes: { todo: [], "in-progress": [], review: [], done: [], blocked: [] },
  journal: [],
  integrationReports: [],
  featureBlocked: false,
  liveStatus: null,
  nextCommand: null,
  by: null,
  warnings: [missingFeature],
};

function createTarget(raw: string) {
  const root = mkdtempSync(join(tmpdir(), "null-current-"));
  onTestFinished(() => rmSync(root, { recursive: true, force: true }));
  const target = join(root, "target");
  const pipeline = join(target, ".pipeline");
  mkdirSync(pipeline, { recursive: true });
  writeFileSync(join(pipeline, "current.json"), raw);
  return target;
}

function loginTarget() {
  const target = createTarget('{"repo":"r","branch":"main","feature":"login","stage":"task"}');
  const tasks = join(target, ".pipeline", "login", "tasks");
  mkdirSync(tasks, { recursive: true });
  writeFileSync(join(tasks, "01.md"), "---\nid: 01\ntitle: Add sign-in\nstatus: todo\n---\n");
  return target;
}

function snapshot(target: string) {
  return readdirSync(target, { recursive: true }).sort().map((name) => {
    const path = join(target, name);
    return [name, statSync(path).isDirectory() ? null : readFileSync(path)];
  });
}

function parseTarget(target: string) {
  const before = snapshot(target);
  const state = parsePipeline(join(target, ".pipeline"));
  expect(snapshot(target)).toStrictEqual(before);
  return state;
}

it.each([
  ["T1", "null"],
  ["T2", paddedNull],
  ["T3", "false"],
  ["T3", "0"],
  ["T3", '"null"'],
  ["T3", "[]"],
  ["T4", "{}"],
  ["T4", '{"repo":"r","stage":"impl"}'],
  ["T5", '{"feature":""}'],
  ["T5", '{"feature":null}'],
])("%s: returns the empty state for %j", (_, raw) => {
  expect(parseTarget(createTarget(raw))).toStrictEqual(emptyState);
});

it("T6: reports malformed JSON with the parser error", () => {
  expect(parseTarget(createTarget("{"))).toStrictEqual({
    ...emptyState,
    warnings: [expect.stringMatching(malformed)],
  });
});

it("T7: keeps the cached stage and todo card when login has no journal", () => {
  const card = {
    id: "01",
    title: "Add sign-in",
    status: "todo",
    attempts: 0,
    specRev: null,
    isBlocked: false,
  };
  expect(parseTarget(loginTarget())).toStrictEqual({
    ...emptyState,
    repo: "r",
    branch: "main",
    feature: "login",
    stage: "task",
    cards: [card],
    lanes: { ...emptyState.lanes, todo: [card] },
    warnings: ["no journal.md: stage and live status derived from current.json cache"],
  });
});

function runCli(target: string) {
  const out = join(target, "..", "board.html");
  const before = snapshot(target);
  const result = spawnSync(process.execPath, ["dist/cli.js", target, "--out", out], {
    encoding: "utf8",
  });
  expect(snapshot(target)).toStrictEqual(before);
  expect(result.status).toBe(0);
  expect(result.stdout).toBe("");
  expect(result.stderr).toBe("");
  return readFileSync(out, "utf8");
}

function expectEmptyBoard(html: string) {
  expect(html).toMatch(/<title>[^<]*no feature<\/title>/);
  expect(html).not.toContain("data-card-id");
  expect(html.match(/data-lane="/g)).toHaveLength(5);
  for (const lane of Object.keys(emptyState.lanes)) {
    expect(html).toContain(`data-lane="${lane}"`);
    expect(html).toContain(`No cards in ${lane}.`);
  }
}

it.each([
  ["T8", "null"],
  ["T9", paddedNull],
])("%s: CLI renders a missing-feature warning for %j", (_, raw) => {
  const html = runCli(createTarget(raw));
  expectEmptyBoard(html);
  expect(html).toContain(`<li>${missingFeature}</li>`);
  expect(html).not.toContain("malformed");
});

it("T10: CLI renders an empty board with malformed JSON details", () => {
  const html = runCli(createTarget("{"));
  expectEmptyBoard(html);
  expect(html).toMatch(/<li>no active feature: malformed current\.json \([^<]+\)<\/li>/);
  expect(html).not.toContain(missingFeature);
});

it("T10: CLI renders login and its card", () => {
  const html = runCli(loginTarget());
  expect(html).toMatch(/<title>[^<]*login<\/title>/);
  expect(html).toContain('data-card-id="01"');
  expect(html).toContain("<h3>Add sign-in</h3>");
  expect(html).not.toContain("no active feature");
});
