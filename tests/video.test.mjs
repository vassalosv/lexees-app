import { test } from "node:test";
import assert from "node:assert/strict";
import { pickVideoMime, estimateVideoBytes, videoExtForMime, VIDEO_BITS_PER_SECOND } from "../src/lib/video.js";

test("pickVideoMime prefers vp9, falls back to vp8 then plain webm", () => {
  assert.equal(pickVideoMime(() => true), "video/webm;codecs=vp9,opus");
  assert.equal(pickVideoMime((t) => !t.includes("vp9")), "video/webm;codecs=vp8,opus");
  assert.equal(pickVideoMime((t) => t === "video/webm"), "video/webm");
});

test("pickVideoMime returns empty when nothing is supported or no checker exists", () => {
  assert.equal(pickVideoMime(() => false), "");
  assert.equal(pickVideoMime(() => { throw new Error("boom"); }), "");
  // Node has no MediaRecorder, so the default checker is absent.
  assert.equal(pickVideoMime(), "");
});

test("estimateVideoBytes is seconds * bitrate / 8", () => {
  assert.equal(estimateVideoBytes(8, 1000), 1000);
  assert.equal(estimateVideoBytes(3600), 3600 * 2_500_000 / 8);
  assert.equal(VIDEO_BITS_PER_SECOND, 2_500_000);
});

test("estimateVideoBytes guards invalid input", () => {
  assert.equal(estimateVideoBytes(0), 0);
  assert.equal(estimateVideoBytes(-5), 0);
  assert.equal(estimateVideoBytes("x"), 0);
  assert.equal(estimateVideoBytes(10, 0), 0);
});

test("videoExtForMime maps to the server's stored extension", () => {
  assert.equal(videoExtForMime("video/webm;codecs=vp9,opus"), "webm");
  assert.equal(videoExtForMime("video/mp4"), "mp4");
  assert.equal(videoExtForMime(""), "webm");
});
