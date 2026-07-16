# Frame sampling

Turning a video into a small, well-chosen set of timestamped stills that Claude can read. Too few frames and you miss what happened; too many and you blow the context budget and slow everything down. The goal is the *fewest frames that still capture every meaningful change*.

## The three modes

`extract_frames.mjs` writes JPEGs named `frame_<index>_<HH-MM-SS>.jpg` plus a `frames.json` manifest that maps each file to its exact `t_seconds`. Always read the manifest — it's how you cite timestamps.

### `scene` (default)

One frame per visual change, detected with ffmpeg's `select='gt(scene,THRESHOLD)'`. Best for most real content: tutorials, edited video, anything where the picture changes when something happens.

```bash
node .../extract_frames.mjs input.mp4 --outdir ./frames --mode scene --scene-threshold 0.4
```

- **`--scene-threshold`** is 0..1. **Lower = more frames** (more sensitive to change). `0.4` is a sane default. Drop to `0.2–0.3` for subtle changes (a cursor moving, a form filling in); raise to `0.5–0.6` for fast-cut footage where the default would over-sample.
- `t=0` is always included so you get an opening frame.
- If the source has **no detectable cuts** (a static talking head, a slide held for minutes), scene mode automatically falls back to `interval`. The manifest's `mode` field tells you what actually ran.

### `interval`

A frame every N seconds, regardless of content. Deterministic. Best when the picture barely changes but you still want periodic coverage — a webinar, a screencast of someone typing, a lecture on one slide.

```bash
node .../extract_frames.mjs input.mp4 --outdir ./frames --mode interval --interval 5
```

### `keyframe`

One frame per encoded I-frame. Cheap (no scene analysis) and roughly tracks scene changes in most encodes, but density is at the mercy of the encoder. Falls back to `interval` if fewer than two I-frames are found. Use when scene detection is too slow on a very long file and you just want a fast overview.

## Density: how many frames?

`--max-frames` (default 60) caps the count; if a mode selects more, they're **evenly subsampled** preserving the first and last. Rough guidance:

| Video length | Starting point |
| --- | --- |
| < 1 min | scene @ 0.3–0.4, no cap needed |
| 1–10 min | scene @ 0.4, `--max-frames 40–60` |
| 10–60 min | scene @ 0.4 for an overview (`--max-frames 60`), then a **second dense pass** over the interesting window |
| > 1 hr | sparse `interval 30` overview first (`--max-frames 60`), then zoom in |

Two-pass is the norm for long video: a coarse overview to locate the region of interest, then a targeted re-extract of just that span (see below). Don't try to capture a two-hour video at full density in one shot.

## Reading on-screen text (UI, code, slides, terminals)

The default `--width 640` is fine for *scenes* but too small to read small text. When the task is "what does the code/error/slide say", re-extract the relevant window at higher resolution:

```bash
node .../extract_frames.mjs input.mp4 --outdir ./frames-hires \
  --mode interval --interval 2 --width 1600
```

- Height is derived from the source aspect ratio and forced even (`scale=W:-2`).
- Going above the source's native width just upscales — check the input resolution from `ffprobe` and don't ask for more than it has.
- For a single known moment, one high-res frame is enough — see the targeted-extract pattern.

## Targeted extract of one window

Once you know *where* to look (from the overview or the transcript), clip first with ffmpeg-workbench or seek directly. The simplest targeted grab is interval mode over a short input; to pull a single frame at an exact time, a plain ffmpeg call is fine:

```bash
ffmpeg -ss 00:02:14 -i input.mp4 -frames:v 1 -vf scale=1600:-2 -q:v 2 frame_02-14.jpg
```

Then Read that frame. This keeps the context small and the resolution high exactly where it matters.

## The montage / contact sheet

`--montage` tiles all extracted frames into one `montage.jpg` (grid size auto-chosen). **Read the montage first** for a whole-video overview in a single image, then Read individual frames for detail. It relies on ffmpeg's glob input (`-pattern_type glob`), which a few minimal Windows builds lack — if montage generation fails the manifest's `montage` field is `null` and the individual frames are unaffected.

## Seeking accuracy

Frames are grabbed with input-seek (`-ss` before `-i`) — fast, and accurate to the nearest decodable frame. For understanding "what's on screen around here" that's exactly right and far quicker than frame-exact output-seek. If you ever need a frame at a mathematically exact timestamp (rare for analysis), use output-seek (`-i input -ss T`) in a direct ffmpeg call instead.

## Verify

Always finish with `verify_analysis.mjs --frames-manifest frames.json` — it confirms the files exist, decode as real images, and have monotonic timestamps before you rely on them.
