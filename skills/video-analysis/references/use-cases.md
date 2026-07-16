# End-to-end jobs

Each recipe is the full loop: probe → extract → read → verify → answer. Paths use `./analysis/…` as the work dir; quote real paths (spaces/unicode). `$S` below is `${CLAUDE_PLUGIN_ROOT}/skills/video-analysis/scripts`.

## Summarise a screen recording / tutorial

Screen content changes on interaction, so scene mode captures the steps; the narration carries the intent.

```bash
node "$S/probe_env.mjs"                                    # confirm ffmpeg + a transcriber
ffprobe -v error -show_format -show_streams "rec.mp4"     # duration, resolution, has audio?
node "$S/extract_frames.mjs" "rec.mp4" --outdir ./analysis/frames --mode scene --scene-threshold 0.3 --montage
node "$S/transcribe.mjs"     "rec.mp4" --outdir ./analysis/transcript --backend auto --model base.en
node "$S/verify_analysis.mjs" --frames-manifest ./analysis/frames/frames.json --expect-frames-min 3 \
     --transcript ./analysis/transcript/transcript.json --expect-transcript
```

Then Read the montage + `transcript.txt`, and write a summary with timestamped steps: "01:20 opens the settings panel; 01:38 toggles X; 02:05 the build passes." If it's a how-to, a numbered step list anchored to timestamps is usually what the user wants.

## Turn a meeting / call into notes (who said what)

Diarization needs whisperx; fall back to an unlabelled transcript if it isn't set up.

```bash
node "$S/transcribe.mjs" "call.mp4" --outdir ./analysis/transcript --backend whisperx --diarize
node "$S/verify_analysis.mjs" --transcript ./analysis/transcript/transcript.json --expect-transcript
```

Read `transcript.txt` (speaker-tagged) and produce: attendees (by speaker label unless names are established), decisions, action items with owners, and open questions. Only extract frames if slides/screens were shared — then Read frames at slide-change timestamps to capture what was shown.

## Find the moment X happens

Search the transcript for the topic to get candidate times, then confirm visually.

```bash
node "$S/transcribe.mjs"    "video.mp4" --outdir ./analysis/transcript --backend auto
grep -in "checkout\|payment\|error" ./analysis/transcript/transcript.txt   # candidate timestamps
# extract a tight, high-res window around a candidate (e.g. ~04:30)
ffmpeg -ss 00:04:25 -i "video.mp4" -t 12 -vf scale=1280:-2 -r 2 ./analysis/moment_%02d.jpg
```

Read those frames to confirm, then answer with the exact timestamp. If the topic appears in neither transcript nor frames, say it doesn't occur.

## Extract slides / steps from a screencast

Slides are held then swapped — scene mode at a low threshold catches each change; read text at high resolution.

```bash
node "$S/extract_frames.mjs" "deck.mp4" --outdir ./analysis/slides --mode scene --scene-threshold 0.25 --width 1600 --montage
node "$S/verify_analysis.mjs" --frames-manifest ./analysis/slides/frames.json --expect-frames-min 3
```

Read each slide frame and transcribe the on-screen text into an outline, one entry per slide with its timestamp. Pair with the narration transcript if you also want the spoken commentary per slide.

## Describe a clip for accessibility

```bash
node "$S/extract_frames.mjs" "clip.mp4" --outdir ./analysis/frames --mode scene --scene-threshold 0.4
node "$S/transcribe.mjs"     "clip.mp4" --outdir ./analysis/transcript --backend auto
```

Write present-tense, objective visual descriptions keyed to timestamps, designed to *complement* the transcript (don't restate spoken words). Keep interpretation out — describe what is shown, not what it "means."

## QA a demo video ("does it actually show feature Y working?")

```bash
node "$S/extract_frames.mjs" "demo.mp4" --outdir ./analysis/frames --mode scene --scene-threshold 0.3 --width 1280 --montage
node "$S/transcribe.mjs"     "demo.mp4" --outdir ./analysis/transcript --backend auto
node "$S/verify_analysis.mjs" --frames-manifest ./analysis/frames/frames.json --expect-frames-min 3
```

Read the montage to locate the feature's segment, Read those frames at 1280px to confirm the UI state and any success/error indicators, cross-check against the narration, and report a grounded verdict with the timestamp where the feature is (or isn't) demonstrated.

## Batch: analyse every video in a folder

```bash
for f in ./videos/*.mp4; do
  name="$(basename "$f" .mp4)"
  node "$S/extract_frames.mjs" "$f" --outdir "./analysis/$name/frames" --mode scene --montage
  node "$S/transcribe.mjs"     "$f" --outdir "./analysis/$name/transcript" --backend auto
  node "$S/verify_analysis.mjs" --frames-manifest "./analysis/$name/frames/frames.json" --expect-frames-min 1 \
       --transcript "./analysis/$name/transcript/transcript.json" \
    && echo "PASS $name" || echo "FAIL $name"
done
```

Validate the pipeline on one representative file first; then loop, giving each its own `--outdir`, and report a pass/fail summary at the end. Continue past failures and list them.

## When it's really a transform, not an analysis

If the user says "and make it smaller / into a GIF / add these subtitles", that's **ffmpeg-workbench**. You can hand off the transcript's `transcript.srt` to it for subtitle work — but the encoding itself belongs there, not here.
