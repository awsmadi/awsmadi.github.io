#!/usr/bin/env node
// Prove the drift checker can fail. Each fixture tree pins one failure class
// the checker's history actually missed (see check-jsonld-drift.mjs header).
// Expectations assert the EXACT problem count, so a stale-state leak that
// adds extra findings fails whatever the page order (a blind review found
// the earlier order-dependent `absent` needle could stop catching the very
// stale-lastIndex bug its fixture is named after). "clean" carries a nested
// object with reordered keys on the sub page, so a checker that sorts only
// top-level keys turns clean red — deep sorting is pinned, not claimed.
//
// Hermetic: every fixture runs in a fresh copy under the system temp
// directory, with git discovery capped there (GIT_CEILING_DIRECTORIES), so
// no verdict depends on the clone the runner is started from (a shallow
// clone, a detached HEAD, an exported tree with no .git, or a stray
// repository above /tmp). The receipt fixtures get their own repository in
// that copy, built by the shape their expectation names; the rest have no
// repository and run the checker's git-free branches.
//
// Usage: node tools/fixtures/jsonld-drift/run.mjs   (exit 0 = all as expected)

import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";
import { tmpdir } from "node:os";
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const CHECKER = join(HERE, "../../check-jsonld-drift.mjs");
const TMP = realpathSync(tmpdir());
const PREFIX = join(TMP, "jsonld-fixture-");
// The user's global and system git config (hooks, a global excludes file)
// stays out: the -c flags below supply the identity a commit needs.
const ENV = { ...process.env, GIT_CEILING_DIRECTORIES: TMP, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete ENV[k];

function git(dir, ...args) {
  execFileSync("git", ["-C", dir, "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    env: ENV,
    stdio: ["ignore", "ignore", "pipe"],
  });
}
function addScript(dir) {
  mkdirSync(join(dir, "tools"), { recursive: true });
  writeFileSync(join(dir, "tools", "count.sh"), "#!/bin/sh\n");
}

// Repository shapes for the receipt fixtures.
const SHAPES = {
  // main tracks the script and is checked out.
  main(dir) {
    addScript(dir);
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "fixture");
  },
  // main tracks the script; HEAD is detached at an older commit without it.
  detached(dir) {
    git(dir, "init", "-q", "-b", "main");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "pages");
    addScript(dir);
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "script");
    git(dir, "checkout", "-q", "--detach", "HEAD~1");
  },
  // A CI-style checkout: origin/main tracks the script, no local main.
  originOnly(dir) {
    SHAPES.main(dir);
    git(dir, "update-ref", "refs/remotes/origin/main", "HEAD");
    git(dir, "checkout", "-q", "--detach");
    git(dir, "branch", "-q", "-D", "main");
  },
  // A feature branch that deletes the script while main still tracks it:
  // the links 404 once the branch lands.
  removes(dir) {
    SHAPES.main(dir);
    git(dir, "checkout", "-q", "-b", "feature");
    git(dir, "rm", "-q", "tools/count.sh");
    git(dir, "commit", "-q", "-m", "drop the script");
  },
  // The defect the branch rule exists for: the only branch is master.
  masterOnly(dir) {
    addScript(dir);
    git(dir, "init", "-q", "-b", "master");
    git(dir, "add", "-A");
    git(dir, "commit", "-q", "-m", "fixture");
  },
  // An uncommitted `git rm` on a feature branch: HEAD, main and the
  // merge-base all still track the script, only the working tree lacks it.
  // The checker runs pre-commit, so this is the shape it exists to catch.
  uncommittedOnBranch(dir) {
    SHAPES.main(dir);
    git(dir, "checkout", "-q", "-b", "feature");
    git(dir, "rm", "-q", "tools/count.sh");
  },
  // The same uncommitted `git rm` with main itself checked out.
  uncommittedOnMain(dir) {
    SHAPES.main(dir);
    git(dir, "rm", "-q", "tools/count.sh");
  },
  // A staged deletion (`git rm --cached`) that leaves the file on disk:
  // the index no longer lists the script, so the next plain commit drops
  // it although the working tree still shows it.
  stagedRemoval(dir) {
    SHAPES.main(dir);
    git(dir, "checkout", "-q", "-b", "feature");
    git(dir, "rm", "-q", "--cached", "tools/count.sh");
  },
  // Main drops the script after the fork and the feature branch drops it
  // too: the links 404 against main today (RECEIPT 404), and GONE must not
  // also fire claiming main still tracks it.
  mainDrops(dir) {
    SHAPES.main(dir);
    git(dir, "checkout", "-q", "-b", "feature");
    git(dir, "checkout", "-q", "main");
    git(dir, "rm", "-q", "tools/count.sh");
    git(dir, "commit", "-q", "-m", "main drops the script");
    git(dir, "checkout", "-q", "feature");
    git(dir, "rm", "-q", "tools/count.sh");
    git(dir, "commit", "-q", "-m", "feature drops the script too");
  },
  // A feature branch that keeps the script: clean, with the HEAD note.
  keeps(dir) {
    SHAPES.main(dir);
    git(dir, "checkout", "-q", "-b", "feature");
    git(dir, "commit", "-q", "--allow-empty", "-m", "work");
  },
  // A committed deletion written back to disk without `git add`: the copy
  // is untracked, so no commit made from here restores the script and a
  // push of this branch still drops it from main — GONE must fire.
  removesRestored(dir) {
    SHAPES.removes(dir);
    addScript(dir);
  },
};

