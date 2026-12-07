#!/usr/bin/env node
// Prove check-page-hygiene.mjs can fail, that it does not fail on the shapes
// a naive reader would flag, and that a run it cannot do is exit 2. Each
// must-flag tree pins one rule with an EXACT problem count (an extra or
// missing finding fails the fixture). "clean" carries the must-not-flag
// shapes: escapes in script, style, hrefs and a quoted data attribute
// holding ">"; JSON "}}", TOML brackets, an encoded curl URL, a printf
// format, a TODO and template braces inside a code mock and a kit .ui mock;
// an escaped HTML sample in prose; a breadcrumb and a stepper carrying
// aria-current outside the header nav; a footer phrase split by an inline
// tag; a nav sheet with its containment script; a case page whose Work menu
// card links the page itself; and a /workshop/ page beside a nav link
// written "/work".
//
// Hermetic: each case runs in a fresh copy under the system temp directory
// with git discovery capped there (GIT_CEILING_DIRECTORIES), so no verdict
// depends on the clone the runner starts from. A case's setup may add files
// that the Write tool cannot keep literally (a \uXXXX escape) or build a
// repository (the --history case).
//
// Usage: node tools/fixtures/page-hygiene/run.mjs   (exit 0 = all as expected)

import { spawnSync, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join, sep } from "node:path";
import { tmpdir } from "node:os";
import { cpSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const CHECKER = join(HERE, "../../check-page-hygiene.mjs");
const DENY = join(HERE, "denylist.txt");
const TMP = realpathSync(tmpdir());
const PREFIX = join(TMP, "hygiene-fixture-");
// The user's global and system git config (hooks, a global excludes file)
// stays out: the -c flags below supply the identity a commit needs.
const ENV = { ...process.env, GIT_CEILING_DIRECTORIES: TMP, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
for (const k of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE"]) delete ENV[k];
const BS = String.fromCharCode(92); // a backslash, built so no source text holds an escape

// History with a term only the past holds: commit 1 adds a file whose
// content names the term and a file whose path does; commit 2 drops both.
function termOnlyInHistory(dir) {
  git(dir, "init", "-q", "-b", "main");
  writeFileSync(join(dir, "old-notes.md"), "draft notes naming denied-sample-term\n");
  writeFileSync(join(dir, "denied-sample-term-notes.md"), "clean content\n");
  git(dir, "add", "-A");
  git(dir, "commit", "-q", "-m", "add notes");
  git(dir, "rm", "-q", "old-notes.md", "denied-sample-term-notes.md");
  git(dir, "commit", "-q", "-m", "drop notes");
}

function git(dir, ...args) {
  execFileSync("git", ["-C", dir, "-c", "user.name=fixture", "-c", "user.email=fixture@example.invalid", "-c", "commit.gpgsign=false", ...args], {
    env: ENV,
    stdio: ["ignore", "ignore", "pipe"],
  });
}

const expect = {
  clean: { args: ["--denylist", DENY], exit: 0, needles: ["4 pages clean", "clean against the denylist (2 terms)"] },
  aria: {
    exit: 1,
    count: 9,
    needles: [
      'ARIA-CURRENT  work/index.html: aria-current="true" on <a> in the nav',
      "NO CURRENT    work/index.html",
      "NO CURRENT    proof/index.html",
      "WRONG CURRENT proof/index.html",
      'ARIA-CURRENT  method/index.html: 2 nav elements carry aria-current="page"',
      'WRONG CURRENT method/index.html: aria-current="page" sits on the nav link to /proof/',
      'ARIA-CURRENT  work/case/index.html: 2 nav elements carry aria-current="page"',
      'WRONG CURRENT work/case/index.html: aria-current="page" sits on a menu link to /work/case/',
      // The title text mentions a mark; the link carries none.
      "NO CURRENT    work/titled/index.html: the nav link to /work/ is not",
    ],
  },
  encoded: { exit: 1, count: 3, needles: ['visible "%3A"', 'visible "%2F"'] },
  placeholder: {
    exit: 1,
    count: 5,
    needles: ['a bracketed fill-in "[Insert name]"', 'a bracketed fill-in "[TODO: link]"', "template braces", "lorem ipsum", 'a work-in-progress marker "TODO"'],
  },
  footer: { exit: 1, count: 2, needles: ["FOOTER        about/index.html: no <footer>", "FOOTER        index.html: the footer does not read"] },
  // The sheet is present, the script appears only inside a comment, and the
  // script file itself does not ship in this tree.
  navmodal: {
    exit: 1,
    count: 2,
    needles: [
      "NAV-MODAL     index.html: the page has the nav sheet but does not load /assets/nav-modal.js",
      "NAV-MODAL     assets/nav-modal.js is not published",
    ],
  },
  // The term as written (an href, llms.txt) and in encoded forms: a numeric
  // entity, split by a tag, percent-encoded, a JSON \u escape, and a
  // two-word term broken by <br>; plus a file whose name holds the term,
  // which must print redacted.
  denied: {
    args: ["--denylist", DENY],
    setup: (dir) => {
      writeFileSync(join(dir, "data.json"), `{"value": "denied${BS}u002dsample-term"}\n`);
      writeFileSync(join(dir, "denied-sample-term.txt"), "clean content\n");
    },
    exit: 1,
    count: 8,
    needles: [
      "DENIED        index.html: 1 match(es) for denylist line 4",
      "DENIED        llms.txt: 1 match(es) for denylist line 4",
      "DENIED        entity/index.html",
      "DENIED        tags/index.html",
      "DENIED        url/index.html",
      "DENIED        data.json",
      "DENIED        br/index.html: 1 match(es) for denylist line 5",
      "DENIED        [denied].txt: the path matches denylist line 4",
    ],
    // Findings name the list line, never the term itself.
    absent: "denied-sample-term",
  },
  // A closed nested mock is skipped and the prose after it is read again; a
  // mock root that never closes is reported, not silently swallowed.
  markup: {
    exit: 1,
    count: 2,
    needles: ['PLACEHOLDER   index.html: a work-in-progress marker "TODO"', "MARKUP        broken/index.html"],
    absent: "inside the mock",
  },
  // A term only the history carries: committed, then deleted. The working
  // tree is clean, so only --history finds it, at the commit that added it.
  history: {
    args: ["--denylist", DENY, "--history"],
    setup: termOnlyInHistory,
    exit: 1,
    count: 2,
    needles: [":old-notes.md: 1 match(es) for denylist line 4", ":[denied]-notes.md: the path matches denylist line 4"],
    absent: "denied-sample-term",
  },
  "history, mode off": { tree: "history", args: ["--denylist", DENY], setup: termOnlyInHistory, exit: 0, needles: ["1 pages clean"] },
  // A shallow clone holds part of what a push publishes: cannot run.
  "history, shallow clone": {
    tree: "history",
    args: ["--denylist", DENY, "--history"],
    setup: (dir) => {
      termOnlyInHistory(dir);
      const clone = join(dir, "shallow");
      execFileSync("git", ["clone", "-q", "--depth", "1", `file://${dir}`, clone], { env: ENV, stdio: ["ignore", "ignore", "pipe"] });
      return clone;
    },
    exit: 2,
    needles: ["this clone is shallow"],
  },
  // Runs the checker cannot do are exit 2, never a finding.
  "cannot run: root is a file": { inPlace: join(HERE, "clean/index.html"), exit: 2, needles: ["is not a directory"] },
  "cannot run: denylist is a directory": { inPlace: join(HERE, "clean"), args: ["--denylist", HERE], exit: 2, needles: ["is not a file"] },
  "cannot run: denylist matches the empty string": {
    inPlace: join(HERE, "clean"),
    args: ["--denylist", join(HERE, "denylist-empty.txt")],
    exit: 2,
    needles: ["denylist line 3 matches the empty string"],
  },
  "cannot run: denylist line is not a regular expression": {
    inPlace: join(HERE, "clean"),
    args: ["--denylist", join(HERE, "denylist-invalid.txt")],
    exit: 2,
    needles: ["denylist line 3 is not a valid regular expression"],
    // The engine's own message would quote the pattern.
    absent: "denied (sample",
  },
  "cannot run: --history without a denylist": { inPlace: join(HERE, "clean"), args: ["--history"], exit: 2, needles: ["--history needs a denylist"] },
};

let bad = 0;
for (const [name, want] of Object.entries(expect)) {
  let dir = null;
  let code = 2;
  let out = "";
  try {
    let root = want.inPlace;
    if (!root) {
      dir = mkdtempSync(PREFIX);
      cpSync(join(HERE, want.tree ?? name), dir, { recursive: true });
      // A setup may return another root inside the case's directory.
      root = (want.setup && want.setup(dir)) || dir;
    }
    const r = spawnSync(process.execPath, [CHECKER, root, ...(want.args || [])], { encoding: "utf8", env: ENV });
    code = r.status ?? 2;
    out = (r.stdout || "") + (r.stderr || "");
  } catch (e) {
    out = `fixture setup failed: ${e.message}${e.stderr ? `\n${e.stderr}` : ""}`;
  } finally {
    // Remove only the directory mkdtemp made for this case.
    if (dir && dir.startsWith(PREFIX) && !dir.slice(PREFIX.length).includes(sep)) rmSync(dir, { recursive: true, force: true });
  }
  const problems = [];
  if (code !== want.exit) problems.push(`exit ${code}, wanted ${want.exit}`);
  for (const n of want.needles || []) if (!out.includes(n)) problems.push(`missing "${n}"`);
  if (want.absent && out.toLowerCase().includes(want.absent)) problems.push(`"${want.absent}" present in the output`);
  if (want.count !== undefined && !out.includes(`check-page-hygiene: ${want.count} problem(s)`)) problems.push(`problem count != ${want.count}`);
  if (problems.length) {
    console.error(`FIXTURE FAIL ${name}: ${problems.join("; ")}\n--- output ---\n${out}`);
    bad++;
  } else {
    console.log(`fixture ok    ${name}`);
  }
}
if (bad) process.exit(1);
console.log("page-hygiene fixtures: all expectations hold");
