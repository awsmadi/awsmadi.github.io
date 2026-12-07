#!/usr/bin/env node
// Guard against hand-copy drift of the shared JSON-LD entity nodes, against
// the receipts drifting out from under the pages that cite them, and against
// build-process scaffolding reaching published HTML.
//
// Why (history, each clause measured by a blind review on 2026-12-01): the
// site has no build step, so the WebSite (#site) and Person (#person) nodes
// are hand-copied into every page's ld+json @graph. The copies drifted; then
// the checker itself was found wanting, in rounds: shared global-regex state
// mis-attributed one page's parse error to the next; only the last copy per
// @id was compared (JSON-LD merges by @id); keys were sorted only at the top
// level; the page list was hand-kept, then sitemap-derived (silently skipping
// unsitemapped pages), then walk-derived with a hand-kept skip list (the same
// problem moved); sitemap parsing was string surgery; fixture mode was a
// string compare that a symlinked spelling could flip; the receipt check
// proved local object presence, not link-level reachability; and the
// "cannot run" cases were reported as findings instead of exit 2.
//
// What it checks now:
//   1. Page set = union of the sitemap's pages and the PUBLISHABLE on-disk
//      index.html set (git ls-files -co --exclude-standard, which is exactly
//      what a push publishes, minus tools/, whose fixture trees are planted
//      test input; a fixture tree with no git falls back to a readdir walk).
//      A publishable index.html page missing from the sitemap FAILS (other
//      .html files such as 404.html are not sitemap candidates); a sitemap
//      entry whose file does not exist FAILS (existsSync, so non-index.html
//      sitemap entries are judged by the file itself).
//   2. Every page holds exactly one full copy each of #person and #site,
//      byte-identical to the landing's after dropping mainEntityOfPage
//      (landing-only) and sorting keys AT EVERY DEPTH.
//   3. Receipts: every blob-linked tools/count.sh link uses ONE ref, and
//      that ref is either a 40-hex sha that (when the root is a git
//      repository) is an ANCESTOR OF HEAD, or the publish branch "main".
//      A sha pin is immutable but resolves only if the history it sits in
//      is pushed; a squash publish drops every pre-publish sha, so the
//      2026-12-03 council round linked "main" while the publish-history
//      choice is open (main resolves after either a squash or a
//      full-history push, but it moves: once published, pin the published
//      commit's sha). A "main" link needs a main branch, local or
//      origin/main (a plain first push of a repository whose only branch
//      has another name publishes that name, and every main link 404s;
//      this repo's branch was "master" when the links were cut), and that
//      branch must track tools/count.sh (when it does not, RECEIPT 404 is
//      the one finding: nothing is left on main for a checkout to remove,
//      so RECEIPT GONE stays quiet). The branch is read, not HEAD, so a
//      detached HEAD or a feature branch is judged by what the links will
//      serve. Whether THIS CHECKOUT still carries the script is read from
//      the file on disk AND the index — git ls-files -c lists it
//      (tracked, or staged for add, and not staged for removal) — never
//      from HEAD alone, because the check runs before the commit: an
//      uncommitted `git rm` already flags RECEIPT GONE. An untracked copy
//      does not count as carried: neither `git commit` nor `git commit -a`
//      commits an untracked file, and a push publishes only commits, so a
//      committed deletion restored on disk untracked, and a staged
//      `git rm --cached` with the file left on disk, flag GONE too. GONE
//      fires only when main tracks the script, the checkout lacks it, and
//      the merge-base of HEAD and main had it. A root that is a git repo
//      but cannot answer (shallow clone, git missing, a failed ls-files)
//      is exit 2, never a finding; so is any
//      unexpected error. A fixture root with no git runs only the
//      git-free receipt branches.
//   4. Scaffolding: published pages must not carry build comments
//      ("<!-- type:") — the class two reviews found shipping process notes.
//
// Usage: node tools/check-jsonld-drift.mjs [root]
//   root defaults to the repository root (this script's parent directory,
//   both sides realpath-resolved); pass a fixture tree to test the checker
//   (see tools/fixtures/jsonld-drift/run.mjs).
//   Exit 0 = clean, 1 = findings, 2 = cannot run.

