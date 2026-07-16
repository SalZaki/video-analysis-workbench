#!/usr/bin/env node
/**
 * extract_frames.mjs — sample timestamped frames from a video for Claude to read.
 *
 * Produces JPEGs named by their timestamp plus a `frames.json` manifest that
 * pairs every file with its exact time in the source. Claude reads the frames
 * (as images) and uses the manifest to ground statements in real timestamps.
 *
 * Usage:
 *   node extract_frames.mjs <input> --outdir <dir>
 *     [--mode scene|interval|keyframe]   (default: scene)
 *     [--scene-threshold 0.4]            (scene mode: 0..1, lower = more frames)
 *     [--interval 5]                     (interval mode: seconds between frames)
 *     [--max-frames 60]                  (cap; evenly subsampled if exceeded)
 *     [--width 640]                      (frame width; height keeps aspect, even)
 *     [--format jpg|png]                 (default: jpg)
 *     [--montage]                        (also write a contact-sheet montage)
 *
 * Prints a summary JSON to stdout. Zero dependencies (Node stdlib + ffmpeg).
 */

import { spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const argv = process.argv.slice(2);
const input = argv[0];
if (!input || input.startsWith("--")) {
  console.error("usage: extract_frames.mjs <input> --outdir <dir> [--mode scene|interval|keyframe] [...]");
  process.exit(1);
}
const opt = (name, def) => {
  const i = argv.indexOf(name);
  if (i < 0) return def;
  const next = argv[i + 1];
  return next !== undefined && !next.startsWith("--") ? next : "true";
};

const outdir = opt("--outdir", join(process.cwd(), "frames"));
const mode = opt("--mode", "scene");
const sceneThreshold = Number(opt("--scene-threshold", "0.4"));
const interval = Number(opt("--interval", "5"));
const maxFrames = Number(opt("--max-frames", "60"));
const width = Number(opt("--width", "640"));
const format = opt("--format", "jpg");
const wantMontage = opt("--montage", "false") === "true";

function sh(cmd, args, timeout = 600_000) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  return { missing: r.error?.code === "ENOENT", code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

function fail(msg) {
  console.log(JSON.stringify({ ok: false, error: msg }, null, 2));
  process.exit(1);
}

// --- probe input ---------------------------------------------------------

const probeRaw = sh("ffprobe", ["-v", "error", "-print_format", "json", "-show_format", "-show_streams", input], 30_000);
if (probeRaw.missing) fail("ffprobe not found on PATH");
let probe;
try { probe = JSON.parse(probeRaw.out); } catch { fail("could not read input: " + input); }
const vstream = (probe.streams ?? []).find((s) => s.codec_type === "video");
if (!vstream) fail("no video stream in input: " + input);
const duration = Number(probe.format?.duration ?? vstream.duration ?? 0);
if (!(duration > 0)) fail("could not determine input duration");

// --- choose timestamps ---------------------------------------------------

/** Parse pts_time values printed by the showinfo filter (to stderr). */
function selectTimestamps(filter) {
  const r = sh("ffmpeg", ["-hide_banner", "-nostats", "-i", input, "-vf", `${filter},showinfo`, "-an", "-f", "null", "-"]);
  const ts = [];
  for (const m of r.out.matchAll(/pts_time:([0-9.]+)/g)) ts.push(parseFloat(m[1]));
  return ts;
}

function intervalTimestamps() {
  const ts = [];
  for (let t = 0; t < duration; t += interval) ts.push(Number(t.toFixed(3)));
  return ts;
}

/** Evenly reduce a list to at most `cap` items, preserving first and last. */
function subsample(list, cap) {
  if (list.length <= cap) return list;
  const out = [];
  for (let i = 0; i < cap; i++) out.push(list[Math.round((i * (list.length - 1)) / (cap - 1))]);
  return [...new Set(out)];
}

let timestamps;
let effectiveMode = mode;
if (mode === "interval") {
  timestamps = intervalTimestamps();
} else if (mode === "keyframe") {
  timestamps = selectTimestamps("select='eq(pict_type\\,I)'");
  if (timestamps.length < 2) { effectiveMode = "interval"; timestamps = intervalTimestamps(); }
} else {
  // scene (default): fall back to interval when the source has no detectable cuts
  timestamps = selectTimestamps(`select='gt(scene\\,${sceneThreshold})'`);
  // always include t=0 so short/static clips still yield an opening frame
  if (!timestamps.includes(0)) timestamps.unshift(0);
  if (timestamps.length < 2) { effectiveMode = "interval"; timestamps = intervalTimestamps(); }
}
timestamps = subsample([...timestamps].sort((a, b) => a - b), maxFrames);
if (timestamps.length === 0) fail("no frames selected");

// --- extract -------------------------------------------------------------

mkdirSync(outdir, { recursive: true });

function label(t) {
  const s = Math.floor(t);
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}-${mm}-${ss}`;
}

const frames = [];
timestamps.forEach((t, i) => {
  const index = String(i + 1).padStart(4, "0");
  const name = `frame_${index}_${label(t)}.${format}`;
  // input-seek (-ss before -i): fast, lands on the nearest decodable frame.
  // Frame-exact output-seek is unnecessary for sampling and much slower.
  const r = sh("ffmpeg", [
    "-hide_banner", "-loglevel", "error", "-ss", String(t), "-i", input,
    "-frames:v", "1", "-vf", `scale=${width}:-2`, "-q:v", "3", "-y", join(outdir, name),
  ], 60_000);
  if (r.code === 0) {
    frames.push({ index: i + 1, file: name, t_seconds: Number(t.toFixed(3)), t_label: label(t) });
  }
});

if (frames.length === 0) fail("ffmpeg produced no frames");

// --- optional montage (best-effort; glob is unsupported on some builds) ---

let montage = null;
if (wantMontage && frames.length > 1) {
  const cols = Math.ceil(Math.sqrt(frames.length));
  const rows = Math.ceil(frames.length / cols);
  const name = `montage.${format}`;
  const r = sh("ffmpeg", [
    "-hide_banner", "-loglevel", "error",
    "-pattern_type", "glob", "-i", join(outdir, `frame_*.${format}`),
    "-vf", `tile=${cols}x${rows}`, "-frames:v", "1", "-q:v", "3", "-y", join(outdir, name),
  ], 120_000);
  if (r.code === 0) montage = name;
}

// --- manifest + summary --------------------------------------------------

const manifest = {
  ok: true,
  input,
  outdir,
  mode: effectiveMode,
  requested_mode: mode,
  scene_threshold: mode === "scene" ? sceneThreshold : undefined,
  interval: effectiveMode === "interval" ? interval : undefined,
  width,
  format,
  duration: Number(duration.toFixed(3)),
  count: frames.length,
  montage,
  frames,
};
writeFileSync(join(outdir, "frames.json"), JSON.stringify(manifest, null, 2));

console.log(JSON.stringify({
  ok: true,
  outdir,
  manifest: join(outdir, "frames.json"),
  mode: effectiveMode,
  count: frames.length,
  duration: manifest.duration,
  montage: montage ? join(outdir, montage) : null,
  first: frames[0]?.t_label,
  last: frames[frames.length - 1]?.t_label,
}, null, 2));
process.exit(0);
