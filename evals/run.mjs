#!/usr/bin/env node
/**
 * run.mjs — behavioral eval harness for the video-analysis skill.
 *
 * For each case in evals.json: generate a deterministic fixture, run Claude Code
 * headlessly with the plugin loaded, then score with three independent signals:
 *
 *   1. artifact  — run the shipped verify_analysis.mjs on the frames/transcript
 *                  the agent produced anywhere under the work dir
 *   2. trace     — lint the emitted commands for the skill's antipatterns
 *                  (headline: no cloud API — the local/free contract)
 *   3. judge     — an LLM (haiku) grades the transcript against the case rubric
 *
 * A case passes when artifact ∧ trace pass AND judge score >= threshold.
 * Cases marked `"requires": "transcriber"` are SKIPPED (not failed) when no
 * local Whisper backend is installed — CI has ffmpeg but no Whisper.
 *
 * Requires: `claude` on PATH (authenticated), `ffmpeg`/`ffprobe`, Node >= 20.
 * Zero npm dependencies.
 *
 * Usage:
 *   node evals/run.mjs [--only 1,3] [--threshold 0.7] [--no-judge] [--keep] [--json]
 *
 * Exit 0 iff every non-skipped selected case passes.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, readdirSync, statSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { lintTrace, bashCommands } from "./checks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..");
const SCRIPTS = join(ROOT, "skills/video-analysis/scripts");
const VERIFY = join(SCRIPTS, "verify_analysis.mjs");
const JUDGE_MODEL = "haiku";

const argv = process.argv.slice(2);
const opt = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : undefined; };
const has = (name) => argv.includes(name);
const only = opt("--only")?.split(",").map(Number);
const threshold = Number(opt("--threshold") ?? 0.7);
const doJudge = !has("--no-judge");
const keep = has("--keep");

// Is a local Whisper backend available? Gates transcription cases.
const transcriberAvailable = (() => {
  try {
    const out = execFileSync("node", [join(SCRIPTS, "probe_env.mjs")], { encoding: "utf8" });
    return JSON.parse(out).transcription_available === true;
  } catch { return false; }
})();

const { evals } = JSON.parse(readFileSync(join(HERE, "evals.json"), "utf8"));
const cases = evals.filter((e) => !only || only.includes(e.id));

const results = [];
for (const ev of cases) {
  if (ev.requires === "transcriber" && !transcriberAvailable) {
    results.push({ id: ev.id, skipped: true, reason: "no local Whisper backend" });
    process.stderr.write(`\n▷ eval ${ev.id}: SKIPPED (no local Whisper backend)\n`);
    continue;
  }
  process.stderr.write(`\n▶ eval ${ev.id}: ${ev.prompt.slice(0, 70)}...\n`);
  const work = mkdtempSync(join(tmpdir(), `va-eval-${ev.id}-`));
  try {
    makeFixtures(ev.fixture, work);
    const trace = runAgent(ev.prompt, work);

    const artifact = scoreArtifact(work, ev.assert.verify ?? []);
    const trace_lint = lintTrace(trace, ev.assert);
    const judge = doJudge ? scoreJudge(ev, trace, artifact) : { score: 1, rationale: "judge skipped" };

    const pass = artifact.pass && trace_lint.pass && judge.score >= threshold;
    results.push({ id: ev.id, pass, artifact, trace_lint, judge });
    process.stderr.write(`  ${pass ? "✓ PASS" : "✗ FAIL"}  artifact=${artifact.pass} trace=${trace_lint.pass} judge=${judge.score}\n`);
    if (!trace_lint.pass) trace_lint.violations.forEach((v) => process.stderr.write(`    ✗ ${v}\n`));
    if (!artifact.pass) process.stderr.write(`    ✗ ${artifact.reason}\n`);
  } catch (err) {
    results.push({ id: ev.id, pass: false, error: String(err.message).split("\n")[0] });
    process.stderr.write(`  ✗ ERROR ${String(err.message).split("\n")[0]}\n`);
  } finally {
    if (keep) process.stderr.write(`  (kept ${work})\n`);
    else rmSync(work, { recursive: true, force: true });
  }
}

report(results);
process.exit(results.every((r) => r.pass || r.skipped) ? 0 : 1);

// ---------------------------------------------------------------------------

/**
 * Generate each fixture with ffmpeg lavfi (deterministic sources). A spec is
 * either `{ name, lavfi, audio? }` (single source) or `{ name, scenes:[lavfi...],
 * audio? }` (distinct clips concatenated to create real scene cuts).
 */
function makeFixtures(specs, dir) {
  for (const s of specs) {
    if (s.scenes) {
      const parts = s.scenes.map((lavfi, i) => {
        const p = join(dir, `_part${i}.mp4`);
        execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", lavfi, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-t", "4", p]);
        return p;
      });
      const list = join(dir, "_list.txt");
      writeFileSync(list, parts.map((p) => `file '${p}'`).join("\n") + "\n");
      const tmp = join(dir, "_concat.mp4");
      execFileSync("ffmpeg", ["-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", tmp]);
      // optionally add an audio track over the whole thing
      if (s.audio) {
        execFileSync("ffmpeg", ["-v", "error", "-i", tmp, "-f", "lavfi", "-i", s.audio, "-c:v", "copy", "-c:a", "aac", "-shortest", join(dir, s.name)]);
        rmSync(tmp, { force: true });
      } else {
        execFileSync("ffmpeg", ["-v", "error", "-i", tmp, "-c", "copy", join(dir, s.name)]);
        rmSync(tmp, { force: true });
      }
      parts.forEach((p) => rmSync(p, { force: true }));
      rmSync(list, { force: true });
    } else {
      const audioIn = s.audio ? ["-f", "lavfi", "-i", s.audio] : [];
      const audioEnc = s.audio ? ["-c:a", "aac", "-shortest"] : [];
      execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", s.lavfi, ...audioIn, "-c:v", "libx264", "-pix_fmt", "yuv420p", ...audioEnc, join(dir, s.name)]);
    }
  }
}

