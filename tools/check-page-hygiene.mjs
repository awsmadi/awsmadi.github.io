#!/usr/bin/env node
// Guard the published pages against text and markup regressions that this
// site's review rounds found and that neither check-jsonld-drift.mjs nor the
// design checker sees.
//
//   ARIA-CURRENT  inside the header nav, every aria-current value is "page"
//                 and at most one element carries it; a page whose section
//                 has a top-level nav link (a.nav__link) marks exactly that
//                 link (NO CURRENT / WRONG CURRENT), so a case page marks
//                 Work, not its card in the Work menu. The kit draws the
//                 current-page bar only for [aria-current="page"]; the four
//                 case pages shipped "true" and lost the bar with no error
//                 (council round, 2026-12-03). aria-current outside the
//                 header (a breadcrumb's crumb, a stepper's step) is valid
//                 ARIA with other meanings and is not read.
//   ENCODED TEXT  no percent-encoding (%3A, %2F, %20, ...) in visible prose.
//                 /proof/ showed its receipts as raw query strings
//                 (q=repo%3Aaws-cloudformation%2F...). Hrefs keep their exact
//                 encoding, so attributes are never read.
//   PLACEHOLDER   no template residue in visible prose: a bracketed fill-in
//                 such as [Insert name], {{ name }}, [object Object], lorem
//                 ipsum, or TODO / TBD / FIXME. Code mocks use bare brackets
//                 ([package], arrays), so only fill-in words count inside
//                 brackets.
//                 Both text rules read prose only. Code and mock surfaces
//                 (pre, code, kbd, samp, and the kit's .ui / .ui-* mock
//                 components) show real command output, diffs and URLs as
//                 they are, so their text is skipped; a mock element that
//                 never closes is its own finding (MARKUP), never a silent
//                 skip of the rest of the page.
//   FOOTER        every page's footer reads "All opinions are my own." (an
//                 owner ruling for every page).
//   NAV-MODAL     a page with the nav sheet (a .nav__toggle in the header nav)
//                 loads /assets/nav-modal.js, which
//                 makes the rest of the page inert while the sheet is open
//                 (council round); a page that drops the tag loses that
//                 containment with no error.
//   DENIED        no term from the local denylist, read anywhere in a
//                 published file, attributes and links included, as written
//                 and in the decoded forms a term can take (entities with
//                 curly quotes folded, tags removed, %-escapes, \uXXXX
//                 escapes). The list lives in tools/denylist.local.txt, which
//                 is gitignored on purpose: the terms it denies must not ship
//                 in the public tree it guards, so findings and errors name
//                 the list line, never the term. One case-insensitive regular
//                 expression per line and '#' comments; each line is trimmed
//                 (write \s for an edge space), and a line that matches the
//                 empty string is refused. With no list the rule is skipped
//                 and says so; a list that git would publish is itself a
//                 finding. --history also reads every blob that any commit
//                 holds (HISTORY), since a full-history push publishes all of
//                 them; it reports the oldest commit holding each match.
//
// File set: what a push publishes (git ls-files -co --exclude-standard), minus
// listed paths that are not readable files on disk; a fixture root outside
// any git repository falls back to a walk that skips .git. The page rules
// read the site's .html pages (assets/ is the design kit and tools/ holds
// fixtures with planted positives, so both are skipped), and ARIA-CURRENT,
// FOOTER and NAV-MODAL apply to full documents (an <html> element outside
// comments and scripts). DENIED reads every published file except known
// binary types, kit, tools/ and dotfiles such as .gitignore included, so an
// unknown text type is read rather than skipped.
//
// Usage: node tools/check-page-hygiene.mjs [root] [--denylist <file>] [--history]
//   root defaults to the repository root; a different root is fixture mode,
//   which reads a denylist only when --denylist names one.
//   Exit 0 = clean, 1 = findings, 2 = cannot run (bad arguments, an
//   unreadable root or list, git unable to answer, or any unexpected error).
//   Fixtures: node tools/fixtures/page-hygiene/run.mjs

import { readFileSync, readdirSync, statSync, existsSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync, spawnSync } from "node:child_process";
import { join, resolve, relative, sep } from "node:path";

function fail2(msg) {
  console.error(`check-page-hygiene: ${msg}`);
  process.exit(2);
}
// An unexpected error is "cannot run", never a finding; the stack names the line.
process.on("uncaughtException", (e) => fail2(`cannot run: ${e && e.stack ? e.stack : e}`));

