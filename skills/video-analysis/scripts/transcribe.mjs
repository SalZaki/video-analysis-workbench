#!/usr/bin/env node
/**
 * transcribe.mjs — transcribe a video's audio with a local Whisper backend.
 *
 * Extracts 16 kHz mono audio with ffmpeg, runs whichever local Whisper backend
 * is installed (whisper.cpp preferred), and normalises every backend's output
 * to one shape: transcript.json + transcript.srt + transcript.txt in --outdir.
 *
 * Usage:
 *   node transcribe.mjs <input> --outdir <dir>
 *     [--backend auto|whisper.cpp|whisperx|whisper-ctranslate2|faster-whisper|openai-whisper]
 *     [--model base.en]      (name for CLI backends, or a ggml path for whisper.cpp)
 *     [--language auto]      (e.g. en, es, fr; auto-detects when omitted)
 *     [--diarize]            (whisperx only; labels speakers, needs pyannote)
 *
 * Prints a summary JSON to stdout. Zero npm dependencies (Node stdlib + ffmpeg
 * + a local Whisper install). Exit 0 on success, including the no-audio case.
 */

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const argv = process.argv.slice(2);
const input = argv[0];
if (!input || input.startsWith("--")) {
  console.error("usage: transcribe.mjs <input> --outdir <dir> [--backend auto] [--model base.en] [--language auto] [--diarize]");
  process.exit(1);
}
const opt = (name, def) => {
  const i = argv.indexOf(name);
  if (i < 0) return def;
  const next = argv[i + 1];
  return next !== undefined && !next.startsWith("--") ? next : "true";
};
const has = (name) => argv.includes(name);

const outdir = opt("--outdir", join(process.cwd(), "transcript"));
let backend = opt("--backend", "auto");
const model = opt("--model", "base.en");
const language = opt("--language", "auto");
const diarize = has("--diarize");

function sh(cmd, args, timeout = 3_600_000) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout, maxBuffer: 64 * 1024 * 1024 });
  return { missing: r.error?.code === "ENOENT", code: r.status, out: (r.stdout ?? "") + (r.stderr ?? ""), stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
}
function fail(msg, extra = {}) {
  console.log(JSON.stringify({ ok: false, error: msg, ...extra }, null, 2));
  process.exit(1);
}

// --- check for audio first -----------------------------------------------
// A silent source needs no transcription and no backend — short-circuit so
// visual-only pipelines run on machines without any Whisper install.

const aProbe = sh("ffprobe", ["-v", "error", "-select_streams", "a", "-show_entries", "stream=index", "-of", "json", input], 30_000);
if (aProbe.missing) fail("ffprobe not found on PATH");
const hasAudio = (() => { try { return (JSON.parse(aProbe.out).streams ?? []).length > 0; } catch { return false; } })();

mkdirSync(outdir, { recursive: true });

if (!hasAudio) {
  const empty = { ok: true, has_audio: false, backend, model, note: "source has no audio stream — nothing to transcribe (do visual-only analysis)", language: null, duration: 0, segment_count: 0, word_count: 0, segments: [], text: "" };
  writeFileSync(join(outdir, "transcript.json"), JSON.stringify(empty, null, 2));
  writeFileSync(join(outdir, "transcript.srt"), "");
  writeFileSync(join(outdir, "transcript.txt"), "");
  console.log(JSON.stringify({ ok: true, has_audio: false, backend, note: empty.note }, null, 2));
  process.exit(0);
}

// --- detect backend (only reached when there IS audio) --------------------

function binExists(cmd) { return !sh(cmd, ["--help"], 15_000).missing; }
function pyModule(mod) {
  for (const py of ["python3", "python"]) {
    const r = sh(py, ["-c", `import ${mod}`], 25_000);
    if (r.missing) continue;
    if (r.code === 0) return py;
    return null;
  }
  return null;
}

const BACKENDS = ["whisper.cpp", "whisperx", "whisper-ctranslate2", "faster-whisper", "openai-whisper"];
function resolveBin(id) {
  if (id === "whisper.cpp") return ["whisper-cli", "whisper-cpp"].find(binExists) ?? null;
  if (id === "whisperx") return binExists("whisperx") ? "whisperx" : null;
  if (id === "whisper-ctranslate2") return binExists("whisper-ctranslate2") ? "whisper-ctranslate2" : null;
  if (id === "openai-whisper") return binExists("whisper") ? "whisper" : null;
  return null;
}
if (backend === "auto") {
  backend = BACKENDS.find((id) => (id === "faster-whisper" ? pyModule("faster_whisper") : resolveBin(id))) ?? null;
  if (!backend) {
    fail("no local Whisper backend found — run probe_env.mjs for install instructions", { transcription_available: false });
  }
}

// --- extract 16 kHz mono PCM (the input every Whisper backend expects) ----

const wav = join(outdir, "audio.wav");
const ax = sh("ffmpeg", ["-hide_banner", "-loglevel", "error", "-i", input, "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-y", wav], 600_000);
if (ax.code !== 0 || !existsSync(wav)) fail("failed to extract audio: " + ax.stderr.split("\n")[0]);

// --- run the backend, normalise to { segments:[{start,end,text,speaker?}] } ---

function resolveGgmlModel(m) {
  if (existsSync(m)) return m; // an explicit path
  const wanted = /^ggml-.*\.bin$/.test(m) ? m : `ggml-${m}.bin`;
  const dirs = [
    process.env.WHISPER_CPP_MODEL && dirname(process.env.WHISPER_CPP_MODEL),
    process.env.WHISPER_CPP_MODEL_DIR,
    join(process.cwd(), "models"), process.cwd(),
    join(homedir(), ".cache", "whisper.cpp"),
    join(homedir(), "whisper.cpp", "models"),
    "/usr/local/share/whisper.cpp", "/opt/homebrew/share/whisper.cpp",
  ].filter(Boolean);
  for (const d of dirs) { const p = join(d, wanted); if (existsSync(p)) return p; }
  return null;
}

