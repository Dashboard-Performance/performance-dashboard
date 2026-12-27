// v1.18.44 — run BEFORE every push:   node tools/precheck.mjs
// Stops the upload if the site would break: a JS file that does not parse, a page that loads a missing file,
// a tab whose page file is missing, two pages with different versions of the shared sidebar, or a failing test.
// Exit code 0 = safe to push, 1 = do not push (the reasons are printed).
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const quick = process.argv.includes("--quick");
const problems = [], notes = [];
const bad = (m) => problems.push(m);
const rel = (p) => path.relative(root, p).replace(/\\/g, "/");

// 1) every JS file of the site and both Workers parses
const jsFiles = [];
const walk = (dir, skip) => { for (const f of fs.readdirSync(dir)) { const p = path.join(dir, f); if (skip.some((s) => p.includes(s))) continue; const st = fs.statSync(p); if (st.isDirectory()) walk(p, skip); else if (/\.(m?js)$/.test(f)) jsFiles.push(p); } };
walk(path.join(root, "js"), ["app-1.js", ".bak"]);
for (const d of ["cloudflare-worker", "merchant-portal/src"]) { const p = path.join(root, d); if (fs.existsSync(p)) walk(p, ["node_modules", "test", ".wrangler", ".bak"]); }
for (const f of jsFiles) { try { execFileSync(process.execPath, ["--check", f], { stdio: "pipe" }); } catch (e) { bad("JS does not parse: " + rel(f) + "\n    " + String(e.stderr || e.message).split("\n").slice(0, 4).join("\n    ")); } }
notes.push(jsFiles.length + " JS files parse");

// 2) every page loads files that exist
const pages = fs.readdirSync(root).filter((f) => f.endsWith(".html"));
let refs = 0;
for (const pg of pages) {
  const html = fs.readFileSync(path.join(root, pg), "utf8");
  if (/http-equiv="refresh"/.test(html) && html.length < 1000) continue; // redirect stub
  for (const m of html.matchAll(/(?:src|href)="((?:js|css|img)\/[^"?#]+)/g)) { refs++; if (!fs.existsSync(path.join(root, m[1]))) bad(pg + " loads a missing file: " + m[1]); }
  for (const m of html.matchAll(/url=([a-z0-9-]+\.html)/g)) if (!fs.existsSync(path.join(root, m[1]))) bad(pg + " redirects to a missing page: " + m[1]);
}
notes.push(pages.length + " pages, " + refs + " file references");

// 3) every tab has its page file
const tower = fs.readFileSync(path.join(root, "js/tower.js"), "utf8");
const slugBlock = (tower.match(/var VIEW_SLUG = \{([\s\S]*?)\};/) || [])[1] || "";
let slugs = 0;
for (const m of slugBlock.matchAll(/(\w+):\s*"([a-z0-9-]+)"/g)) { slugs++; if (!fs.existsSync(path.join(root, m[2] + ".html"))) bad("tab '" + m[1] + "' has no page file: " + m[2] + ".html"); }
const navBlock = (tower.match(/var VIEW_NAV = \{([\s\S]*?)\};/) || [])[1] || "";
const views = [...navBlock.matchAll(/(\w+):\s*"nav\w+"/g)].map((m) => m[1]);
const glass = fs.readFileSync(path.join(root, "js/glass.js"), "utf8");
const warns = [];
for (const v of views) if (v !== "overview" && !new RegExp(":\\s*\"" + v + "\"").test(glass)) warns.push("tab '" + v + "' is not in js/glass.js (opened from its hub only)");
notes.push(slugs + " tab pages, " + views.length + " tabs");

// 4) the full pages share the same app version
const ver = (fs.readFileSync(path.join(root, "js/app.js"), "utf8").match(/const APP_VERSION = "([^"]+)"/) || [])[1];
if (!ver) bad("APP_VERSION not found in js/app.js"); else notes.push("version " + ver);
// the maintained pages = the ones that load js/tower.js + js/survey-po.js (the old telesales-*.html copies are left alone)
const fullPages = pages.filter((pg) => { const h = fs.readFileSync(path.join(root, pg), "utf8"); return h.includes('src="js/app.js') && h.includes('src="js/survey-po.js'); });
const scriptsOf = (pg) => [...fs.readFileSync(path.join(root, pg), "utf8").matchAll(/<script src="(js\/[^"?]+)/g)].map((m) => m[1]).join(",");
const base = fullPages.includes("index.html") ? scriptsOf("index.html") : null;
for (const pg of fullPages) if (base && scriptsOf(pg) !== base) bad(pg + " loads a different set of scripts than index.html (a new script was not added to every page)");
notes.push(fullPages.length + " full pages load the same scripts");

// 5) tests
if (!quick) {
  const run = (dir, file) => { try { execFileSync(process.execPath, ["--no-warnings", file], { cwd: path.join(root, dir), stdio: "pipe" }); return true; } catch (e) { bad("test failed: " + dir + "/" + file + "\n    " + String(e.stdout || "").split("\n").filter((l) => /FAIL|✗/.test(l)).slice(0, 5).join("\n    ")); return false; } };
  const tests = [["cloudflare-worker", "test/health.mjs"], ["cloudflare-worker", "test/portalinc.mjs"], ["cloudflare-worker", "test/declinefb.mjs"], ["cloudflare-worker", "test/appdata.mjs"], ["cloudflare-worker", "test/scactions.mjs"],
    ["merchant-portal", "test/smoke.mjs"], ["merchant-portal", "test/notify.mjs"], ["merchant-portal", "test/incentives.mjs"], [".", "tools/test-decline-reasons.mjs"]];
  let n = 0; for (const [d, f] of tests) if (fs.existsSync(path.join(root, d, f))) { run(d, f); n++; }
  notes.push(n + " test files run");
}

console.log("Precheck — " + notes.join(" · "));
if (typeof warns !== "undefined" && warns.length) console.log("  (note) " + warns.join("; "));
if (problems.length) { console.error("\n✗ DO NOT PUSH — " + problems.length + " problem(s):\n  • " + problems.join("\n  • ")); process.exit(1); }
console.log("✓ Safe to push");
