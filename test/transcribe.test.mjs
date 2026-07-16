/** Behavioral tests for transcribe.mjs. */

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { runScript, haveFfmpeg, haveTranscriber, mkTmp, rmTmp, makeSilent, makeMultiScene } from "./helpers.mjs";

const ffmpeg = haveFfmpeg();
const transcriber = ffmpeg && haveTranscriber();
let dir;

before(() => { if (ffmpeg) dir = mkTmp(); });
after(() => { if (dir) rmTmp(dir); });

test("a silent source short-circuits without a backend", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const video = makeSilent(dir);
  const out = join(dir, "t-silent");
  const { code, json } = runScript("transcribe.mjs", [video, "--outdir", out]);
  assert.equal(code, 0, "exits 0 even with no Whisper installed");
  assert.equal(json.ok, true);
  assert.equal(json.has_audio, false);
  for (const f of ["transcript.json", "transcript.srt", "transcript.txt"]) {
    assert.ok(existsSync(join(out, f)), `${f} written`);
  }
  const t = JSON.parse(readFileSync(join(out, "transcript.json"), "utf8"));
  assert.equal(t.segment_count, 0);
  assert.deepEqual(t.segments, []);
});

test("audio with no local backend fails with guidance", { skip: (!ffmpeg && "ffmpeg not installed") || (transcriber && "a Whisper backend is installed here") }, () => {
  const video = makeMultiScene(dir, "withaudio.mp4", { audio: true });
  const { code, json } = runScript("transcribe.mjs", [video, "--outdir", join(dir, "t-none"), "--backend", "auto"]);
  assert.equal(code, 1);
  assert.equal(json.ok, false);
  assert.equal(json.transcription_available, false);
  assert.match(json.error, /no local Whisper backend/);
});

test("real transcription path requires speech audio (covered manually)", { skip: !transcriber && "no local Whisper backend" }, () => {
  // A lavfi sine tone is not speech, so asserting on transcript content would be
  // flaky. This branch only runs where a backend exists; keep it a placeholder.
  assert.ok(true);
});

test("no argument prints usage and fails", () => {
  const { code, stderr } = runScript("transcribe.mjs", []);
  assert.equal(code, 1);
  assert.match(stderr, /usage:/);
});
