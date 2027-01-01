// test/deploy-contract.test.mjs — the deploy conventions, as tests.
// Template from the app-conventions skill. Fails when the Dockerfile ships
// something the build id does not hash, when a pin floats, when a workflow
// runs without permissions or a timeout, when a command is undocumented.
// Delete a block only if the repo has no such thing (e.g. no Dockerfile on
// GitHub Pages) — never to get green.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const has = (p) => existsSync(join(ROOT, p));


const workflows = has(".github/workflows") ? readdirSync(join(ROOT, ".github/workflows")).filter((f) => /\.ya?ml$/.test(f)) : [];

test("every action is pinned to a commit SHA with its version as a comment", () => {
  for (const f of workflows) {
    for (const [line, ref] of read(`.github/workflows/${f}`).matchAll(/uses:\s*(\S+)(.*)$/gm)) {
      if (ref.startsWith("./")) continue;
      assert.match(line, /@[0-9a-f]{40}\s+#\s*v\d/, `${f}: ${ref.trim()} is not pinned to a SHA with a # vX comment`);
    }
  }
});

test("every workflow declares permissions and every job a timeout", () => {
  for (const f of workflows) {
    const y = read(`.github/workflows/${f}`);
    assert.match(y, /^permissions:/m, `${f} has no top-level permissions`);
    const jobs = y.split(/^jobs:\s*$/m)[1] || "";
    const names = [...jobs.matchAll(/^ {2}([\w-]+):\s*$/gm)].map((m) => m[1]);
    for (const name of names) {
      const body = jobs.split(new RegExp(`^ {2}${name}:\\s*$`, "m"))[1].split(/^ {2}[\w-]+:\s*$/m)[0];
      assert.match(body, /timeout-minutes:/, `${f}: job ${name} has no timeout-minutes`);
    }
  }
});

// GitHub may start two queued runs out of order; a run that checked out its
// own commit then put the older build back live (maengelmelder, 2026-12-20).
test("a deploy run ships the branch's tip, exactly as verify checked it", () => {
  const y = read(".github/workflows/deploy.yml");
  const checkouts = [...y.matchAll(/uses: actions\/checkout@.*\n(?: {8}id: .*\n)?(?: {8}with:\n((?: {10}.*\n)+))?/g)];
  assert.ok(checkouts.length > 0, "no checkout found");
  for (const [, inputs] of checkouts)
    assert.match(inputs ?? "", /^ {10}ref: \$\{\{ .*(github\.ref|needs\.verify\.outputs\.sha)\b/m, "a checkout without ref: takes the commit that started the run");
  const byBranch = [...y.matchAll(/caprover@\S+ deploy .* -b /g)].length;
  if (byBranch && /^ {4}needs: \[?verify/m.test(y))
    assert.equal([...y.matchAll(/git reset --hard \$\{\{ needs\.verify\.outputs\.sha \}\}/g)].length, byBranch, "a deploy must ship the commit verify checked");
});

test("CLAUDE.md exists and names every npm script", () => {
  assert.ok(has("CLAUDE.md"), "CLAUDE.md is missing");
  if (!has("package.json")) return;
  const claude = read("CLAUDE.md");
  const scripts = Object.keys(JSON.parse(read("package.json")).scripts || {});
  for (const s of ["verify", "live", "ship"]) assert.ok(scripts.includes(s), `package.json has no "${s}" script`);
  for (const s of scripts) assert.match(claude, new RegExp(`npm (run )?${s}\\b`), `CLAUDE.md does not mention npm run ${s}`);
});

test("the build stamps the page and writes version.json; src/ only fetches the app's own version.json", () => {
  assert.match(read("package.json"), /"build":\s*"vite build && node tools\/version\.mjs"/);
  assert.match(read("index.html"), /<meta name="app-build" content="dev">/, "index.html must carry the app-build meta for tools/version.mjs to stamp");
  // Network calls are allowed (owner decision 2026-10-26), but a third-party origin
  // needs a deliberate change here: only same-origin relative version.json passes.
  for (const f of readdirSync(join(ROOT, "src"))) {
    const src = read(`src/${f}`);
    assert.doesNotMatch(src, /XMLHttpRequest|sendBeacon|WebSocket|EventSource|import\s*\(\s*["'`]https?:/, `src/${f} uses a network API other than fetch`);
    for (const m of src.matchAll(/\bfetch\s*\(\s*(.{0,40})/g)) {
      assert.match(m[1], /^["'`]version\.json(\?|["'`])/, `src/${f}: fetch(${m[1]}…) is not the app's own relative version.json`);
    }
  }
});

test("Home Screen: head lines, PNG icons of the stated size, a manifest with a maskable icon", () => {
  const html = read("index.html");
  for (const re of [
    /<meta name="viewport"[^>]*viewport-fit=cover/,
    /<meta name="theme-color" content="#080D1A"/,
    /<meta name="apple-mobile-web-app-capable" content="yes"/,
    /<meta name="mobile-web-app-capable" content="yes"/,
    /<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent"/,
    /<link rel="manifest" href="manifest\.webmanifest"/,
  ]) assert.match(html, re);
  const title = html.match(/<meta name="apple-mobile-web-app-title" content="([^"]*)"/)?.[1];
  assert.ok(title && title.length <= 12, "apple-mobile-web-app-title missing or longer than 12 characters");
  const size = (rel) => {
    assert.ok(has(`public/${rel}`), `public/${rel} is missing`);
    const b = readFileSync(join(ROOT, "public", rel));
    assert.equal(b.subarray(1, 4).toString(), "PNG", `${rel} is not a PNG`);
    assert.equal(b[25], 2, `${rel} must be opaque RGB`);
    return `${b.readUInt32BE(16)}x${b.readUInt32BE(20)}`;
  };
  const touch = html.match(/<link rel="apple-touch-icon" href="([^"]+\.png)"/)?.[1];
  assert.ok(touch, "apple-touch-icon must point at a .png");
  assert.equal(size(touch), "180x180");
  const fav = html.match(/<link rel="icon" href="([^"]+\.png)" sizes="32x32"/)?.[1];
  assert.ok(fav, "rel=icon must be a 32x32 .png");
  assert.equal(size(fav), "32x32");
  const manifest = JSON.parse(read("public/manifest.webmanifest"));
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.ok(manifest.short_name.length <= 12);
  for (const icon of manifest.icons) assert.equal(size(icon.src), icon.sizes, `${icon.src} is not ${icon.sizes}`);
  assert.ok(manifest.icons.some((i) => i.purpose === "maskable"), "no maskable icon");
});
