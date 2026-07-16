/** Behavioral tests for verify_analysis.mjs. */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { runScript, haveFfmpeg, mkTmp, rmTmp, makeMultiScene, makeSilent } from "./helpers.mjs";

const ffmpeg = haveFfmpeg();
let dir, video;

before(() => { if (ffmpeg) { dir = mkTmp(); video = makeMultiScene(dir); } });
after(() => { if (dir) rmTmp(dir); });

test("valid extracted frames pass verification", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const out = join(dir, "ok");
  runScript("extract_frames.mjs", [video, "--outdir", out, "--mode", "interval", "--interval", "3"]);
  const { code, json } = runScript("verify_analysis.mjs", ["--frames-manifest", join(out, "frames.json"), "--expect-frames-min", "3"]);
  assert.equal(code, 0);
  assert.equal(json.passed, true);
});

test("an empty frame set fails --expect-frames-min", () => {
  const dd = mkTmp();
  try {
    const manifest = join(dd, "frames.json");
    writeFileSync(manifest, JSON.stringify({ frames: [], outdir: dd }));
    const { code, json } = runScript("verify_analysis.mjs", ["--frames-manifest", manifest, "--expect-frames-min", "1"]);
    assert.equal(code, 1);
    assert.equal(json.passed, false);
    assert.ok(json.checks.some((c) => c.name === "frames_count_min" && !c.passed));
  } finally { rmTmp(dd); }
});

test("a no-audio transcript verifies as an accepted outcome", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const out = join(dir, "silent-t");
  runScript("transcribe.mjs", [makeSilent(dir, "s2.mp4"), "--outdir", out]);
  const { code, json } = runScript("verify_analysis.mjs", ["--transcript", join(out, "transcript.json"), "--expect-transcript"]);
  assert.equal(code, 0);
  assert.equal(json.passed, true);
  assert.ok(json.checks.some((c) => c.name === "transcript_no_audio_ok"));
});

test("out-of-order transcript timestamps fail the sanity check", () => {
  const dd = mkTmp();
  try {
    const t = join(dd, "transcript.json");
    writeFileSync(t, JSON.stringify({
      has_audio: true, segment_count: 2,
      segments: [{ start: 5, end: 6, text: "later" }, { start: 0, end: 1, text: "earlier" }],
    }));
    const { code, json } = runScript("verify_analysis.mjs", ["--transcript", t]);
    assert.equal(code, 1);
    assert.equal(json.passed, false);
    assert.ok(json.checks.some((c) => c.name === "transcript_timestamps_sane" && !c.passed));
  } finally { rmTmp(dd); }
});

test("a malformed manifest fails rather than throwing", () => {
  const dd = mkTmp();
  try {
    const manifest = join(dd, "frames.json");
    writeFileSync(manifest, "{ not json");
    const { code, json } = runScript("verify_analysis.mjs", ["--frames-manifest", manifest]);
    assert.equal(code, 1);
    assert.equal(json.passed, false);
  } finally { rmTmp(dd); }
});

test("no flags prints usage and fails", () => {
  const { code, stderr } = runScript("verify_analysis.mjs", []);
  assert.equal(code, 1);
  assert.match(stderr, /usage:/);
});
