#!/usr/bin/env node
/**
 * verify_analysis.mjs — assert that extracted frames and/or a transcript are
 * sound before Claude reasons over them. Catches the silent failure modes:
 * empty frame dirs, unreadable images, non-monotonic or empty transcripts.
 *
 * Usage:
 *   node verify_analysis.mjs
 *     [--frames-manifest <frames.json>]   (validates frames listed within)
 *     [--transcript <transcript.json>]
 *     [--expect-frames-min 3]
 *     [--expect-transcript]               (require non-empty transcript IF audio present)
 *
 * With no flags it errors (nothing to check). Exit 0 = all checks passed.
 * Output is a single JSON object with `passed`, `checks[]`, and `properties`.
 * Zero dependencies (Node stdlib + ffprobe).
 */

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const argv = process.argv.slice(2);
const opt = (name, def) => {
  const i = argv.indexOf(name);
  if (i < 0) return def;
  const next = argv[i + 1];
  return next !== undefined && !next.startsWith("--") ? next : "true";
};
const has = (name) => argv.includes(name);

const framesManifest = opt("--frames-manifest", null);
const transcriptPath = opt("--transcript", null);
const expectFramesMin = Number(opt("--expect-frames-min", "0"));
const expectTranscript = has("--expect-transcript");

if (!framesManifest && !transcriptPath) {
  console.error("usage: verify_analysis.mjs [--frames-manifest frames.json] [--transcript transcript.json] [...]");
  process.exit(1);
}

const checks = [];
const check = (name, passed, expected, actual) => checks.push({ name, passed, expected, actual });
const properties = {};

function sh(cmd, args, timeout = 30_000) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout });
  return { missing: r.error?.code === "ENOENT", code: r.status, out: (r.stdout ?? "") + (r.stderr ?? "") };
}

/** ffprobe an image; returns {width,height} or null if unreadable. */
function imageDims(file) {
  const r = sh("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height", "-of", "json", file]);
  if (r.code !== 0) return null;
  try { const s = JSON.parse(r.out).streams?.[0]; return s ? { width: s.width, height: s.height } : null; } catch { return null; }
}

// --- frames --------------------------------------------------------------

if (framesManifest) {
  if (!existsSync(framesManifest)) {
    check("frames_manifest_exists", false, "readable frames.json", "missing: " + framesManifest);
  } else {
    let manifest;
    try { manifest = JSON.parse(readFileSync(framesManifest, "utf8")); } catch { manifest = null; }
    if (!manifest || !Array.isArray(manifest.frames)) {
      check("frames_manifest_valid", false, "frames[] array", "unparseable manifest");
    } else {
      const dir = manifest.outdir && existsSync(manifest.outdir) ? manifest.outdir : dirname(framesManifest);
      const frames = manifest.frames;
      properties.frame_count = frames.length;
      properties.frames_mode = manifest.mode;
      properties.frames_duration = manifest.duration;

      check("frames_count_min", frames.length >= expectFramesMin, `>= ${expectFramesMin}`, frames.length);

      // every referenced file must exist and be non-empty
      const missing = frames.filter((f) => { const p = join(dir, f.file); return !existsSync(p) || statSync(p).size === 0; });
      check("frame_files_present", missing.length === 0, "all frame files exist & non-empty", missing.length ? `${missing.length} missing/empty` : "ok");

      // timestamps monotonic non-decreasing
      const ts = frames.map((f) => f.t_seconds);
      const monotonic = ts.every((v, i) => i === 0 || v >= ts[i - 1]);
      check("timestamps_monotonic", monotonic, "non-decreasing t_seconds", monotonic ? "ok" : "out of order");

      // confirm first/middle/last decode as images (not just non-empty files)
      if (frames.length) {
        const sample = [...new Set([0, Math.floor(frames.length / 2), frames.length - 1])];
        const dims = sample.map((i) => imageDims(join(dir, frames[i].file)));
        const readable = dims.every(Boolean);
        check("frames_readable", readable, "sampled frames decode as images", readable ? `e.g. ${dims[0].width}x${dims[0].height}` : "unreadable frame");
        if (dims[0]) properties.frame_dimensions = `${dims[0].width}x${dims[0].height}`;
      }
    }
  }
}

// --- transcript ----------------------------------------------------------

if (transcriptPath) {
  if (!existsSync(transcriptPath)) {
    check("transcript_exists", false, "readable transcript.json", "missing: " + transcriptPath);
  } else {
    let t;
    try { t = JSON.parse(readFileSync(transcriptPath, "utf8")); } catch { t = null; }
    if (!t) {
      check("transcript_valid", false, "parseable JSON", "unparseable");
    } else {
      properties.has_audio = t.has_audio;
      properties.language = t.language;
      properties.segment_count = t.segment_count ?? (t.segments?.length ?? 0);
      properties.word_count = t.word_count;

      if (t.has_audio === false) {
        // no audio is a legitimate outcome, not a failure
        check("transcript_no_audio_ok", true, "no-audio source handled", "no audio stream");
      } else {
        const segs = t.segments ?? [];
        if (expectTranscript) check("transcript_non_empty", segs.length > 0, ">= 1 segment", segs.length);
        const monotonic = segs.every((s, i) => s.end >= s.start && (i === 0 || s.start >= segs[i - 1].start));
        check("transcript_timestamps_sane", monotonic, "start<=end, non-decreasing starts", monotonic ? "ok" : "out of order");
        const allText = segs.every((s) => (s.text ?? "").trim().length > 0);
        check("transcript_segments_have_text", segs.length === 0 || allText, "every segment has text", allText ? "ok" : "empty segment present");
      }
    }
  }
}

const passed = checks.every((c) => c.passed);
console.log(JSON.stringify({ passed, checks, properties }, null, 2));
process.exit(passed ? 0 : 1);