import { readFileSync, readdirSync, existsSync, statSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";

// An unexpected error (an unreadable root, a bad argument) is "cannot run",
// never a finding. Registered before anything below can throw.
process.on("uncaughtException", (e) => fail2(`cannot run: ${e && e.stack ? e.stack : e}`));

const DEFAULT_ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
const ROOT = process.argv[2] ? realpathSync(resolve(process.argv[2])) : DEFAULT_ROOT;
const FIXTURE_MODE = ROOT !== DEFAULT_ROOT;
const ORIGIN = "https://awsmadi.github.io/";
const IDS = {
  person: "https://awsmadi.github.io/#person",
  site: "https://awsmadi.github.io/#site",
};

function fail2(msg) {
  console.error(`check-jsonld-drift: ${msg}`);
  process.exit(2);
}

function git(args) {
  // Returns { ok, out } — ok false when git is missing or the call failed.
  try {
    return { ok: true, out: execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }) };
  } catch {
    return { ok: false, out: "" };
  }
}

function pagesFromSitemap() {
  let xml;
  try {
    xml = readFileSync(join(ROOT, "sitemap.xml"), "utf8");
  } catch (e) {
    fail2(`cannot read sitemap.xml under ${ROOT}: ${e.code || e}`);
  }
  const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  if (locs.length === 0) fail2("sitemap.xml lists no <loc> entries");
  const pages = new Set();
  for (const u of locs) {
    let url;
    try {
      url = new URL(u);
    } catch {
      fail2(`sitemap <loc> is not a URL: ${u}`);
    }
    if (url.origin + "/" !== ORIGIN) fail2(`sitemap <loc> has a foreign origin: ${u}`);
    let p = url.pathname.slice(1);
    if (!p.endsWith(".html")) {
      if (p !== "" && !p.endsWith("/")) p += "/";
      p += "index.html";
    }
    pages.add(p);
  }
  return pages;
}

// The publishable page set. In a git root this is exactly what a push
// publishes (tracked + untracked-unignored index.html files). A fixture
// tree without git gets a plain walk (fixtures carry no ignored debris).
function pagesOnDisk() {
  const ls = git(["ls-files", "-co", "--exclude-standard", "--", "*index.html"]);
  if (ls.ok) {
    return new Set(ls.out.split("\n").filter(Boolean).filter((p) => !p.startsWith("tools/")));
  }
  const out = new Set();
  const walk = (dir) => {
    for (const name of readdirSync(join(ROOT, dir))) {
      const rel = dir ? `${dir}/${name}` : name;
      const st = statSync(join(ROOT, rel));
      if (st.isDirectory()) walk(rel);
      else if (name === "index.html") out.add(rel);
    }
  };
  walk("");
  return out;
}

function collect(tree, id, out) {
  if (Array.isArray(tree)) {
    for (const v of tree) collect(v, id, out);
  } else if (tree && typeof tree === "object") {
    if (tree["@id"] === id && Object.keys(tree).length > 1) out.push(tree);
    for (const v of Object.values(tree)) collect(v, id, out);
  }
}

function nodes(relPath) {
  let html;
  try {
    html = readFileSync(join(ROOT, relPath), "utf8");
  } catch {
    return { missing: true };
  }
  const re = /<script type="application\/ld\+json">([\s\S]*?)<\/script>/g;
  const found = { person: [], site: [], scaffold: html.includes("<!-- type:") };
  let m;
  while ((m = re.exec(html)) !== null) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch (e) {
      return { parseError: String(e), scaffold: found.scaffold };
    }
    collect(data, IDS.person, found.person);
    collect(data, IDS.site, found.site);
  }
  return found;
}

// Sort object keys at every depth (arrays keep their order: sameAs and
// @graph order are content). Returns the canonical JSON text.
function deepSort(v) {
  if (Array.isArray(v)) return v.map(deepSort);
  if (v && typeof v === "object") {
    const o = {};
    for (const k of Object.keys(v).sort()) o[k] = deepSort(v[k]);
    return o;
  }
  return v;
}

function canon(node) {
  const copy = { ...node };
  const hadMEOP = "mainEntityOfPage" in copy;
  delete copy.mainEntityOfPage;
  return { text: JSON.stringify(deepSort(copy)), hadMEOP };
}

let failed = 0;
const flag = (msg) => {
  console.error(msg);
  failed++;
};

// 1. Page set, both directions.
const sitePages = pagesFromSitemap();
const diskPages = pagesOnDisk();
for (const p of diskPages) if (!sitePages.has(p)) flag(`NOT IN SITEMAP ${p} (publishable; the drift check would silently skip it)`);
for (const p of sitePages) if (!existsSync(join(ROOT, p))) flag(`NOT ON DISK   ${p} (listed in sitemap.xml)`);
const pages = [...new Set([...sitePages, ...diskPages])].sort();

