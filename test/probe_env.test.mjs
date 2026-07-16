/** Behavioral tests for probe_env.mjs (runs the script as a subprocess). */

import { test } from "node:test";
import assert from "node:assert/strict";
import { runScript, haveFfmpeg } from "./helpers.mjs";

const ffmpeg = haveFfmpeg();

test("probe reports a well-formed capability object", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const { code, json } = runScript("probe_env.mjs", []);
  assert.equal(code, 0, "exits 0 when ffmpeg is usable");
  assert.ok(json, "prints JSON");
  assert.equal(json.ok, true);
  assert.equal(json.ffmpeg.found, true);
  assert.equal(json.ffprobe.found, true);

  // every known backend is reported with a found flag
  for (const id of ["whisper.cpp", "whisperx", "whisper-ctranslate2", "faster-whisper", "openai-whisper"]) {
    assert.ok(id in json.transcribers, `reports ${id}`);
    assert.equal(typeof json.transcribers[id].found, "boolean");
  }
  assert.equal(typeof json.transcription_available, "boolean");
  assert.ok(Array.isArray(json.whisper_cpp_models));
  assert.ok(Array.isArray(json.hwaccels));
});

test("preferred_transcriber is consistent with availability", { skip: !ffmpeg && "ffmpeg not installed" }, () => {
  const { json } = runScript("probe_env.mjs", []);
  if (json.transcription_available) {
    assert.equal(typeof json.preferred_transcriber, "string");
    assert.equal(json.transcribers[json.preferred_transcriber].found, true, "the preferred backend is one that was found");
  } else {
    assert.equal(json.preferred_transcriber, null);
    assert.ok(json.install_hint?.whisper, "offers install guidance when no backend is present");
  }
});
