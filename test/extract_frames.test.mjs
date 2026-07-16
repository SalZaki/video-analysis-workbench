/** Behavioral tests for extract_frames.mjs. */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runScript, haveFfmpeg, mkTmp, rmTmp, makeMultiScene } from "./helpers.mjs";

const ffmpeg = haveFfmpeg();
let dir, video;

before(() => { if (ffmpeg) { dir = mkTmp(); video = makeMultiScene(dir); } });
after(() => { if (dir) rmTmp(dir); });

test("scene mode writes a valid manifest and readable frames", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const out = join(dir, "scene");
  const { code, json } = runScript("extract_frames.mjs", [video, "--outdir", out, "--mode", "scene", "--scene-threshold", "0.3"]);
  assert.equal(code, 0);
  assert.equal(json.ok, true);
  assert.equal(json.mode, "scene");
  assert.ok(json.count >= 3, `expected >=3 scene frames, got ${json.count}`);

  const manifest = JSON.parse(readFileSync(join(out, "frames.json"), "utf8"));
  assert.equal(manifest.frames.length, json.count);
  for (const f of manifest.frames) assert.ok(existsSync(join(out, f.file)), `${f.file} exists`);

  const ts = manifest.frames.map((f) => f.t_seconds);
  assert.deepEqual(ts, [...ts].sort((a, b) => a - b), "timestamps are non-decreasing");
  assert.ok(manifest.frames.every((f) => /^\d\d-\d\d-\d\d$/.test(f.t_label)), "labels are HH-MM-SS");
});

test("interval mode is deterministic", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const out = join(dir, "interval");
  const { json } = runScript("extract_frames.mjs", [video, "--outdir", out, "--mode", "interval", "--interval", "3"]);
  assert.equal(json.mode, "interval");
  assert.equal(json.count, 4, "0,3,6,9 over a ~12s clip");
});

test("--max-frames caps the count", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const out = join(dir, "capped");
  const { json } = runScript("extract_frames.mjs", [video, "--outdir", out, "--mode", "interval", "--interval", "1", "--max-frames", "5"]);
  assert.ok(json.count <= 5, `expected <=5, got ${json.count}`);
});

test("--width is recorded and applied", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const out = join(dir, "wide");
  runScript("extract_frames.mjs", [video, "--outdir", out, "--mode", "interval", "--interval", "4", "--width", "200"]);
  const manifest = JSON.parse(readFileSync(join(out, "frames.json"), "utf8"));
  assert.equal(manifest.width, 200);
});

test("missing input fails cleanly", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const { code, json } = runScript("extract_frames.mjs", [join(dir, "does-not-exist.mp4"), "--outdir", join(dir, "none")]);
  assert.equal(code, 1);
  assert.equal(json.ok, false);
  assert.ok(json.error);
});

test("no argument prints usage and fails", () => {
  const { code, stderr } = runScript("extract_frames.mjs", []);
  assert.equal(code, 1);
  assert.match(stderr, /usage:/);
});