// 2. Entity copies against the landing.
if (!pages.includes("index.html")) fail2("neither sitemap nor disk has the landing (index.html)");
const base = nodes("index.html");
if (base.missing) fail2("index.html is missing on disk");
if (base.parseError) fail2(`index.html ld+json parse error: ${base.parseError}`);
if (base.person.length !== 1 || base.site.length !== 1)
  fail2(`the landing must hold exactly one #person and one #site copy (found ${base.person.length}/${base.site.length})`);
const baseCanon = { person: canon(base.person[0]), site: canon(base.site[0]) };

for (const page of pages) {
  const n = nodes(page);
  if (n.missing) continue; // already flagged NOT ON DISK
  if (n.scaffold) flag(`SCAFFOLD      ${page}: a "<!-- type:" build comment ships in published HTML`);
  if (n.parseError) {
    flag(`PARSE ERROR   ${page}: ${n.parseError}`);
    continue;
  }
  for (const key of ["person", "site"]) {
    const copies = n[key];
    if (copies.length === 0) {
      flag(`NO #${key}     ${page}`);
      continue;
    }
    if (copies.length > 1)
      flag(`DUPLICATE     ${page}: ${copies.length} #${key} copies (JSON-LD merges by @id; keep one)`);
    for (const node of copies) {
      const c = canon(node);
      if (c.text !== baseCanon[key].text) flag(`DRIFT #${key}  ${page} differs from index.html`);
      else if (c.hadMEOP && page !== "index.html")
        flag(`EXTRA KEY     ${page}: #${key} carries mainEntityOfPage (landing-only key)`);
    }
  }
}

