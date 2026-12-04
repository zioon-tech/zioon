#!/usr/bin/env node
import { createHash } from "node:crypto";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { dirname, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

// Pin the actually served Workbench baseline, independently of Runtime sources.
// Deliberate changes must carry both an exact reviewed hash and an explanation.
const root = resolve(process.argv[2] || resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const manifestPath = resolve(process.argv[3] || resolve(dirname(fileURLToPath(import.meta.url)), "workbench-preservation.json"));
const manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
if (manifest.version !== 1 || !Array.isArray(manifest.files) || !manifest.files.length) {
  throw new Error("Invalid Workbench preservation manifest");
}
const failures = [];
const seen = new Set();
const review = manifest.review
  ? JSON.parse(readFileSync(resolve(dirname(manifestPath), manifest.review), "utf8"))
  : { files: [], deletions: [] };
const revisions = new Map();
for (const entry of review.files) {
  if (!entry.reason || !/^[a-f0-9]{64}$/.test(entry.sha256) || revisions.has(entry.path)) {
    throw new Error(`Invalid preservation review: ${entry.path}`);
  }
  revisions.set(entry.path, entry);
}
const deletions = new Set();
for (const entry of review.deletions) {
  const local = relative(root, resolve(root, entry.path));
  if (!entry.reason || local.startsWith("..") || isAbsolute(local) || deletions.has(entry.path)) {
    throw new Error(`Invalid preservation deletion: ${entry.path}`);
  }
  deletions.add(entry.path);
  if (existsSync(resolve(root, entry.path))) {
    failures.push(entry.path);
  }
}
const retired = review.retiredPluginIds || [];
for (const id of retired) {
  if (!/^dev\.[a-z-]+$/.test(id) || !review.deletions.some(entry => entry.path === `extensions/${id}`)) {
    throw new Error(`Invalid retired plugin review: ${id}`);
  }
  if (readdirSync(resolve(root, "extensions")).includes(id)) failures.push(`extensions/${id}`);
}
for (const entry of manifest.files) {
  const path = resolve(root, entry.path);
  const local = relative(root, path);
  if (!entry.path || local.startsWith("..") || isAbsolute(local) || seen.has(entry.path)) {
    throw new Error(`Invalid or duplicate preservation path: ${entry.path}`);
  }
  seen.add(entry.path);
  if ([...deletions].some(path => entry.path === path || entry.path.startsWith(`${path}/`))) continue;
  const revision = revisions.get(entry.path);
  const expected = revision?.sha256 || entry.reviewedSha256 || entry.baselineSha256;
  if (!/^[a-f0-9]{64}$/.test(expected) || (entry.reviewedSha256 && !entry.reason)) {
    throw new Error(`Unreviewed preservation exception: ${entry.path}`);
  }
  let actual;
  try {
    actual = createHash("sha256").update(readFileSync(path)).digest("hex");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  if (actual !== expected) failures.push(entry.path);
}
for (const entry of review.files) {
  const local = relative(root, resolve(root, entry.path));
  if (local.startsWith("..") || isAbsolute(local)) throw new Error(`Invalid review path: ${entry.path}`);
  if (seen.has(entry.path)) continue;
  let actual;
  try { actual = createHash("sha256").update(readFileSync(resolve(root, entry.path))).digest("hex"); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  if (actual !== entry.sha256) failures.push(entry.path);
}
if (failures.length) {
  throw new Error(`Workbench sources differ from the verified release baseline:\n${failures.join("\n")}`);
}
console.log(JSON.stringify({ baseline: manifest.baseline, verifiedFiles: manifest.files.length }));
