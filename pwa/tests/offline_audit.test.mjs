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
    if (asset === "./") continue;
    const normalized = asset.replace(/^\.\//, "");
    const targetPath = path.join(PWA_DIR, normalized);
    assert.ok(
      fs.existsSync(targetPath),
      `Service Worker precache entry does not exist on disk: ${asset}`,
    );
  }
});