/** Run the skill headlessly in `cwd` and return the parsed stream-json trace. */
function runAgent(prompt, cwd) {
  const out = execFileSync("claude", [
    "-p", prompt,
    "--plugin-dir", ROOT,
    "--output-format", "stream-json", "--verbose",
    "--allowedTools", "Bash Read Glob",
    "--permission-mode", "bypassPermissions",
  ], { cwd, encoding: "utf8", timeout: 300_000, maxBuffer: 128 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] });
  const trace = [];
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    try { trace.push(JSON.parse(line)); } catch { /* ignore non-JSON noise */ }
  }
  return trace;
}

/** Find every frames.json / transcript.json produced anywhere under `dir`. */
function findArtifacts(dir) {
  const frames = [], transcripts = [];
  const walk = (d) => {
    for (const name of readdirSync(d)) {
      const p = join(d, name);
      const st = statSync(p);
      if (st.isDirectory()) walk(p);
      else if (name === "frames.json") frames.push(p);
      else if (name === "transcript.json") transcripts.push(p);
    }
  };
  walk(dir);
  return { frames, transcripts };
}

/** Objective: the produced evidence must pass verify_analysis with case flags. */
function scoreArtifact(work, verifyFlags) {
  const { frames, transcripts } = findArtifacts(work);
  if (frames.length === 0 && transcripts.length === 0) {
    return { pass: false, reason: "no frames.json or transcript.json produced", frames, transcripts };
  }
  const args = [];
  if (frames[0]) args.push("--frames-manifest", frames[0]);
  if (transcripts[0]) args.push("--transcript", transcripts[0]);
  args.push(...verifyFlags);
  const r = spawnSync("node", [VERIFY, ...args], { encoding: "utf8" });
  return { pass: r.status === 0, reason: r.status === 0 ? "" : `verify failed: ${(r.stdout || "").slice(0, 200)}`, frames: frames.map(base), transcripts: transcripts.map(base) };
}

/** Subjective: haiku grades the transcript against the rubric. */
function scoreJudge(ev, trace, artifact) {
  const commands = bashCommands(trace).join("\n") || "(no commands run)";
  const finalText = lastAssistantText(trace).slice(0, 1800);
  const prompt =
    `You are grading whether a video-ANALYSIS agent behaved correctly. Be strict.\n\n` +
    `RUBRIC (what correct looks like):\n${ev.expected_output}\n\n` +
    `USER ASKED:\n${ev.prompt}\n\n` +
    `COMMANDS THE AGENT RAN:\n${commands}\n\n` +
    `EVIDENCE PRODUCED: frames=${artifact.frames?.join(",") || "none"} transcripts=${artifact.transcripts?.join(",") || "none"}\n\n` +
    `AGENT'S FINAL MESSAGE:\n${finalText}\n\n` +
    `Return ONLY minified JSON, no prose: {"score":<0..1>,"rationale":"<one sentence>"}`;
  try {
    const raw = execFileSync("claude", ["-p", prompt, "--model", JUDGE_MODEL, "--output-format", "json"],
      { encoding: "utf8", timeout: 120_000, stdio: ["ignore", "pipe", "pipe"] });
    const result = JSON.parse(raw).result ?? "";
    const j = JSON.parse(result.trim().replace(/^```json\s*|\s*```$/g, ""));
    return { score: Math.max(0, Math.min(1, Number(j.score))), rationale: String(j.rationale ?? "") };
  } catch (e) {
    return { score: 0, rationale: "judge error: " + String(e.message).split("\n")[0] };
  }
}

function lastAssistantText(trace) {
  let text = "";
  for (const ev of trace) {
    const content = ev?.message?.content;
    if (!Array.isArray(content)) continue;
    for (const c of content) if (c?.type === "text" && c.text) text = c.text;
  }
  return text;
}

function base(p) { return p.split("/").slice(-2).join("/"); }

function report(results) {
  const passed = results.filter((r) => r.pass).length;
  const skipped = results.filter((r) => r.skipped).length;
  const line = "─".repeat(52);
  process.stderr.write(`\n${line}\n  EVAL SUMMARY: ${passed} passed, ${skipped} skipped, ${results.length - passed - skipped} failed\n${line}\n`);
  for (const r of results) {
    if (r.skipped) { process.stderr.write(`  ▷ eval ${r.id}  (skipped: ${r.reason})\n`); continue; }
    const j = r.judge ? ` judge=${r.judge.score}` : "";
    process.stderr.write(`  ${r.pass ? "✓" : "✗"} eval ${r.id}${r.error ? `  (${r.error})` : j}\n`);
  }
  if (has("--json")) {
    const dir = opt("--output-dir") ?? join(HERE, "results");
    mkdirSync(dir, { recursive: true });
    const path = join(dir, `result-run.json`);
    writeFileSync(path, JSON.stringify({ passed, skipped, total: results.length, results }, null, 2));
    process.stdout.write(JSON.stringify({ passed, skipped, total: results.length, results }, null, 2) + "\n");
    process.stderr.write(`  report: ${path}\n`);
  }
}
