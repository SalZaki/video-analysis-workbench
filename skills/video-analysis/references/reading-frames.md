# Reading the evidence

The scripts produce frames and a transcript; Claude produces the understanding. Ground every statement in a frame or a transcript segment you actually read — look before you answer.

## The reading order

1. **Read the montage** (`montage.jpg`) if one was made. One image shows the whole video at a glance — how many distinct scenes, roughly what they are, where the action is.
2. **Skim `transcript.txt`.** Timestamped lines give you the spoken narrative fast, and the timestamps tell you *where* in the video each topic lives.
3. **Read individual frames** at the timestamps that matter — from the manifest, the ones the montage or transcript flagged as interesting. Use the Read tool on the JPEG paths; you see them as images.
4. **Correlate.** Line up transcript segments with frames by time: what's on screen *while* this is being said? That pairing carries most of the signal — a slide title plus the sentence explaining it, an error message plus the narration of what went wrong.

## Grounding: the core discipline

Every statement you make about the content must trace to evidence:

- **Good:** "At 02:14 the terminal shows `npm ERR! code ERESOLVE`, and the narrator says they 'forgot to bump the peer dependency' (transcript 02:12–02:18)."
- **Bad:** "They probably hit a dependency error." — no frame, no segment, just a guess.

If you cannot point to a frame timestamp or a transcript segment for a claim, either **go get the evidence** (extract more frames, read more transcript) or **don't make the claim**. When frames are ambiguous — text too small, a moment between samples — re-extract denser or higher-resolution at that window (see `frame-sampling.md`). It's cheap; guessing is not.

## Context budget

Frames are images and images are expensive. Don't Read 200 of them.

- Prefer the **montage for breadth**, individual frames for **depth**, and only pull the frames you actually need.
- For long video, work in two passes: sparse overview → identify the ~1–3 windows that matter → dense/high-res re-extract of just those.
- The transcript is cheap by comparison — reading all of `transcript.txt` is usually fine even for an hour of audio. Let the transcript point you to which *frames* are worth spending budget on.

## Producing common outputs

**Summary** — Read montage + transcript, then write 3–6 sentences: what the video is, what happens, the outcome. Anchor the key beats with timestamps.

**Timeline / chapters** — Walk the transcript and frames in order; emit `MM:SS — <what changes>` lines. Scene-mode frame timestamps are natural chapter boundaries; refine with the transcript.

**Q&A ("does it show X?", "what does she say about Y?")** — Search `transcript.txt` for the topic to get candidate timestamps, Read the frames there to confirm visually, then answer with the timestamp as citation. If X never appears in either, say so plainly — absence is a valid, useful answer.

**Description for accessibility (alt text / audio description)** — Describe what is *visible* objectively, present tense, no interpretation beyond what's on screen. Pair with the transcript so the description complements rather than repeats the spoken audio.

**Meeting/call notes** — Use a diarized transcript (whisperx `--diarize`) so you can attribute points to speakers; frames are usually secondary unless slides/screens were shared, in which case Read the frames at slide-change timestamps.

## Honesty about limits

- **Between frames.** Scene/interval sampling can miss a fast event that happened between two samples. If a question hinges on a split-second moment, re-extract that window densely rather than answering from neighbouring frames.
- **Small text.** If a frame's text is unreadable, don't guess it — re-extract at higher `--width`.
- **No audio / no transcript.** Say the analysis is visual-only; don't infer what was said.
- **Speaker identity.** Diarization gives `SPEAKER_00/01/…`, not names. Only attach a real name if the transcript or a frame (a name card, a slide) establishes it.

The verify step (`verify_analysis.mjs`) checks the evidence is *sound*; this discipline checks your *reasoning over it* is sound. Both matter before you present an answer.