let normalized;

if (backend === "whisper.cpp") {
  const bin = resolveBin("whisper.cpp");
  const modelPath = resolveGgmlModel(model);
  if (!modelPath) fail(`whisper.cpp model not found for "${model}". Download one, e.g.: curl -L -o ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin`);
  const outBase = join(outdir, "_wcpp");
  // pass -l explicitly (incl. "auto") — omitting it makes whisper.cpp assume English
  const args = ["-m", modelPath, "-f", wav, "-oj", "-of", outBase, "-l", language || "auto"];
  const r = sh(bin, args);
  if (r.code !== 0) fail("whisper.cpp failed: " + r.stderr.split("\n").slice(-3).join(" ").trim());
  const raw = JSON.parse(readFileSync(outBase + ".json", "utf8"));
  const segments = (raw.transcription ?? []).map((s) => ({
    start: (s.offsets?.from ?? 0) / 1000,
    end: (s.offsets?.to ?? 0) / 1000,
    text: (s.text ?? "").trim(),
  })).filter((s) => s.text);
  normalized = { language: raw.result?.language ?? (language === "auto" ? null : language), segments };
} else {
  // whisperx / whisper-ctranslate2 / openai-whisper share the OpenAI-Whisper CLI
  // surface; faster-whisper runs through a tiny inline Python runner.
  if (backend === "faster-whisper") {
    const py = pyModule("faster_whisper");
    if (!py) fail("faster-whisper Python module not importable");
    const jsonOut = join(outdir, "_fw.json");
    const script =
      "import json,sys\n" +
      "from faster_whisper import WhisperModel\n" +
      "wav, model, lang, out = sys.argv[1:5]\n" +
      "m = WhisperModel(model, device='auto', compute_type='int8')\n" +
      "segs, info = m.transcribe(wav, language=(None if lang=='auto' else lang), vad_filter=True)\n" +
      "segs = [{'start': s.start, 'end': s.end, 'text': s.text.strip()} for s in segs]\n" +
      "json.dump({'language': info.language, 'segments': segs}, open(out,'w'))\n";
    const r = sh(py, ["-c", script, wav, model, language, jsonOut]);
    if (r.code !== 0 || !existsSync(jsonOut)) fail("faster-whisper failed: " + r.stderr.split("\n").slice(-3).join(" ").trim());
    const raw = JSON.parse(readFileSync(jsonOut, "utf8"));
    normalized = { language: raw.language ?? null, segments: (raw.segments ?? []).filter((s) => s.text) };
  } else {
    const bin = resolveBin(backend);
    if (!bin) fail(`backend ${backend} not installed`);
    const args = [wav, "--model", model, "--output_dir", outdir, "--output_format", "json"];
    if (language && language !== "auto") args.push("--language", language);
    if (diarize && backend === "whisperx") args.push("--diarize");
    const r = sh(bin, args);
    if (r.code !== 0) fail(`${backend} failed: ` + r.stderr.split("\n").slice(-3).join(" ").trim());
    // these CLIs write <audio-basename>.json into --output_dir
    const stem = basename(wav).replace(/\.wav$/, "");
    const jsonFile = existsSync(join(outdir, stem + ".json"))
      ? join(outdir, stem + ".json")
      : readdirSync(outdir).map((f) => join(outdir, f)).find((f) => f.endsWith(".json") && !f.endsWith("transcript.json"));
    if (!jsonFile) fail(`${backend} produced no JSON output`);
    const raw = JSON.parse(readFileSync(jsonFile, "utf8"));
    const segments = (raw.segments ?? []).map((s) => ({
      start: Number(s.start ?? 0), end: Number(s.end ?? 0), text: (s.text ?? "").trim(),
      ...(s.speaker ? { speaker: s.speaker } : {}),
    })).filter((s) => s.text);
    normalized = { language: raw.language ?? null, segments };
  }
}

// --- write normalized outputs --------------------------------------------

const segments = normalized.segments;
const fullText = segments.map((s) => s.text).join(" ").replace(/\s+/g, " ").trim();
const wordCount = fullText ? fullText.split(/\s+/).length : 0;
const dur = segments.length ? Math.max(...segments.map((s) => s.end)) : 0;

function srtTime(t) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
  const mmm = String(ms % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${mmm}`;
}
const srt = segments.map((s, i) =>
  `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.speaker ? `[${s.speaker}] ` : ""}${s.text}\n`
).join("\n");
const txt = segments.map((s) => `[${srtTime(s.start).slice(0, 8)}]${s.speaker ? ` ${s.speaker}:` : ""} ${s.text}`).join("\n");

const result = {
  ok: true, has_audio: true, backend, model,
  language: normalized.language,
  duration: Number(dur.toFixed(3)),
  segment_count: segments.length,
  word_count: wordCount,
  segments, text: fullText,
};
writeFileSync(join(outdir, "transcript.json"), JSON.stringify(result, null, 2));
writeFileSync(join(outdir, "transcript.srt"), srt);
writeFileSync(join(outdir, "transcript.txt"), txt);

console.log(JSON.stringify({
  ok: true, has_audio: true, backend, model,
  language: normalized.language, duration: result.duration,
  segment_count: segments.length, word_count: wordCount,
  transcript_json: join(outdir, "transcript.json"),
  transcript_srt: join(outdir, "transcript.srt"),
}, null, 2));
process.exit(0);
