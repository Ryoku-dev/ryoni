// Run with node --test ear.test.mts. Live voice's ear and what a sentence means, with made-up sound.
import assert from "node:assert/strict";
import { test } from "node:test";
import { Ear, echoes, meaning, wav } from "./src/vision/ear.ts";

const rate = 16000;
const noise = (seconds: number, level: number) => Float32Array.from({ length: seconds * rate }, (_, i) => level * Math.sin(i * 1.7) * Math.sin(i * .013));
/** Loud and soft by turns, as syllables are. */
const voice = (seconds: number, level = .2) => Float32Array.from({ length: seconds * rate }, (_, i) => level * Math.sin(i * .06) * Math.max(0, Math.sin(i / rate * 2 * Math.PI * 3)));

function listen(parts: [Float32Array, boolean?][], pause = .8) {
  const out: string[] = [];
  const ear = new Ear(rate, () => pause, { start: () => out.push("start"), drop: () => out.push("drop"), end: all => out.push(`end ${(all.length / rate).toFixed(1)}`) });
  // the browser hands over 10 ms at a time, which is not the ear's own step
  for (const [sound, talking] of parts) for (let at = 0; at < sound.length; at += 160) ear.feed(sound.slice(at, at + 160), talking);
  return out;
}

test("a sentence is cut at the pause, with the start of its first word", () => {
  const out = listen([[noise(1, .002)], [voice(2)], [noise(2, .002)]]);
  assert.equal(out[0], "start");
  assert.match(out[1], /^end (2\.[89]|3\.[0-3])$/);
  assert.equal(out.length, 2);
});

test("a short breath in a sentence does not cut it, and Short cuts sooner", () => {
  const said: [Float32Array][] = [[noise(1, .002)], [voice(1)], [noise(.6, .002)], [voice(1)], [noise(2, .002)]];
  assert.equal(listen(said).filter(one => one.startsWith("end")).length, 1);
  assert.equal(listen(said, .5).filter(one => one.startsWith("end")).length, 2);
});

test("silence, a click and a fan are not speech for long", () => {
  assert.deepEqual(listen([[noise(5, .003)]]), []);
  assert.deepEqual(listen([[noise(1, .002)], [noise(.06, .5)], [noise(2, .002)]]), []);
  const fan = listen([[noise(1, .002)], [noise(12, .08)]]);
  assert.deepEqual(fan, ["start", "drop"], "it learns the new noise and is not cut again and again");
});

test("while Oni talks its own soft echo is nothing, and the owner can talk over it", () => {
  assert.deepEqual(listen([[noise(1, .002)], [voice(2, .02), true]]), []);
  assert.equal(listen([[noise(1, .002)], [voice(2, .3), true], [noise(2, .002)]])[0], "start");
});

test("the sound file has the right length and does not overflow", () => {
  const view = new DataView(wav(Float32Array.from([0, 1, -1, 3]), 48000));
  assert.deepEqual([view.byteLength, view.getUint32(24, true), view.getUint32(40, true)], [52, 48000, 8]);
  assert.deepEqual([44, 46, 48, 50].map(at => view.getInt16(at, true)), [0, 32767, -32767, 32767]);
});

test("Oni's own words come back as an echo, and an order does not", () => {
  const said = "I found three trains. The cheapest one leaves at nine.";
  assert.equal(echoes("the cheapest one leaves at", said), true);
  assert.equal(echoes("book the cheapest one for Friday", said), false);
  assert.equal(echoes("stop", "Say stop to stop."), false, "one word is always the owner's");
});

test("what a sentence means before a model hears it", () => {
  const idle = { task: false, question: false, approve: false }, works = { ...idle, task: true };
  const asks = { task: true, question: true, approve: false }, may = { ...asks, approve: true };
  for (const [text, now, want] of [
    ["Open the file manager.", idle, "say"], ["[BLANK_AUDIO]", idle, "nothing"], ["(music)", works, "nothing"], ["Um.", idle, "nothing"], ["Thank you.", idle, "nothing"],
    ["Stop.", idle, "hush"], ["Stop.", works, "say"], ["Stop listening.", works, "off"], ["Okay, stop listening please", idle, "off"], ["Stop listening to music", idle, "say"],
    ["Yes.", asks, "say"], ["Okay", asks, "say"],
    ["Yes.", may, "unsure"], ["Yeah sure.", may, "unsure"], ["Yes, go on.", may, "yes"], ["Go on", may, "unsure"], ["Please do it", may, "unsure"], ["Thank you. Yes.", may, "unsure"], ["Thank you.", asks, "nothing"], ["No.", may, "no"], ["Don't.", may, "no"],
    ["Yes, I think we should have pizza for dinner tonight", may, "say"], ["Change the subject first", may, "say"], ["Stop listening", may, "off"],
  ] as const) assert.equal(meaning(text, now), want, `${text} ${JSON.stringify(now)}`);
});