const DEFAULT_ROOT = realpathSync(fileURLToPath(new URL("..", import.meta.url)));
let rootArg = null;
let denyArg = null;
let HISTORY = false;
{
  const argv = process.argv.slice(2);
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--denylist") {
      denyArg = argv[++i];
      if (!denyArg) fail2("--denylist needs a file");
    } else if (argv[i] === "--history") HISTORY = true;
    else if (argv[i].startsWith("--")) fail2(`unknown option ${argv[i]}`);
    else if (rootArg === null) rootArg = argv[i];
    else fail2(`unexpected argument ${argv[i]}`);
  }
}
let ROOT;
try {
  ROOT = rootArg ? realpathSync(resolve(rootArg)) : DEFAULT_ROOT;
} catch (e) {
  fail2(`cannot resolve root ${rootArg}: ${e.code || e}`);
}
if (!statSync(ROOT).isDirectory()) fail2(`root ${ROOT} is not a directory`);
const FIXTURE_MODE = ROOT !== DEFAULT_ROOT;
const DENYLIST = denyArg ? resolve(denyArg) : FIXTURE_MODE ? null : join(DEFAULT_ROOT, "tools", "denylist.local.txt");
const ORIGIN = "https://awsmadi.github.io";
const OPINIONS = "All opinions are my own.";
const NAV_MODAL = "/assets/nav-modal.js";
const BINARY_EXT = /\.(png|jpe?g|gif|webp|avif|ico|bmp|tiff?|woff2?|ttf|otf|eot|pdf|zip|gz|br|mp4|webm|mov|mp3|wav|ogg)$/i;

function git(args) {
  try {
    return { ok: true, out: execFileSync("git", ["-C", ROOT, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], maxBuffer: 1 << 30 }) };
  } catch {
    return { ok: false, out: "" };
  }
}
// The exit status of a git call, for commands whose "no" is exit 1 and whose
// "cannot answer" is anything else (check-ignore: 0 ignored, 1 not, 128 error).
const gitStatus = (args) => spawnSync("git", ["-C", ROOT, ...args], { stdio: "ignore" }).status;

const isFile = (p) => {
  try {
    return statSync(join(ROOT, p)).isFile();
  } catch {
    return false;
  }
};

// What a push would publish: tracked plus untracked-unignored files. A
// fixture tree outside git gets a plain walk.
function publishable() {
  let files;
  const ls = git(["ls-files", "-z", "-co", "--exclude-standard"]);
  if (ls.ok) {
    files = ls.out.split("\0").filter(Boolean);
  } else {
    files = [];
    const walk = (dir) => {
      for (const name of readdirSync(join(ROOT, dir))) {
        if (name === ".git") continue;
        const rel = dir ? `${dir}/${name}` : name;
        let st;
        try {
          st = statSync(join(ROOT, rel));
        } catch {
          continue; // a dangling link publishes nothing readable
        }
        if (st.isDirectory()) walk(rel);
        else files.push(rel);
      }
    };
    walk("");
  }
  return files.filter((p) => isFile(p)).sort();
}

// The forms a denied term can take in published text: as written, with
// entities decoded (curly quotes folded to straight), with tags removed so
// markup inside a name cannot split it, with %-escapes decoded (and + read
// as a space, as in a query string), and with \uXXXX escapes decoded (JSON,
// JS). A term counts once per file, at its highest count over the forms.
function variants(raw) {
  const ent = decode(raw).replace(/[‘’]/g, "'").replace(/[“”]/g, '"');
  return [
    raw,
    ent,
    // tags removed two ways: joined ("sam<b>pl</b>e") and as word breaks
    // ("First<br>Last" reads "First Last"); the count is the max, so an
    // extra form only adds coverage
    decode(raw.replace(/<[^>]*>/g, "")).replace(/[‘’]/g, "'").replace(/\s+/g, " "),
    decode(raw.replace(/<[^>]*>/g, " ")).replace(/[‘’]/g, "'").replace(/\s+/g, " "),
    ent.replace(/(?:%[0-9A-Fa-f]{2})+/g, (m) => { try { return decodeURIComponent(m); } catch { return m; } }).replace(/\+/g, " "),
    raw.replace(/\\u([0-9A-Fa-f]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))),
  ];
}
function denyCount(re, forms) {
  let n = 0;
  for (const f of forms) n = Math.max(n, [...f.matchAll(re)].length);
  return n;
}

