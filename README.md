# video-analysis-workbench

[![CI](https://github.com/SalZaki/video-analysis-workbench/actions/workflows/ci.yml/badge.svg)](https://github.com/SalZaki/video-analysis-workbench/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Claude Code plugin](https://img.shields.io/badge/Claude%20Code-plugin-d97757)](https://docs.claude.com/en/docs/claude-code)

You just recorded a two-minute screen capture of a bug. Or a customer call ran
long. Or a teammate sends a demo clip and asks whether it really shows the fix
working. Now you want the *contents* in words: a summary, a transcript, the exact
moment the error appears, the action items. Claude is right there in your
terminal - but it reads images and text, not a video file or its audio. The thing
you want to ask about is locked in a format it cannot open.

The usual ways to unlock it aren't great. Upload the video to a cloud
transcription or vision service and you pay per minute, manage an API key, and -
the real catch - send the recording off your machine, which is a non-starter for
a confidential call or an internal demo. Or you drive ffmpeg by hand and hope:
grab one thumbnail and Claude fills in the rest from imagination, or dump five
hundred frames and bury the context window.

**video-analysis-workbench** is the missing middle. It turns a video into things
Claude can actually read - timestamped frames and a timestamped transcript - then
steps aside so Claude answers from what it sees and hears rather than what it
guesses. ffmpeg samples the frames, a local Whisper model transcribes the audio,
and none of it leaves your machine. No API, no key, no per-minute bill.

Think of it as the reading half of media work. Its companion,
[ffmpeg-workbench](https://github.com/SalZaki/ffmpeg-workbench), is the writing
half: convert, compress, clip, GIF, subtitles. This one never changes your files;
it only makes sense of them.

**Install** - run in Claude Code:

```bash
/plugin marketplace add SalZaki/video-analysis-workbench
/plugin install video-analysis-workbench@video-analysis-workbench
```

Then ask in plain language: *"summarise this screen recording"*, *"transcribe
this call and list the action items"*, *"what does the error say around 2:00?"*

## Why

**The core problem:** Claude reads images and text but cannot ingest a video or
its audio, so anything you need to know that lives inside a recording has no
direct answer. The workarounds each cost something - cloud services cost money,
a key, and your privacy; ad-hoc ffmpeg makes Claude guess from a single frame.

**What this skill solves:**

- **Access** - it makes a video answerable at all, by converting it into
  timestamped frames and a transcript that Claude reads directly.
- **Privacy and cost** - transcription is a local Whisper model and frame-reading
  is Claude's own vision, so there is no API, no key, and no per-minute bill, and
  nothing leaves the machine. The recordings you cannot send to a cloud are
  exactly the ones this handles.
- **Trust** - the probe → extract → read → verify loop, plus the rule that every
  claim ties to a frame timestamp or transcript segment, keeps answers from
  hallucinating detail or drowning in frames.

## How it works

Point Claude at a video and the tempting shortcut is to guess from the filename
and a single frame. This skill refuses to. It runs the same loop every time -
probe, extract, read, verify - so an answer is built from evidence, not
impression.

1. **Probe.** `scripts/probe_env.mjs` checks what the machine can do: whether
   ffmpeg is present, which local Whisper backend is installed, and - if
   something is missing - the exact command to install it. Nothing runs against
   tools that aren't there.
2. **Extract.** `extract_frames.mjs` walks the video and pulls a frame at every
   scene change (or a fixed interval), each labelled with its real timestamp,
   into a `frames.json` manifest. `transcribe.mjs` runs the audio through the
   local Whisper backend and writes `transcript.json`/`.srt`/`.txt`.
3. **Read.** The frames are now images and the transcript is text - both things
   Claude reads natively. It studies the frames, follows the transcript, and
   lines them up by timestamp: what is on screen while this is being said.
4. **Verify.** Before answering, `verify_analysis.mjs` confirms the frames decode
   and the transcript is well-formed. A broken extraction fails loudly instead of
   turning into a confident, wrong summary.

Two rules keep it honest. Every statement points back to a frame timestamp or a
transcript segment, so Claude cannot drift into invention. And when a frame is
ambiguous - text too small, a moment that fell between samples - the fix is to
extract more, not to guess. Since nothing is uploaded, all of this is safe on
recordings you would never hand to a third party.

## Requirements

- **ffmpeg + ffprobe** - frame sampling and audio extraction. Visual-only
  analysis (no speech) needs nothing else.
- **A local Whisper backend** for transcription - one of whisper.cpp (default, no
  Python), whisperx (adds word-level timestamps and speaker labels),
  whisper-ctranslate2 / faster-whisper, or openai-whisper.

Run the probe to see what you have and how to fill any gaps:

```bash
node skills/video-analysis/scripts/probe_env.mjs
```

Quick start:

```bash
# macOS
brew install ffmpeg whisper-cpp
curl -L -o ggml-base.en.bin https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin

# Linux
sudo apt-get install -y ffmpeg && pipx install openai-whisper
```

## See it in action

Each demo is a single prompt typed into a Claude Code session with the plugin
loaded. Recordings live in `docs/demos/` - drop a `.gif` (autoplays in the README
and on X) or an `.mp4` next to the matching name and uncomment its line below.

| Job | Prompt | What the clip shows |
| --- | --- | --- |
| Summarise a screen recording | `summarise this screen recording` | scene frames + transcript read back as a timestamped summary |
| Meeting notes | `transcribe this call and list the action items` | a local Whisper transcript turned into decisions and owners |
| Find a moment | `what does the error on screen say around 2:00?` | a high-res frame pulled at the timestamp, text read back |
| Chapter a talk | `give me chapter markers for this talk` | scene-change timestamps refined against the transcript |
| Accessibility | `describe this clip for accessibility` | objective visual description keyed to timestamps |
| Silent clip | `this has no audio - what does it show?` | visual-only analysis, no fabricated narration |

<!-- Uncomment each line as you add its recording to docs/demos/
![summarise](docs/demos/summarise.gif)
![meeting notes](docs/demos/meeting-notes.gif)
![find a moment](docs/demos/find-moment.gif)
![chapters](docs/demos/chapters.gif)
![accessibility](docs/demos/accessibility.gif)
![silent clip](docs/demos/silent.gif)
-->

## Layout

```markdown
.claude-plugin/{plugin.json, marketplace.json}
skills/video-analysis/
├── SKILL.md                 # the probe → extract → read → verify loop
├── references/              # loaded on demand, per task
│   ├── frame-sampling.md    ├── transcription.md
│   ├── reading-frames.md    └── use-cases.md
└── scripts/                 # Node stdlib only, zero deps, no build step
    ├── _lib.mjs             # pure, unit-tested helpers
    ├── probe_env.mjs        ├── extract_frames.mjs
    ├── transcribe.mjs       └── verify_analysis.mjs
test/                        # node:test suite (unit + subprocess), zero deps
```

## Evals

CI smoke-tests the pipeline against generated media on every push (`ci.yml`) -
ffmpeg only, no secrets. Behavioral evals - whether the skill probes, extracts,
reads, and verifies - live in `evals/`:

```bash
node --test test/*.test.mjs   # unit + subprocess tests (needs ffmpeg; runs in CI)
node evals/run.mjs            # behavioral cases (needs an authenticated `claude` and ffmpeg)
node evals/run.mjs --only 1   # a single case
```

The `test/` suite unit-tests the pure helpers in `scripts/_lib.mjs` (timestamp
and SRT formatting, frame subsampling, version parsing) and drives each script as
a subprocess against generated fixtures. Tests that need media skip cleanly when
ffmpeg is absent; the transcription path skips when no local Whisper backend is
installed.

Each case in `evals/evals.json` generates a fixture, runs Claude Code headlessly
with the plugin loaded (`--plugin-dir`), and scores three ways: `verify_analysis.mjs`
against the produced frames/transcript, a trace linter (`checks.mjs`) whose
headline rule fails any cloud API call - that would break the local-only
guarantee - and an LLM judge for the parts that aren't mechanically checkable.
Cases that need transcription skip automatically when no local Whisper backend is
installed. Evals run on manual dispatch and a weekly schedule rather than
per-push, since they call a model.

## Scope

Understands media, does not change it. Frames and transcripts are evidence, not
deliverables. For compress, convert, clip, GIF, or burn/attach subtitles, use
[ffmpeg-workbench](https://github.com/SalZaki/ffmpeg-workbench).

## Contributing

MIT licensed. Every script change must keep the CI smoke test green.
