#!/usr/bin/env node
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const packageRoot = path.resolve(__dirname, "..");
const args = process.argv.slice(2);
const targetArgIndex = args.indexOf("--target");
const targetDir = targetArgIndex >= 0 && args[targetArgIndex + 1]
  ? path.resolve(args[targetArgIndex + 1])
  : path.resolve(process.env.PI_AGENT_DIR || path.join(os.homedir(), ".pi", "agent"));

await fs.mkdir(targetDir, { recursive: true });

const rootFiles = ["AGENTS.md", "keybindings.json"];
const resourceDirs = ["extensions", "themes", "prompts", "skills"];

for (const fileName of rootFiles) {
  const sourcePath = path.join(packageRoot, fileName);
  if (await pathExists(sourcePath)) {
    await fs.copyFile(sourcePath, path.join(targetDir, fileName));
    console.log("copied " + fileName);
  }
}

for (const dirName of resourceDirs) {
  const sourcePath = path.join(packageRoot, dirName);
  if (!(await pathExists(sourcePath))) continue;
  await copyDir(sourcePath, path.join(targetDir, dirName));
  console.log("copied " + dirName + "/");
}

const partialPath = path.join(packageRoot, "settings.partial.json");
if (await pathExists(partialPath)) {
  const partial = JSON.parse(await fs.readFile(partialPath, "utf8"));
  const targetSettingsPath = path.join(targetDir, "settings.json");
  const existing = await readJsonIfExists(targetSettingsPath);
  const merged = mergeSettings(existing || {}, partial || {});
  await fs.writeFile(targetSettingsPath, JSON.stringify(merged, null, 2) + "\n", "utf8");
  console.log("merged settings.json");
}

console.log("Pi config installed into " + targetDir);

async function copyDir(sourceDir, destinationDir) {
  await fs.mkdir(destinationDir, { recursive: true });
  for (const entry of await fs.readdir(sourceDir, { withFileTypes: true })) {
    const sourcePath = path.join(sourceDir, entry.name);
    const destinationPath = path.join(destinationDir, entry.name);
    if (entry.isDirectory()) {
      await copyDir(sourcePath, destinationPath);
      continue;
    }
    if (entry.isFile()) {
      await fs.mkdir(path.dirname(destinationPath), { recursive: true });
      await fs.copyFile(sourcePath, destinationPath);
    }
  }
}

function mergeSettings(base = {}, incoming = {}) {
  const merged = { ...base };
  for (const [key, value] of Object.entries(incoming)) {
    if (value === undefined) continue;
    if (["packages", "extensions", "skills", "prompts", "themes", "scopedModels", "disabledModels"].includes(key)) {
      merged[key] = mergeArrays(merged[key], value);
      continue;
    }
    merged[key] = value;
  }
  return merged;
}

function mergeArrays(baseValue, incomingValue) {
  const base = Array.isArray(baseValue) ? baseValue : [];
  const incoming = Array.isArray(incomingValue) ? incomingValue : [];
  return [...new Set([...base, ...incoming])];
}

async function pathExists(candidate) {
  try {
    await fs.access(candidate);
    return true;
  } catch {
    return false;
  }
}

async function readJsonIfExists(filePath) {
  if (!(await pathExists(filePath))) return null;
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}