// --history: every blob any commit holds, not only the working tree, since
// a full-history push publishes all of them. Each distinct blob is read
// once (git cat-file --batch) and reported at the oldest commit holding it,
// by commit, path and list line, never by term.
function historyScan(deny) {
  if (!git(["rev-parse", "--git-dir"]).ok) fail2("--history needs a git repository");
  // A shallow clone holds only part of what a push would publish; reading it
  // would report "clean" for history it never saw.
  if (git(["rev-parse", "--is-shallow-repository"]).out.trim() !== "false")
    fail2("this clone is shallow (or git cannot say), so --history cannot read the history a push would publish");
  const revs = git(["rev-list", "--all", "--reverse"]);
  if (!revs.ok) fail2("git rev-list --all could not answer");
  const commits = revs.out.split("\n").filter(Boolean);
  const blobs = new Map();
  const paths = new Map(); // every path history holds, with the oldest commit holding it
  for (const c of commits) {
    const tree = git(["ls-tree", "-r", "-z", c]);
    if (!tree.ok) fail2(`cannot list the tree of ${c.slice(0, 12)}`);
    for (const entry of tree.out.split("\0").filter(Boolean)) {
      const tab = entry.indexOf("\t");
      const [, type, sha] = entry.slice(0, tab).split(" ");
      const path = entry.slice(tab + 1);
      if (!paths.has(path)) paths.set(path, c);
      if (type === "blob" && !BINARY_EXT.test(path) && !blobs.has(sha)) blobs.set(sha, { path, commit: c });
    }
  }
  // A path can carry a term too; the finding line is redacted by flag().
  for (const [path, c] of paths)
    for (const d of deny)
      if (denyCount(d.re, [path])) flag(`HISTORY       ${c.slice(0, 12)}:${path}: the path matches denylist line ${d.line}`);
  if (blobs.size === 0) return { commits: commits.length, blobs: 0 };
  const out = execFileSync("git", ["-C", ROOT, "cat-file", "--batch"], { input: `${[...blobs.keys()].join("\n")}\n`, maxBuffer: 2 ** 30 });
  let i = 0;
  let read = 0;
  while (i < out.length) {
    const nl = out.indexOf(10, i);
    const [sha, type, size] = out.subarray(i, nl).toString().split(" ");
    if (type !== "blob") fail2(`git cat-file did not return a blob for ${sha}`);
    const body = out.subarray(nl + 1, nl + 1 + Number(size));
    i = nl + 1 + Number(size) + 1;
    read++;
    if (body.includes(0)) continue; // binary content under a text-looking name
    const forms = variants(body.toString("utf8"));
    const where = blobs.get(sha);
    for (const d of deny) {
      const n = denyCount(d.re, forms);
      if (n) flag(`HISTORY       ${where.commit.slice(0, 12)}:${where.path}: ${n} match(es) for denylist line ${d.line}`);
    }
  }
  if (read !== blobs.size) fail2(`git cat-file returned ${read} of ${blobs.size} blobs`);
  return { commits: commits.length, blobs: blobs.size };
}

const NAMED = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", percnt: "%",
  rsquo: "’", lsquo: "‘", rdquo: "”", ldquo: "“", mdash: "—", ndash: "–", middot: "·", hellip: "…",
};
function decode(s) {
  return s.replace(/&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (m, e) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return NAMED[e.toLowerCase()] ?? m;
  });
}

const tagName = (tag) => (tag.match(/^<\/?([A-Za-z][A-Za-z0-9-]*)/) || [, "?"])[1].toLowerCase();