const MOVING = 'note: receipts link the moving branch "main"';
const expect = {
  clean: { exit: 0 },
  drift: { exit: 1, needle: "DRIFT #person", count: 1 },
  duplicate: { exit: 1, needle: "DUPLICATE", count: 1 },
  "parse-then-clean": { exit: 1, needle: "PARSE ERROR   bad/index.html", count: 1, absent: "NO #" },
  unsitemapped: { exit: 1, needle: "NOT IN SITEMAP sub/index.html", count: 1 },
  // Three refs (RECEIPT SHAS), a short sha (RECEIPT REF), and two fake
  // 40-hex shas that are no ancestor of HEAD (RECEIPT 404 each): 4.
  receipts: { shape: "main", exit: 1, needle: "RECEIPT SHAS", needle2: "RECEIPT 404", count: 4 },
  // Links on the publish branch pass, with the moving-ref note.
  "receipts-main": { shape: "main", exit: 0, needle: MOVING, absent: "RECEIPT" },
  "receipts-main, detached HEAD": { tree: "receipts-main", shape: "detached", exit: 0, needle: MOVING, absent: "RECEIPT" },
  "receipts-main, origin/main only": { tree: "receipts-main", shape: "originOnly", exit: 0, needle: MOVING, absent: "RECEIPT" },
  "receipts-main, master only": { tree: "receipts-main", shape: "masterOnly", exit: 1, needle: "RECEIPT BRANCH", count: 1 },
  "receipts-main, branch removes the script": { tree: "receipts-main", shape: "removes", exit: 1, needle: "RECEIPT GONE", count: 1, absent: "resolve once this work reaches" },
  "receipts-main, uncommitted removal on a branch": { tree: "receipts-main", shape: "uncommittedOnBranch", exit: 1, needle: "RECEIPT GONE", count: 1, absent: "resolve once this work reaches" },
  "receipts-main, uncommitted removal on main": { tree: "receipts-main", shape: "uncommittedOnMain", exit: 1, needle: "RECEIPT GONE", count: 1 },
  "receipts-main, staged removal with the file on disk": { tree: "receipts-main", shape: "stagedRemoval", exit: 1, needle: "RECEIPT GONE", count: 1 },
  "receipts-main, main drops the script after the fork": { tree: "receipts-main", shape: "mainDrops", exit: 1, needle: "RECEIPT 404", count: 1, absent: ["RECEIPT GONE", "resolve once this work reaches"] },
  "receipts-main, branch keeps the script": { tree: "receipts-main", shape: "keeps", exit: 0, needle: 'note: HEAD is on "feature"', absent: "RECEIPT" },
  "receipts-main, committed deletion restored on disk": { tree: "receipts-main", shape: "removesRestored", exit: 1, needle: "RECEIPT GONE", count: 1 },
};

let bad = 0;
for (const [name, want] of Object.entries(expect)) {
  const dir = mkdtempSync(PREFIX);
  let code = 2;
  let out = "";
  try {
    cpSync(join(HERE, want.tree ?? name), dir, { recursive: true });
    if (want.shape) SHAPES[want.shape](dir);
    // spawnSync keeps stderr on success too, so notes are checkable on exit 0.
    const r = spawnSync(process.execPath, [CHECKER, dir], { encoding: "utf8", env: ENV });
    code = r.status ?? 2;
    out = (r.stdout || "") + (r.stderr || "");
  } catch (e) {
    out = `fixture setup failed: ${e.message}${e.stderr ? `\n${e.stderr}` : ""}`;
  } finally {
    // Remove only the directory mkdtemp made for this fixture.
    if (dir.startsWith(PREFIX) && !dir.slice(PREFIX.length).includes(sep)) rmSync(dir, { recursive: true, force: true });
  }
  const problems = [];
  if (code !== want.exit) problems.push(`exit ${code}, wanted ${want.exit}`);
  if (want.needle && !out.includes(want.needle)) problems.push(`missing "${want.needle}"`);
  if (want.needle2 && !out.includes(want.needle2)) problems.push(`missing "${want.needle2}"`);
  const absents = want.absent === undefined ? [] : Array.isArray(want.absent) ? want.absent : [want.absent];
  for (const a of absents) if (out.includes(a)) problems.push(`unexpected "${a}" present (stale state or a wrong finding)`);
  if (want.count !== undefined && !out.includes(`check-jsonld-drift: ${want.count} problem(s)`)) problems.push(`problem count != ${want.count}`);
  if (problems.length) {
    console.error(`FIXTURE FAIL ${name}: ${problems.join("; ")}\n--- output ---\n${out}`);
    bad++;
  } else {
    console.log(`fixture ok    ${name}`);
  }
}
if (bad) process.exit(1);
console.log("jsonld-drift fixtures: all expectations hold");
