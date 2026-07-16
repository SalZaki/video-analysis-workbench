#!/usr/bin/env node
/**
 * probe_env.mjs — detect the local video-analysis capabilities of this machine.
 *
 * Reports ffmpeg/ffprobe and which local Whisper backends are installed, so the
 * caller never invokes a backend or encoder that isn't present.
 *
 * Prints a single JSON object to stdout:
 * {
 *   ok,                              // ffmpeg + ffprobe usable
 *   ffmpeg:  { found, version },
 *   ffprobe: { found, version },
 *   transcribers: { <id>: { found, via, version } },   // local Whisper backends
 *   preferred_transcriber: string | null,              // first available, whisper.cpp first
 *   transcription_available: boolean,
 *   whisper_cpp_models: string[],    // ggml-*.bin files found in common locations
 *   hwaccels: string[],              // ffmpeg decode acceleration
 *   install_hint: { ffmpeg?, whisper? } | null
 * }
 *
 * Zero dependencies. Exit 0 when ffmpeg+ffprobe are usable, 1 otherwise
 * (a transcriber is recommended but not strictly required — visual-only
 * analysis still works without one).
 */

import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir, platform } from "node:os";
import { dirname, join } from "node:path";

/**
 * Run a command capturing stdout+stderr regardless of exit code.
 * `missing` distinguishes "not on PATH" (ENOENT) from "ran but exited non-zero"
 * — many Whisper CLIs print usage and exit 1, which still means "installed".
 */
function sh(cmd, args, timeout = 15_000) {
  const r = spawnSync(cmd, args, { encoding: "utf8", timeout, maxBuffer: 16 * 1024 * 1024 });
  return {
    missing: r.error?.code === "ENOENT",
    code: r.status,
    out: (r.stdout ?? "") + (r.stderr ?? ""),
  };
}

function firstLineVersion(s) {
  if (!s) return null;
  const line = s.split("\n").find((l) => l.trim()) ?? "";
  const m = line.match(/version\s+(\S+)/i);
  return m ? m[1] : null;
}

/** Detect a CLI by presence on PATH; `missing` is the reliable signal. */
function detectBin(cmd) {
  const r = sh(cmd, ["--help"]);
  if (r.missing) return null;
  return { found: true, via: cmd, version: firstLineVersion(r.out) };
}

/** Detect an importable Python module (used for the faster-whisper library). */
function detectPythonModule(mod) {
  for (const py of ["python3", "python"]) {
    const r = sh(py, ["-c", `import ${mod} as m; print(getattr(m, "__version__", ""))`], 25_000);
    if (r.missing) continue; // this interpreter isn't present — try the next
    if (r.code === 0) return { found: true, via: `${py} -c "import ${mod}"`, version: r.out.trim() || null };
    return null; // interpreter exists but the module isn't importable
  }
  return null;
}

// Transcriber backends in preference order. whisper.cpp first: no Python, tiny
// footprint, GGUF models, runs anywhere. The rest are progressively heavier.
const TRANSCRIBERS = [
  { id: "whisper.cpp", bins: ["whisper-cli", "whisper-cpp"] },
  { id: "whisperx", bins: ["whisperx"] },
  { id: "whisper-ctranslate2", bins: ["whisper-ctranslate2"] }, // faster-whisper CLI
  { id: "faster-whisper", module: "faster_whisper" }, // Python library
  { id: "openai-whisper", bins: ["whisper"] }, // reference implementation (torch)
];

function detectTranscriber(spec) {
  if (spec.bins) {
    for (const bin of spec.bins) {
      const hit = detectBin(bin);
      if (hit) return hit;
    }
    return null;
  }
  return detectPythonModule(spec.module);
}

