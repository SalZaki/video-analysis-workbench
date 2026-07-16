/**
 * _lib.mjs — pure helpers shared by the video-analysis scripts.
 *
 * No IO, no side effects, no top-level code — safe to import from the scripts
 * and from the unit tests. Anything here is deterministic and unit-testable in
 * isolation; everything that shells out to ffmpeg stays in the scripts.
 */

/** First "version X" token on the first non-empty line of `s`, else null. */
export function firstLineVersion(s) {
  if (!s) return null;
  const line = s.split("\n").find((l) => l.trim()) ?? "";
  const m = line.match(/version\s+(\S+)/i);
  return m ? m[1] : null;
}

/** Seconds -> "HH-MM-SS" (floored, zero-padded), for frame filenames. */
export function hhmmss(t) {
  const s = Math.floor(t);
  const hh = String(Math.floor(s / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return `${hh}-${mm}-${ss}`;
}

/** Seconds -> SRT timestamp "HH:MM:SS,mmm". Negative input clamps to zero. */
export function srtTime(t) {
  const ms = Math.max(0, Math.round(t * 1000));
  const h = String(Math.floor(ms / 3600000)).padStart(2, "0");
  const m = String(Math.floor((ms % 3600000) / 60000)).padStart(2, "0");
  const s = String(Math.floor((ms % 60000) / 1000)).padStart(2, "0");
  const mmm = String(ms % 1000).padStart(3, "0");
  return `${h}:${m}:${s},${mmm}`;
}

/** Timestamps 0, interval, 2*interval, ... strictly below `duration`. */
export function intervalTimestamps(duration, interval) {
  const ts = [];
  for (let t = 0; t < duration; t += interval) ts.push(Number(t.toFixed(3)));
  return ts;
}

/**
 * Evenly reduce a list to at most `cap` items, preserving first and last.
 * Rounding can map two picks to the same element, so the result is de-duped and
 * may contain fewer than `cap` items. Lists already within `cap` pass through.
 */
export function subsample(list, cap) {
  if (list.length <= cap) return list;
  const out = [];
  for (let i = 0; i < cap; i++) out.push(list[Math.round((i * (list.length - 1)) / (cap - 1))]);
  return [...new Set(out)];
}

/** Build an SRT document from normalized segments [{start,end,text,speaker?}]. */
export function buildSrt(segments) {
  return segments.map((s, i) =>
    `${i + 1}\n${srtTime(s.start)} --> ${srtTime(s.end)}\n${s.speaker ? `[${s.speaker}] ` : ""}${s.text}\n`
  ).join("\n");
}

/** Build a plain timestamped transcript ("[HH:MM:SS] text") from segments. */
export function buildTxt(segments) {
  return segments.map((s) => `[${srtTime(s.start).slice(0, 8)}]${s.speaker ? ` ${s.speaker}:` : ""} ${s.text}`).join("\n");
}
