#!/usr/bin/env node
/**
 * Precompress webview assets so @fastify/static can serve `file.br` without
 * expensive per-request work. Content is immutable, so a sidecar older than its
 * source is rebuilt and an up-to-date one is reused.
 */
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import zlib from "node:zlib";

const brotli = promisify(zlib.brotliCompress);

const force = process.argv.includes("--force");
const rootArg = process.argv.slice(2).find((arg) => !arg.startsWith("--"));
const root = rootArg ?? path.resolve("scratch/asar/webview");
const extensions = new Set([
  ".js",
  ".mjs",
  ".css",
  ".html",
  ".json",
  ".svg",
  ".map",
  ".txt",
  ".wasm",
]);
const minimumBytes = 1024;

let compressedCount = 0;
let skippedCount = 0;
let inputBytes = 0;
let outputBytes = 0;

async function* walk(directory) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const filePath = path.join(directory, entry.name);
    if (entry.isDirectory()) yield* walk(filePath);
    else yield filePath;
  }
}

for await (const filePath of walk(root)) {
  const extension = path.extname(filePath).toLowerCase();
  if (!extensions.has(extension)) continue;
  if (filePath.endsWith(".br") || filePath.endsWith(".gz")) continue;

  const source = await stat(filePath);
  if (source.size < minimumBytes) continue;

  const outputPath = `${filePath}.br`;
  const existing = await stat(outputPath).catch(() => null);
  if (!force && existing && existing.mtimeMs >= source.mtimeMs) {
    skippedCount++;
    continue;
  }

  const input = await readFile(filePath);
  const configuredQuality = Number(process.env.BROTLI_QUALITY);
  const quality =
    process.env.BROTLI_QUALITY && Number.isFinite(configuredQuality)
      ? configuredQuality
      : input.length >= 1 << 20
        ? 9
        : 5;
  const output = await brotli(input, {
    params: {
      [zlib.constants.BROTLI_PARAM_QUALITY]: quality,
      [zlib.constants.BROTLI_PARAM_SIZE_HINT]: input.length,
    },
  });
  if (output.length >= input.length) {
    skippedCount++;
    continue;
  }

  await writeFile(outputPath, output);
  compressedCount++;
  inputBytes += input.length;
  outputBytes += output.length;
  if (compressedCount % 250 === 0) {
    console.log(`compressed ${compressedCount} files...`);
  }
}

console.log(
  `precompressed ${compressedCount} files, skipped ${skippedCount}; ` +
    `${(inputBytes / 1048576).toFixed(1)}MB -> ${(outputBytes / 1048576).toFixed(1)}MB`,
);