/** Locate downloaded whisper.cpp ggml models in the usual places. */
function findWhisperCppModels() {
  const dirs = new Set();
  if (process.env.WHISPER_CPP_MODEL && existsSync(process.env.WHISPER_CPP_MODEL)) {
    dirs.add(dirname(process.env.WHISPER_CPP_MODEL));
  }
  for (const d of [
    process.env.WHISPER_CPP_MODEL_DIR,
    join(process.cwd(), "models"),
    join(homedir(), ".cache", "whisper.cpp"),
    join(homedir(), "whisper.cpp", "models"),
    "/usr/local/share/whisper.cpp",
    "/opt/homebrew/share/whisper.cpp",
  ]) {
    if (d) dirs.add(d);
  }
  const found = [];
  for (const d of dirs) {
    try {
      if (!existsSync(d) || !statSync(d).isDirectory()) continue;
      for (const f of readdirSync(d)) {
        if (/^ggml-.*\.bin$/.test(f)) found.push(join(d, f));
      }
    } catch { /* unreadable dir — skip */ }
  }
  return found;
}

function ffmpegHint() {
  switch (platform()) {
    case "darwin": return "brew install ffmpeg";
    case "linux": return "sudo apt-get install -y ffmpeg   # Debian/Ubuntu — or dnf/pacman equivalent";
    case "win32": return "winget install Gyan.FFmpeg   # or: choco install ffmpeg";
    default: return "https://ffmpeg.org/download.html";
  }
}

function whisperHint() {
  const model = "curl -L -o ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin";
  switch (platform()) {
    case "darwin":
      return `brew install whisper-cpp  &&  ${model}   # then pass --model ./ggml-base.en.bin`;
    case "linux":
      return `git clone https://github.com/ggml-org/whisper.cpp && cd whisper.cpp && cmake -B build && cmake --build build -j && bash ./models/download-ggml-model.sh base.en   # or, simplest: pipx install openai-whisper`;
    case "win32":
      return `pip install openai-whisper   # simplest on Windows; or build whisper.cpp from https://github.com/ggml-org/whisper.cpp`;
    default:
      return `Install whisper.cpp (https://github.com/ggml-org/whisper.cpp) and download a ggml model, or: pip install openai-whisper`;
  }
}

// --- probe ---------------------------------------------------------------

const ffmpegVer = sh("ffmpeg", ["-version"]);
const ffprobeVer = sh("ffprobe", ["-version"]);

const result = {
  ok: false,
  ffmpeg: { found: !ffmpegVer.missing, version: firstLineVersion(ffmpegVer.out) },
  ffprobe: { found: !ffprobeVer.missing, version: firstLineVersion(ffprobeVer.out) },
  transcribers: {},
  preferred_transcriber: null,
  transcription_available: false,
  whisper_cpp_models: [],
  hwaccels: [],
  install_hint: null,
};

if (ffmpegVer.missing || ffprobeVer.missing) {
  result.install_hint = { ffmpeg: ffmpegHint() };
  console.log(JSON.stringify(result, null, 2));
  process.exit(1);
}

for (const spec of TRANSCRIBERS) {
  const hit = detectTranscriber(spec);
  result.transcribers[spec.id] = hit ?? { found: false };
  if (hit && !result.preferred_transcriber) result.preferred_transcriber = spec.id;
}
result.transcription_available = result.preferred_transcriber !== null;

if (result.transcribers["whisper.cpp"]?.found || result.preferred_transcriber === "whisper.cpp") {
  result.whisper_cpp_models = findWhisperCppModels();
}

const hwOut = sh("ffmpeg", ["-hide_banner", "-hwaccels"]).out;
result.hwaccels = hwOut.split("\n").slice(1).map((l) => l.trim()).filter(Boolean);

const hint = {};
if (!result.transcription_available) hint.whisper = whisperHint();
if (result.transcribers["whisper.cpp"]?.found && result.whisper_cpp_models.length === 0) {
  hint.whisper_model = "No ggml model found. Download one, e.g.: curl -L -o ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin";
}
result.install_hint = Object.keys(hint).length ? hint : null;

result.ok = true;
console.log(JSON.stringify(result, null, 2));
process.exit(0);
