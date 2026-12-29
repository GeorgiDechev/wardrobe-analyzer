import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PWA_DIR = path.resolve(__dirname, "..");

function walkFiles(dir, extensions, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkFiles(fullPath, extensions, out);
    } else if (extensions.has(path.extname(entry.name).toLowerCase())) {
      out.push(fullPath);
    }
  }
  return out;
}

test("100% Offline Audit: zero http/https runtime URLs in pwa/ (.html, .css, .js)", () => {
  const files = walkFiles(PWA_DIR, new Set([".html", ".css", ".js"]));
  assert.ok(files.length > 0, "Expected PWA source files to audit.");

  const forbiddenProtocol = new RegExp("https?://", "i");
  const violations = [];

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, "utf8");
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      if (forbiddenProtocol.test(line)) {
        const rel = path.relative(PWA_DIR, filePath);
        violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
      }
    });
  }

  assert.deepEqual(
    violations,
    [],
    `Found forbidden external runtime URL(s) in pwa/:\n${violations.join("\n")}`,
  );
});

test("Fail-Closed Audit: zero empty catch {} blocks in pwa/ .js files", () => {
  const jsFiles = walkFiles(PWA_DIR, new Set([".js"]));
  const emptyCatchRegex = /catch\s*(\([^)]*\))?\s*\{\s*\}/g;
  const violations = [];

  for (const filePath of jsFiles) {
    const content = fs.readFileSync(filePath, "utf8");
    if (emptyCatchRegex.test(content)) {
      violations.push(path.relative(PWA_DIR, filePath));
    }
  }

  assert.deepEqual(
    violations,
    [],
    `Found forbidden empty catch {} block(s): ${violations.join(", ")}`,
  );
});

test("Service Worker PRECACHE_ASSETS references only existing local files in pwa/", () => {
  const swPath = path.join(PWA_DIR, "sw.js");
  const swText = fs.readFileSync(swPath, "utf8");
  const match = swText.match(/const\s+PRECACHE_ASSETS\s*=\s*\[([\s\S]*?)\];/);
  assert.ok(match, "PRECACHE_ASSETS array not found in pwa/sw.js");

  const assetLiterals = Array.from(match[1].matchAll(/"([^"]+)"/g), (m) => m[1]);
  assert.ok(assetLiterals.length >= 10, "Expected full app shell in PRECACHE_ASSETS");

  for (const asset of assetLiterals) {
    assert.ok(
      asset.startsWith("./"),
      `Service Worker precache entry must be subpath-safe relative (./...): ${asset}`,
    );
    if (asset === "./") continue;
    const normalized = asset.replace(/^\.\//, "");
    const targetPath = path.join(PWA_DIR, normalized);
    assert.ok(
      fs.existsSync(targetPath),
      `Service Worker precache entry does not exist on disk: ${asset}`,
    );
  }

  assert.match(
    swText,
    /const\s+CACHE_NAME\s*=\s*"wardrobe-analyzer-v10";/,
    'pwa/sw.js must bump CACHE_NAME to "wardrobe-analyzer-v10"',
  );
  assert.match(
    swText,
    /caches\.match\(request,\s*\{\s*ignoreSearch:\s*true\s*\}\)/,
    "pwa/sw.js must pass { ignoreSearch: true } to caches.match(request, ...)",
  );

  for (const requiredAsset of [
    "./icons/icon-192.png",
    "./icons/icon-512.png",
    "./js/economics.js",
    "./js/color_harmony.js",
    "./js/anti_impulse.js",
    "./js/packing.js",
    "./js/laundry.js",
    "./js/outfit_advisor.js",
    "./js/mannequin.js",
    "./js/health_score.js",
    "./js/savings_budget.js",
    "./js/target_editor.js",
    "./js/demo_mode.js",
    "./js/zip_reader.js",
    "./js/zip_writer.js",
    "./js/review_queue.js",
    "./js/ui/anti_impulse_view.js",
    "./js/ui/outfit_view.js",
    "./js/ui/mannequin_view.js",
    "./js/ui/packing_view.js",
    "./js/ui/target_editor_view.js",
    "./js/ui/review_view.js",
  ]) {
    assert.ok(
      assetLiterals.includes(requiredAsset),
      `PRECACHE_ASSETS in pwa/sw.js is missing required asset: ${requiredAsset}`,
    );
  }
});

test("GitHub Pages Subpath Audit: zero root-absolute asset paths in pwa/", () => {
  const files = walkFiles(PWA_DIR, new Set([".html", ".css", ".js", ".webmanifest"]));
  const rootAbsoluteRegex = /["'(]\/(css\/|js\/|icons\/|manifest\.webmanifest|sw\.js)/g;
  const violations = [];

  for (const filePath of files) {
    const content = fs.readFileSync(filePath, "utf8");
    const lines = content.split(/\r?\n/);
    lines.forEach((line, idx) => {
      rootAbsoluteRegex.lastIndex = 0;
      if (rootAbsoluteRegex.test(line)) {
        const rel = path.relative(PWA_DIR, filePath);
        violations.push(`${rel}:${idx + 1}: ${line.trim()}`);
      }
    });
  }

  assert.deepEqual(
    violations,
    [],
    `Found forbidden root-absolute asset path(s) in pwa/:\n${violations.join("\n")}`,
  );
});

test("Web App Manifest is subpath-safe and references existing 192px & 512px PNG icons", () => {
  const manifestPath = path.join(PWA_DIR, "manifest.webmanifest");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

  assert.equal(manifest.start_url, "./");
  assert.equal(manifest.scope, "./");
  assert.equal(manifest.display, "standalone");
  assert.equal(manifest.orientation, "portrait");
  assert.ok(Array.isArray(manifest.icons), "manifest.icons must be an array");

  const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  for (const [sizes, relSrc] of [
    ["192x192", "./icons/icon-192.png"],
    ["512x512", "./icons/icon-512.png"],
  ]) {
    const entry = manifest.icons.find(
      (icon) => icon.src === relSrc && icon.type === "image/png" && icon.sizes === sizes,
    );
    assert.ok(entry, `manifest.webmanifest must declare PNG icon ${relSrc} (${sizes})`);
    const iconDiskPath = path.join(PWA_DIR, relSrc.replace(/^\.\//, ""));
    assert.ok(fs.existsSync(iconDiskPath), `Manifest PNG icon missing on disk: ${relSrc}`);
    const header = fs.readFileSync(iconDiskPath).subarray(0, 8);
    assert.deepEqual(header, pngSignature, `Invalid PNG header for ${relSrc}`);
  }
});
