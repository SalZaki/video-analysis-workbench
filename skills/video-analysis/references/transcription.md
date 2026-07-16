# Transcription (local Whisper)

Speech → timestamped text, entirely on the machine. `transcribe.mjs` extracts 16 kHz mono audio with ffmpeg, runs a local Whisper backend, and normalises the result to `transcript.json` (segments with `start`/`end`/`text`, plus `speaker` when diarized), `transcript.srt`, and `transcript.txt`. No network, no keys, no cost.

## Backends

`probe_env.mjs` reports which are installed and picks `preferred_transcriber`. Preference order (whisper.cpp first — smallest footprint):

| Backend | Install weight | Word-level ts | Speaker diarization | Notes |
| --- | --- | --- | --- | --- |
| **whisper.cpp** | Tiny — one binary + a GGUF model, no Python | Segment-level | No | Preferred default. Runs anywhere (Pi → Apple Silicon), Metal/CUDA optional. Needs a `ggml-*.bin` model file. |
| **whisperx** | Heavy — Python, torch, pyannote | **Yes** (forced alignment) | **Yes** (`--diarize`) | Best transcript *quality* and the only one with true diarization. Diarization pulls a pyannote model. |
| **whisper-ctranslate2** | Medium — Python + CTranslate2 | Segment-level | Some builds | The faster-whisper CLI with Whisper-compatible flags. Fast on CPU. |
| **faster-whisper** | Medium — Python library only | Segment-level | No | Used via a tiny inline Python runner. Same speed as above, no separate CLI. |
| **openai-whisper** | Heaviest — Python + torch | Segment-level | No | Reference implementation. Simplest to `pip install`, slowest on CPU. |

Pick with `--backend auto` (recommended) or force one, e.g. `--backend whisperx`.

## Models

Model choice trades speed for accuracy. `--model` takes a name for the CLI backends (`tiny`, `base`, `small`, `medium`, `large-v3`, and `.en` English-only variants) or a **path to a `ggml-*.bin`** for whisper.cpp.

| Model | Rel. size | Speed | Use when |
| --- | --- | --- | --- |
| `tiny` / `tiny.en` | ~75 MB | Fastest | Rough gist, very long files, quick search |
| `base` / `base.en` | ~140 MB | Fast | **Good default** for clear speech / screen recordings |
| `small` / `small.en` | ~460 MB | Moderate | Better accuracy, accents, some noise |
| `medium` / `medium.en` | ~1.5 GB | Slow | Hard audio, important accuracy |
| `large-v3` | ~3 GB | Slowest | Best possible; multilingual; needs GPU to be pleasant |

- **`.en` variants** are more accurate for English but **fail on other languages** — only use them when you know the audio is English.
- Default is `base.en`. For non-English or unknown-language audio, use a multilingual model and set the language: `--model base --language es` (or `--language auto` to detect).

### whisper.cpp models

whisper.cpp needs the model *file*. `probe_env.mjs` lists any it finds (`whisper_cpp_models`). Download one with:

```bash
curl -L -o ggml-base.en.bin \
  https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin
```

Point at it with `--model ./ggml-base.en.bin`, or set `WHISPER_CPP_MODEL_DIR` and pass a bare name (`--model base.en`) — the script resolves `ggml-base.en.bin` from the usual locations (`./models`, `~/.cache/whisper.cpp`, Homebrew share dirs, `$WHISPER_CPP_MODEL[_DIR]`).

## Language

- Omit `--language` or use `--language auto` to autodetect (multilingual models only).
- Set it explicitly (`--language fr`) when you know it — faster and avoids misdetection on short/mixed audio.
- The detected/used language is reported in `transcript.json`'s `language` field.

## Diarization (who said what)

Only **whisperx** does real speaker labels, and only when you pass `--diarize`:

```bash
node .../transcribe.mjs meeting.mp4 --outdir ./t --backend whisperx --diarize
```

Diarization loads pyannote models; the first run may download them, and some pyannote versions want a Hugging Face token/licence acceptance. If diarization isn't set up, run whisperx **without** `--diarize` for an unlabelled but still high-quality transcript. Segments then carry a `speaker` field which flows through to the SRT (`[SPEAKER_01] …`) and `transcript.txt`.

## GPU acceleration

Transcription is the slow step. If available:

- **Apple Silicon**: whisper.cpp uses Metal automatically; faster-whisper/whisperx use it via their runtimes.
- **NVIDIA**: whisper.cpp built with CUDA, or faster-whisper/whisperx with a CUDA torch — set `compute_type` (faster-whisper defaults here to `int8`, which is CPU-friendly; on GPU `float16` is faster/more accurate).

`probe_env.mjs` reports ffmpeg's decode `hwaccels`; those help audio *extraction* but the transcription speed comes from the Whisper backend's own accelerator.

## No audio

If the source has no audio stream, `transcribe.mjs` short-circuits: it writes an empty transcript with `has_audio: false` and exits 0 **without needing any backend**. Report "no audio — visual-only analysis" and lean on frames. Never fabricate narration.

## Output shape

`transcript.json`:

```json
{
  "ok": true, "has_audio": true, "backend": "whisper.cpp", "model": "base.en",
  "language": "en", "duration": 612.3, "segment_count": 148, "word_count": 1720,
  "segments": [ { "start": 0.0, "end": 4.2, "text": "Welcome back." } ],
  "text": "Welcome back. ..."
}
```

Read `transcript.txt` for a fast human pass (timestamped lines), `transcript.json` when you need to correlate exact times with frames, and hand `transcript.srt` to the user if they want subtitles (to *burn or attach* them, that's ffmpeg-workbench).
