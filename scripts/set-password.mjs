#!/usr/bin/env node
// Generate a CODEX_WEB_PASSWORD_HASH value for the optional password login.
//
// The password is read from stdin (one line). On a terminal you can hide the
// echo with:  read -rs PW && printf '%s' "$PW" | node scripts/set-password.mjs
//
// Output format: scrypt$N$r$p$<salt-hex>$<hash-hex>

import { randomBytes, scryptSync } from "node:crypto";
import { readFileSync } from "node:fs";
import process from "node:process";

const N = 16384;
const r = 8;
const p = 1;
const KEYLEN = 64;

function readPassword() {
  if (process.stdin.isTTY) {
    process.stderr.write("Password: ");
  }
  const data = readFileSync(0, "utf8");
  return data.replace(/\r?\n$/, "");
}

const password = readPassword();
if (password.length === 0) {
  console.error("error: empty password");
  process.exit(1);
}

const salt = randomBytes(16);
const derived = scryptSync(password, salt, KEYLEN, {
  N,
  r,
  p,
  maxmem: 256 * 1024 * 1024,
});
console.log(`scrypt$${N}$${r}$${p}$${salt.toString("hex")}$${derived.toString("hex")}`);
