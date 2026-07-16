/** Unit tests for the pure helpers in scripts/_lib.mjs. */

import { test } from "node:test";
import assert from "node:assert/strict";
import {
  firstLineVersion, hhmmss, srtTime, intervalTimestamps, subsample, buildSrt, buildTxt,
} from "../skills/video-analysis/scripts/_lib.mjs";

test("firstLineVersion extracts the version token", () => {
  assert.equal(firstLineVersion("ffmpeg version 6.1.1-3ubuntu5 Copyright"), "6.1.1-3ubuntu5");
  assert.equal(firstLineVersion("whisper.cpp\nversion 1.5.4"), null, "only inspects the first non-empty line");
  assert.equal(firstLineVersion("\n\nffprobe version n7.0"), "n7.0", "skips leading blank lines");
  assert.equal(firstLineVersion("ffmpeg built with gcc 13"), null, "no version token -> null");
  assert.equal(firstLineVersion(""), null);
  assert.equal(firstLineVersion(null), null);
});

test("hhmmss zero-pads and floors", () => {
  assert.equal(hhmmss(0), "00-00-00");
  assert.equal(hhmmss(9.9), "00-00-09", "floors fractional seconds");
  assert.equal(hhmmss(75), "00-01-15");
  assert.equal(hhmmss(3661), "01-01-01");
  assert.equal(hhmmss(36000), "10-00-00");
});

test("srtTime formats HH:MM:SS,mmm and clamps negatives", () => {
  assert.equal(srtTime(0), "00:00:00,000");
  assert.equal(srtTime(1.5), "00:00:01,500");
  assert.equal(srtTime(3661.234), "01:01:01,234");
  assert.equal(srtTime(-5), "00:00:00,000", "negative clamps to zero");
  assert.equal(srtTime(0.9999), "00:00:01,000", "rounds to nearest millisecond");
});

test("intervalTimestamps steps strictly below duration", () => {
  assert.deepEqual(intervalTimestamps(12, 3), [0, 3, 6, 9]);
  assert.deepEqual(intervalTimestamps(10, 5), [0, 5]);
  assert.deepEqual(intervalTimestamps(4, 5), [0], "at least the opening frame");
  assert.deepEqual(intervalTimestamps(0, 5), [], "zero duration yields nothing");
});

test("subsample caps while preserving first and last", () => {
  assert.deepEqual(subsample([1, 2, 3], 5), [1, 2, 3], "lists within cap pass through unchanged");
  const r = subsample([0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 4);
  assert.equal(r[0], 0);
  assert.equal(r[r.length - 1], 9);
  assert.ok(r.length <= 4);
  const sorted = [...r].sort((a, b) => a - b);
  assert.deepEqual(r, sorted, "preserves order");
  // dedup: a tiny list forced to a large cap still returns unique, in range
  const d = subsample([0, 1], 2);
  assert.deepEqual(d, [0, 1]);
});

test("buildSrt numbers cues and renders speakers", () => {
  const srt = buildSrt([
    { start: 0, end: 1.5, text: "Hello." },
    { start: 1.5, end: 3, text: "World.", speaker: "SPEAKER_01" },
  ]);
  const blocks = srt.trim().split("\n\n");
  assert.equal(blocks.length, 2);
  assert.match(blocks[0], /^1\n00:00:00,000 --> 00:00:01,500\nHello\./);
  assert.match(blocks[1], /^2\n00:00:01,500 --> 00:00:03,000\n\[SPEAKER_01\] World\./);
  assert.equal(buildSrt([]), "", "no segments yields empty document");
});

test("buildTxt emits [HH:MM:SS] prefixed lines", () => {
  const txt = buildTxt([
    { start: 0, end: 1, text: "one" },
    { start: 65, end: 70, text: "two", speaker: "S2" },
  ]);
  const lines = txt.split("\n");
  assert.equal(lines[0], "[00:00:00] one");
  assert.equal(lines[1], "[00:01:05] S2: two");
});
