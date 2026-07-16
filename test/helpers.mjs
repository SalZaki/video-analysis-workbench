/**
 * helpers.mjs — shared utilities for the test suite. Pure exports only, no
 * top-level side effects, so the runner can load it without running anything.
 */

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
export const SCRIPTS = join(ROOT, "skills/video-analysis/scripts");

/** True when ffmpeg + ffprobe are usable — tests that need media skip otherwise. */
export function haveFfmpeg() {
  for (const bin of ["ffmpeg", "ffprobe"]) {
    if (spawnSync(bin, ["-version"], { stdio: "ignore" }).error) return false;
  }
  return true;
}

/** True when a local Whisper backend is installed (per probe_env). */
export function haveTranscriber() {
  const r = spawnSync("node", [join(SCRIPTS, "probe_env.mjs")], { encoding: "utf8" });
  try { return JSON.parse(r.stdout).transcription_available === true; } catch { return false; }
}

export function mkTmp() { return mkdtempSync(join(tmpdir(), "va-test-")); }
export function rmTmp(dir) { rmSync(dir, { recursive: true, force: true }); }

/** Run a script as a subprocess; return { code, stdout, stderr, json }. */
export function runScript(script, args) {
  const r = spawnSync("node", [join(SCRIPTS, script), ...args], { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  let json = null;
  try { json = JSON.parse(r.stdout); } catch { /* not JSON */ }
  return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", json };
}

/**
 * Build a 3-scene clip (~12s) with real scene cuts, optionally with an audio
 * track. Returns the output path.
 */
export function makeMultiScene(dir, name = "demo.mp4", { audio = false } = {}) {
  const parts = ["testsrc=s=320x240:r=30", "mandelbrot=s=320x240:r=30", "rgbtestsrc=s=320x240:r=30"].map((src, i) => {
    const p = join(dir, `_p${i}.mp4`);
    execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", src, "-c:v", "libx264", "-pix_fmt", "yuv420p", "-t", "4", p]);
    return p;
  });
  const list = join(dir, "_list.txt");
  writeFileSync(list, parts.map((p) => `file '${p}'`).join("\n") + "\n");
  const silent = join(dir, "_novideo.mp4");
  execFileSync("ffmpeg", ["-v", "error", "-f", "concat", "-safe", "0", "-i", list, "-c", "copy", silent]);
  const out = join(dir, name);
  if (audio) {
    execFileSync("ffmpeg", ["-v", "error", "-i", silent, "-f", "lavfi", "-i", "sine=frequency=440:d=12", "-c:v", "copy", "-c:a", "aac", "-shortest", out]);
  } else {
    execFileSync("ffmpeg", ["-v", "error", "-i", silent, "-c", "copy", out]);
  }
  return out;
}

/** Build a short silent single-scene clip. Returns the output path. */
export function makeSilent(dir, name = "silent.mp4") {
  const out = join(dir, name);
  execFileSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "testsrc=s=320x240:rate=30:duration=6,format=yuv420p", "-c:v", "libx264", out]);
  return out;
}
