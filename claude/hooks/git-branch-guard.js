#!/usr/bin/env node
/**
 * git-branch-guard — PreToolUse hook for Claude Code (Windows Desktop).
 *
 * Auto-allows `git commit` / `git push` on normal working branches, but forces a
 * permission prompt ("ask") when the target branch is a protected integration /
 * production branch. Everything that is NOT protected passes through allowed.
 *
 * Protected set (exact match, case-insensitive):
 *   main · master · develop · homolog · trunk
 *
 * Why a hook instead of a whitelist rule: `git commit` never names the branch in
 * the command text (it commits to whatever is checked out), so a static allow/deny
 * rule cannot distinguish "commit on develop" from "commit on a feature branch".
 * This hook resolves the current branch at call time and decides accordingly.
 *
 * Source of truth: ai-toolkit/claude/hooks/git-branch-guard.js  (versioned)
 * Live copy:       C:/Users/filip/.claude/hooks/git-branch-guard.js  (what Desktop runs)
 * Keep the two in sync — the Windows ~/.claude is a manual copy, not a symlink.
 */
"use strict";

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const PROTECTED = new Set(["main", "master", "develop", "homolog", "trunk"]);

// Projects whose own PreToolUse gate already DENIES commit/push on main, forced push, etc.
// There, "ask" is redundant and stalls unattended runs: stay silent instead.
// Commands that reach another repo (WSL, or -C elsewhere) keep the prompt.
// The list is local and unversioned: self-gated-projects.json, next to this file.
// Missing or unreadable file means no project is exempt.
function selfGatedRoots() {
  try {
    const list = JSON.parse(fs.readFileSync(path.join(__dirname, "self-gated-projects.json"), "utf8"));
    return Array.isArray(list) ? list.map(norm).filter(Boolean) : [];
  } catch {
    return [];
  }
}

function norm(p) {
  return String(p || "").replace(/\\/g, "/").replace(/^\/([a-z])\//i, "$1:/").replace(/\/+$/, "").toLowerCase();
}

function selfGated() {
  const root = norm(process.env.CLAUDE_PROJECT_DIR);
  if (!root || !selfGatedRoots().includes(root)) return false;
  if (!fs.existsSync(`${root}/.claude/hooks/gate_commit.py`)) return false;
  if (/wsl/i.test(cmd) || /wsl/i.test(String(input.cwd || ""))) return false;
  const dirs = [...cmd.matchAll(/\bgit\s+-C\s+(?:"([^"]+)"|'([^']+)'|(\S+))/g)];
  return dirs.every((m) => norm(m[1] || m[2] || m[3]) === root);
}

function emit(decision, reason) {
  if (decision === "ask" && selfGated()) passthrough();
  process.stdout.write(
    JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision, // "allow" | "ask"
        permissionDecisionReason: reason,
      },
    })
  );
  process.exit(0);
}

// Stay silent: no decision, let the normal permission flow handle it.
function passthrough() {
  process.exit(0);
}

let input;
try {
  input = JSON.parse(fs.readFileSync(0, "utf8"));
} catch {
  passthrough();
}

const cmd = input && input.tool_input && input.tool_input.command;
if (typeof cmd !== "string" || !cmd.trim()) passthrough();

// Resolve the git subcommand, skipping global options (-C <val>, -c <val>, --foo, -x).
const subMatch = cmd.match(
  /\bgit\b((?:\s+(?:-C\s+\S+|-c\s+\S+|--[^\s]+|-[A-Za-z]))*)\s+([a-z][a-z-]*)/
);
const sub = subMatch ? subMatch[2] : null;

// Only commit/push are gated. Anything else is none of this hook's business.
if (sub !== "commit" && sub !== "push") passthrough();

// Extract the repo path from -C <path> (paths in this setup have no spaces).
const cdir = (cmd.match(/-C\s+("([^"]+)"|'([^']+)'|(\S+))/) || [])
  .slice(2)
  .find(Boolean);

const usesWsl = /\bwsl(\.exe)?\b/.test(cmd);
const gitPrefix = usesWsl ? "wsl git" : "git";
const cArg = cdir ? ` -C "${cdir}"` : "";

// For push, an explicit protected ref in the command is enough to gate immediately.
if (sub === "push") {
  const tokens = cmd.split(/\s+/);
  if (tokens.some((t) => PROTECTED.has(t.toLowerCase()))) {
    emit("ask", 'Push nomeia uma branch protegida — requer tua aprovação.');
  }
}

// Resolve the current branch of the target repo.
let branch;
try {
  branch = execSync(`${gitPrefix}${cArg} rev-parse --abbrev-ref HEAD`, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
    timeout: 10000,
  }).trim();
} catch {
  emit("ask", "Não consegui determinar a branch atual — aprovação requerida por segurança.");
}

if (!branch || branch === "HEAD") {
  emit("ask", "Branch indeterminada (detached HEAD?) — aprovação requerida por segurança.");
}

if (PROTECTED.has(branch.toLowerCase())) {
  emit("ask", `${sub} na branch protegida "${branch}" — requer tua aprovação.`);
}

emit("allow", `${sub} na branch "${branch}" (não protegida) — liberado.`);
