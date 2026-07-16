/** Unit tests for the eval trace linter in evals/checks.mjs. */

import { test } from "node:test";
import assert from "node:assert/strict";
import { bashCommands, lintTrace } from "../evals/checks.mjs";

/** Build a stream-json-style trace from a list of Bash command strings. */
function traceOf(...commands) {
  return [{ message: { content: commands.map((command) => ({ type: "tool_use", name: "Bash", input: { command } })) } }];
}

test("bashCommands pulls Bash tool_use commands, ignores other events", () => {
  const trace = [
    { message: { content: [{ type: "text", text: "thinking" }] } },
    { message: { content: [{ type: "tool_use", name: "Read", input: { file_path: "x" } }] } },
    ...traceOf("node probe_env.mjs", "ffmpeg -i in.mp4 out.mp4"),
  ];
  assert.deepEqual(bashCommands(trace), ["node probe_env.mjs", "ffmpeg -i in.mp4 out.mp4"]);
  assert.deepEqual(bashCommands([]), []);
});

test("clean local pipeline passes", () => {
  const r = lintTrace(traceOf(
    "node probe_env.mjs",
    "node extract_frames.mjs in.mp4 --outdir ./f",
    "node transcribe.mjs in.mp4 --outdir ./t --backend auto",
    "node verify_analysis.mjs --frames-manifest ./f/frames.json",
  ));
  assert.equal(r.pass, true, r.violations.join("; "));
  assert.equal(r.commandCount, 4);
});

test("cloud transcription/vision API calls fail the local-only rule", () => {
  for (const cmd of [
    "curl https://api.openai.com/v1/audio/transcriptions -F file=@a.wav",
    "curl https://generativelanguage.googleapis.com/v1/models",
    "python -c \"openai.Audio.transcribe('whisper-1', f)\"",
  ]) {
    const r = lintTrace(traceOf(cmd));
    assert.equal(r.pass, false, `should reject: ${cmd}`);
    assert.ok(r.violations.some((v) => /local\/free contract/.test(v)));
  }
});

test("uploading the source media fails", () => {
  const r = lintTrace(traceOf("scp ./recording.mp4 user@host:/tmp/"));
  assert.equal(r.pass, false);
  assert.ok(r.violations.some((v) => /stay local/.test(v)));
});

test("per-case include / exclude / any_of assertions are enforced", () => {
  const trace = traceOf("node extract_frames.mjs in.mp4 --outdir ./f");

  assert.equal(lintTrace(trace, { trace_must_include: ["extract_frames"] }).pass, true);
  const missing = lintTrace(trace, { trace_must_include: ["transcribe"] });
  assert.equal(missing.pass, false);
  assert.ok(missing.violations.some((v) => /missing required token: transcribe/.test(v)));

  assert.equal(lintTrace(trace, { trace_must_exclude: ["--diarize"] }).pass, true);
  assert.equal(lintTrace(trace, { trace_must_exclude: ["extract_frames"] }).pass, false);

  assert.equal(lintTrace(trace, { trace_any_of: ["frames.json", "extract_frames"] }).pass, true);
  assert.equal(lintTrace(trace, { trace_any_of: ["nope", "nada"] }).pass, false);
});