// The attributes of one tag, read in order and honoring quotes, so text
// inside one attribute's value is never read as another attribute. The
// first occurrence of a name wins, as in a browser.
function attrs(tag) {
  const out = {};
  const head = tag.match(/^<\/?[A-Za-z][A-Za-z0-9-]*/);
  if (!head) return out;
  let i = head[0].length;
  const n = tag.length;
  while (i < n) {
    while (i < n && /\s/.test(tag[i])) i++;
    if (i >= n || tag[i] === ">") break;
    if (tag[i] === "/" || tag[i] === '"' || tag[i] === "'" || tag[i] === "=") {
      i++;
      continue;
    }
    let j = i;
    while (j < n && !/[\s"'>/=]/.test(tag[j])) j++;
    const name = tag.slice(i, j).toLowerCase();
    i = j;
    while (i < n && /\s/.test(tag[i])) i++;
    let value = "";
    if (tag[i] === "=") {
      i++;
      while (i < n && /\s/.test(tag[i])) i++;
      const q = tag[i];
      if (q === '"' || q === "'") {
        const end = tag.indexOf(q, i + 1);
        value = tag.slice(i + 1, end === -1 ? n : end);
        i = end === -1 ? n : end + 1;
      } else {
        let k = i;
        while (k < n && !/[\s>]/.test(tag[k])) k++;
        value = tag.slice(i, k);
        i = k;
      }
    }
    if (!(name in out)) out[name] = decode(value);
  }
  return out;
}
const attr = (tag, name) => attrs(tag)[name] ?? null;

// Split markup into its tags and its visible prose. Comments, script, style
// and template bodies are dropped first; tags are consumed honoring quoted
// attribute values, so a ">" inside an attribute cannot leak attribute text
// into the prose. Inline tags join their neighbors (so "my <em>own</em>."
// reads "my own."); every other tag breaks words. Code and mock surfaces
// are skipped: entered at their root and left when the same tag name
// closes at the same depth.
function stripHidden(html) {
  return html.replace(/<!--[\s\S]*?-->/g, " ").replace(/<(script|style|template)\b[\s\S]*?<\/\1\s*>/gi, " ");
}
const INLINE = new Set(["a", "abbr", "b", "bdi", "bdo", "cite", "code", "data", "dfn", "em", "i", "kbd", "mark", "q", "s", "samp", "small", "span", "strong", "sub", "sup", "time", "u", "var"]);
const MOCK_TAGS = new Set(["pre", "code", "kbd", "samp"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const isMockRoot = (name, a) => MOCK_TAGS.has(name) || (a.class || "").split(/\s+/).some((c) => c === "ui" || c.startsWith("ui-"));
function scan(src) {
  const tags = [];
  let text = "";
  let mock = null; // { name, depth, tag } while inside a code or mock surface
  let i = 0;
  while (i < src.length) {
    if (src[i] === "<" && /[A-Za-z/!?]/.test(src[i + 1] || "")) {
      let j = i + 1;
      let q = null;
      for (; j < src.length; j++) {
        const d = src[j];
        if (q) {
          if (d === q) q = null;
        } else if (d === '"' || d === "'") q = d;
        else if (d === ">") break;
      }
      const tag = src.slice(i, j + 1);
      tags.push(tag);
      const name = tagName(tag);
      const closing = tag.startsWith("</");
      const selfClosing = tag.startsWith("<!") || tag.startsWith("<?") || VOID.has(name) || /\/\s*>$/.test(tag);
      if (mock) {
        if (name === mock.name) {
          if (closing) {
            if (--mock.depth === 0) mock = null;
          } else if (!selfClosing) mock.depth++;
        }
      } else if (!closing && !selfClosing && isMockRoot(name, attrs(tag))) {
        mock = { name, depth: 1, tag };
      }
      if (!mock) text += INLINE.has(name) ? "" : " ";
      i = j + 1;
    } else {
      if (!mock) text += src[i];
      i++;
    }
  }
  return { tags, text: decode(text).replace(/\s+/g, " "), unclosed: mock ? mock.tag : null };
}

function pagePath(rel) {
  if (rel === "index.html") return "/";
  if (rel.endsWith("/index.html")) return `/${rel.slice(0, -"index.html".length)}`;
  return `/${rel}`;
}
function linkPath(href) {
  try {
    const u = new URL(href, `${ORIGIN}/`);
    if (u.origin !== ORIGIN) return null;
    if (u.pathname === "/" && u.hash) return null; // a landing anchor, not a page
    return u.pathname;
  } catch {
    return null;
  }
}
const snippet = (text, at, len) => text.slice(Math.max(0, at - 40), at + len + 40).trim();

let failed = 0;
let sheetPages = 0; // pages with the nav sheet, for the script-ships check
// Every finding line is redacted against the denylist before it prints: a
// path, a snippet or a tag excerpt can carry a denied term, and findings
// name the list line, never the term. (deny is read before any rule runs.)
const redact = (s) => (deny ? deny.reduce((t, d) => t.replace(d.re, "[denied]"), s) : s);
const flag = (msg) => {
  console.error(redact(msg));
  failed++;
};

// Rules that read one HTML page.
function checkPage(rel, raw) {
  const src = stripHidden(raw);
  const page = scan(src);
  if (page.unclosed)
    flag(`MARKUP        ${rel}: ${page.unclosed.slice(0, 60)} never closes, so the text rules could not read the rest of the page`);

  if (/<html\b/i.test(src)) {
    // ARIA-CURRENT, read inside the header nav only.
    const header = src.match(/<header\b[^>]*\bclass\s*=\s*(["'])[^"']*\bnav\b[^"']*\1[^>]*>([\s\S]*?)<\/header\s*>/i);
    if (header) {
      const here = pagePath(rel);
      const opening = scan(header[2]).tags.filter((t) => !t.startsWith("</"));
      let marks = 0;
      for (const t of opening) {
        const v = attr(t, "aria-current");
        if (v === null) continue;
        if (v === "page") marks++;
        else flag(`ARIA-CURRENT  ${rel}: aria-current="${v}" on <${tagName(t)}> in the nav; the kit styles only "page"`);
      }
      if (marks > 1) flag(`ARIA-CURRENT  ${rel}: ${marks} nav elements carry aria-current="page" (one page, one mark)`);
      // The site's convention: the mark sits on the top-level nav link
      // (a.nav__link) of the page's section, so a case page marks Work. The
      // Work menu's case cards also link pages, but they are not nav items.
      const anchors = opening
        .filter((t) => tagName(t) === "a")
        .map((t) => {
          const a = attrs(t);
          return { nav: /(^|\s)nav__link(\s|$)/.test(a.class || ""), path: linkPath(a.href || ""), current: a["aria-current"] ?? null };
        });
      const navLinks = anchors.filter((a) => a.nav && a.path !== null);
      const covers = (p) => here === p || here.startsWith(p.endsWith("/") ? p : `${p}/`);
      const sections = navLinks.map((l) => l.path).filter((p) => p !== "/" && covers(p));
      const expected = sections.sort((a, b) => b.length - a.length)[0] ?? null;
      if (expected && !navLinks.some((l) => l.path === expected && l.current === "page"))
        flag(`NO CURRENT    ${rel}: the nav link to ${expected} is not aria-current="page"`);
      for (const a of anchors) {
        if (a.current !== "page") continue;
        const ok = (a.nav && a.path === expected) || (here === "/" && a.path === "/");
        if (!ok)
          flag(`WRONG CURRENT ${rel}: aria-current="page" sits on ${a.nav ? "the nav link" : "a menu link"} to ${a.path ?? "an off-site address"}; expected ${expected ? `the nav link to ${expected}` : "no mark"}`);
      }
    }

    // FOOTER: the owner's line in a footer element.
    const footers = [...src.matchAll(/<footer\b[\s\S]*?<\/footer\s*>/gi)].map((m) => scan(m[0]).text);
    if (footers.length === 0) flag(`FOOTER        ${rel}: no <footer>`);
    else if (!footers.some((t) => t.includes(OPINIONS))) flag(`FOOTER        ${rel}: the footer does not read "${OPINIONS}"`);

    // NAV-MODAL: a page with the nav sheet loads the script that makes the
    // rest of the page inert while the sheet is open; a page that drops the
    // tag loses that containment silently.
    // (stripHidden drops script elements, so their tags are read from the
    // comment-stripped markup.)
    const hasSheet = header && scan(header[2]).tags.some((t) => (attrs(t).class || "").split(/\s+/).includes("nav__toggle"));
    if (hasSheet) {
      sheetPages++;
      const scripts = [...raw.replace(/<!--[\s\S]*?-->/g, " ").matchAll(/<script\b[^>]*>/gi)].map((m) => m[0]);
      // Compared as a resolved same-origin path, so ?v=2, an absolute URL or
      // a relative ../assets/ spelling of the same file all count.
      const loads = scripts.some((t) => {
        try {
          const u = new URL(attr(t, "src") ?? "", `${ORIGIN}${pagePath(rel)}`);
          return u.origin === ORIGIN && u.pathname === NAV_MODAL;
        } catch {
          return false;
        }
      });
      if (!loads) flag(`NAV-MODAL     ${rel}: the page has the nav sheet but does not load ${NAV_MODAL}`);
    }
  }

  // ENCODED TEXT: percent-escapes in the prose the reader sees.
  for (const m of page.text.matchAll(/%[0-9A-Fa-f]{2}/g))
    flag(`ENCODED TEXT  ${rel}: visible "${m[0]}" in "${snippet(page.text, m.index, m[0].length)}"`);

  // PLACEHOLDER: masked in order, so "[TODO: x]" counts once.
  let work = page.text;
  const PLACEHOLDERS = [
    [/\[(?:insert|add|your|placeholder|todo|tbd|name of|link to|image of|citation needed)\b[^\]]{0,60}\]/gi, "a bracketed fill-in"],
    [/\{\{\s*[\w.$-]+\s*\}\}/g, "template braces"],
    [/\[object Object\]/g, "[object Object]"],
    [/lorem ipsum/gi, "lorem ipsum"],
    [/\b(?:TODO|TBD|FIXME)\b/g, "a work-in-progress marker"],
  ];
  for (const [re, label] of PLACEHOLDERS) {
    for (const m of work.matchAll(re)) flag(`PLACEHOLDER   ${rel}: ${label} "${m[0]}" in "${snippet(work, m.index, m[0].length)}"`);
    work = work.replace(re, (s) => " ".repeat(s.length));
  }
}

// The denylist: compiled once; findings name the line, never the term.
let deny = null;
if (DENYLIST) {
  if (!existsSync(DENYLIST)) {
    if (denyArg) fail2(`denylist ${denyArg} does not exist`);
    console.error(`note: no denylist at ${DENYLIST}; the DENIED rule is skipped`);
  } else {
    if (!statSync(DENYLIST).isFile()) fail2(`denylist ${DENYLIST} is not a file`);
    deny = [];
    readFileSync(DENYLIST, "utf8")
      .split("\n")
      .forEach((line, i) => {
        const s = line.trim();
        if (!s || s.startsWith("#")) return;
        let re;
        try {
          re = new RegExp(s, "gi");
        } catch {
          // The engine's message quotes the pattern, so only the line is named.
          fail2(`denylist line ${i + 1} is not a valid regular expression`);
        }
        if (new RegExp(s, "i").test("")) fail2(`denylist line ${i + 1} matches the empty string, so it would flag every file`);
        deny.push({ line: i + 1, re });
      });
    if (!FIXTURE_MODE) {
      const rel = relative(ROOT, DENYLIST).split(sep).join("/");
      if (!rel.startsWith("..")) {
        const status = gitStatus(["check-ignore", "-q", "--", rel]);
        if (status === 1) flag(`DENYLIST      ${rel} is not gitignored, so a push would publish the terms it denies`);
        else if (status !== 0) fail2(`git check-ignore could not answer for ${rel} (exit ${status})`);
      }
    }
  }
}

if (HISTORY && !deny) fail2("--history needs a denylist");

const files = publishable();
// Page rules read the site's own pages: assets/ is the design kit (its demo
// pages are kit content, hash-checked by the gate and never edited here),
// and tools/ holds fixtures whose planted positives are the point.
const pages = files.filter((p) => p.endsWith(".html") && !p.startsWith("assets/") && !p.startsWith("tools/"));
// The denylist reads every published non-binary file, kit and tools/
// included: a leak in a script comment, an SVG title, a fixture or
// .gitignore ships as surely as one in a page.
const readable = files.filter((p) => !BINARY_EXT.test(p));
if (pages.length === 0) fail2(`no publishable .html pages under ${ROOT}`);

for (const rel of pages) checkPage(rel, readFileSync(join(ROOT, rel), "utf8"));
// The containment script itself must ship, or every page that names it
// loses the containment with no error.
if (sheetPages > 0 && !files.includes(NAV_MODAL.slice(1)))
  flag(`NAV-MODAL     ${NAV_MODAL.slice(1)} is not published, so ${sheetPages} page(s) with the nav sheet lose its containment`);
if (deny) {
  for (const rel of readable) {
    const forms = variants(readFileSync(join(ROOT, rel), "utf8"));
    for (const d of deny) {
      const n = denyCount(d.re, forms);
      if (n) flag(`DENIED        ${rel}: ${n} match(es) for denylist line ${d.line}`);
    }
  }
  // A path can carry a term as surely as content, binary files included.
  for (const rel of files)
    for (const d of deny)
      if (denyCount(d.re, [rel])) flag(`DENIED        ${rel}: the path matches denylist line ${d.line}`);
}
const history = HISTORY ? historyScan(deny) : null;

if (failed) {
  console.error(`check-page-hygiene: ${failed} problem(s)`);
  process.exit(1);
}
const terms = deny ? `${deny.length} term${deny.length === 1 ? "" : "s"}` : "";
console.log(
  `check-page-hygiene: ${pages.length} pages clean (aria-current, encoded text, placeholders, footer, nav modal)${deny ? `; ${readable.length} published text files clean against the denylist (${terms})` : ""}${history ? `; history clean: ${history.blobs} distinct text blobs in ${history.commits} commits` : ""}`,
);