// 3. Receipts. Git-free branches run everywhere; the ancestor and branch
// checks run only where the root is a git repository, and a repo that
// cannot answer is exit 2 (a shallow clone or missing git must never pass
// OR fail).
const PUBLISH_BRANCH = "main";
let receiptMode = "no receipts";
{
  const carriers = [...pages.filter((p) => existsSync(join(ROOT, p))), "llms.txt"];
  const refs = new Map();
  for (const f of carriers) {
    let t;
    try {
      t = readFileSync(join(ROOT, f), "utf8");
    } catch {
      continue;
    }
    for (const m of t.matchAll(/github\.com\/awsmadi\/awsmadi\.github\.io\/blob\/([^/]+)\/tools\/count\.sh/g)) {
      if (!refs.has(m[1])) refs.set(m[1], []);
      refs.get(m[1]).push(f);
    }
  }
  if (refs.size > 1)
    flag(`RECEIPT SHAS  count.sh links use ${refs.size} different refs: ${[...refs.keys()].join(", ")}`);
  const valid = [];
  let branchLinked = null;
  for (const [ref, files] of refs) {
    if (ref === PUBLISH_BRANCH) branchLinked = files;
    else if (!/^[0-9a-f]{40}$/.test(ref))
      flag(`RECEIPT REF   count.sh link uses ref "${ref}" (${files.join(", ")}); link the publish branch "${PUBLISH_BRANCH}" or pin a full commit sha`);
    else valid.push([ref, files]);
  }
  const isRepo = git(["rev-parse", "--git-dir"]).ok;
  if (isRepo) {
    if (git(["rev-parse", "--is-shallow-repository"]).out.trim() === "true")
      fail2("this clone is shallow; receipt ancestry cannot be verified");
    for (const [sha, files] of valid) {
      const anc = git(["merge-base", "--is-ancestor", sha, "HEAD"]);
      if (!anc.ok)
        flag(`RECEIPT 404   ${sha} is not an ancestor of HEAD (linked from ${files.join(", ")}); the blob URL will not resolve from the pushed history`);
      else if (!git(["cat-file", "-e", `${sha}:tools/count.sh`]).ok)
        flag(`RECEIPT 404   ${sha}:tools/count.sh does not exist at that commit (linked from ${files.join(", ")})`);
    }
    let branchRef = null;
    if (branchLinked) {
      // The links resolve against the branch they name, not the checkout:
      // a detached HEAD or a feature branch reads what main will serve. A
      // CI-style clone may carry only origin/main, which counts too.
      branchRef = [`refs/heads/${PUBLISH_BRANCH}`, `refs/remotes/origin/${PUBLISH_BRANCH}`].find(
        (r) => git(["show-ref", "--verify", "--quiet", r]).ok,
      ) ?? null;
      const mainTracks = branchRef !== null && git(["cat-file", "-e", `${branchRef}:tools/count.sh`]).ok;
      if (!branchRef)
        flag(`RECEIPT BRANCH count.sh links name "${PUBLISH_BRANCH}" but the repository has no ${PUBLISH_BRANCH} branch, local or origin (linked from ${branchLinked.join(", ")}); a plain first push publishes the current branch name and every link 404s`);
      else if (!mainTracks)
        flag(`RECEIPT 404   ${branchRef} does not track tools/count.sh (linked on ${PUBLISH_BRANCH} from ${branchLinked.join(", ")})`);
      // This checkout's own work can break the links once it lands: the
      // checkout lacks the script although the point it left main from
      // had it (a rename or a delete, committed or not). "Carries" means
      // the file is on disk AND in the index — git ls-files -c lists it
      // (tracked, or staged for add, and not staged for removal) — never
      // HEAD alone, because this check runs before the commit: an
      // uncommitted `git rm` must already trip it. An untracked copy does
      // not count: neither `git commit` nor `git commit -a` commits an
      // untracked file, and a push publishes only commits, so a committed
      // deletion restored on disk untracked, and a staged `git rm --cached`
      // with the file left on disk, must trip it too. A detached HEAD at an
      // older commit, or a stale branch, never had it at its merge-base,
      // so neither trips this; and when main itself no longer tracks the
      // script, RECEIPT 404 above is the finding and GONE stays quiet
      // (nothing is left on main for this checkout to remove). An ls-files
      // failure is git not answering: exit 2, never a finding.
      const lsIndex = git(["ls-files", "-c", "--", "tools/count.sh"]);
      if (!lsIndex.ok) fail2("git ls-files failed, so whether this checkout carries tools/count.sh cannot be read");
      const checkoutCarries = existsSync(join(ROOT, "tools/count.sh")) && lsIndex.out.split("\n").includes("tools/count.sh");
      if (mainTracks && !checkoutCarries) {
        const forkPoint = git(["merge-base", "HEAD", branchRef]);
        if (forkPoint.ok && git(["cat-file", "-e", `${forkPoint.out.trim()}:tools/count.sh`]).ok)
          flag(`RECEIPT GONE  this checkout removes tools/count.sh, which ${PUBLISH_BRANCH} still tracks (linked from ${branchLinked.join(", ")}); once this work reaches ${PUBLISH_BRANCH}, every link 404s`);
      }
      console.error(`note: receipts link the moving branch "${PUBLISH_BRANCH}"; once published, pin the published commit's full sha`);
      // The resolve-once-this-reaches-main note holds only for a checkout
      // that still carries the script; beside RECEIPT GONE, or beside a
      // 404 on a main that dropped the script while this branch dropped
      // it too, it would be false.
      const head = git(["symbolic-ref", "--quiet", "--short", "HEAD"]);
      if (checkoutCarries && head.ok && head.out.trim() !== PUBLISH_BRANCH)
        console.error(`note: HEAD is on "${head.out.trim()}"; the ${PUBLISH_BRANCH} links resolve once this work reaches ${PUBLISH_BRANCH}`);
    }
    if (existsSync(join(ROOT, "tools/count.sh")) && refs.size === 0)
      flag("RECEIPT NONE  no page links tools/count.sh, but the script exists");
    if (refs.size > 0) receiptMode = branchLinked ? `receipts on ${PUBLISH_BRANCH} (${branchRef ?? "no branch"} tracks the script)` : "receipts ancestor-verified";
  } else if (!FIXTURE_MODE) {
    fail2("the root is not a git repository, so receipt ancestry cannot be verified");
  } else if (valid.length > 0 || branchLinked) {
    console.error(`note: ${valid.length + (branchLinked ? 1 : 0)} receipt ref(s) not checked against git (fixture tree has no git)`);
  }
}

if (failed) {
  console.error(`check-jsonld-drift: ${failed} problem(s)`);
  process.exit(1);
}
console.log(
  `check-jsonld-drift: ${pages.length} pages (sitemap ∪ publishable disk), #person and #site identical, no scaffolding${FIXTURE_MODE ? "" : `, ${receiptMode}`}`,
);
