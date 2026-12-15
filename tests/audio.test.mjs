import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

function processor(file, sampleRate = 48000) {
  let instance;
  runInNewContext(readFileSync(new URL("../public/" + file, import.meta.url), "utf8"), {
    sampleRate,
    AudioWorkletProcessor: class { port = { postMessage() {} }; },
    registerProcessor: (_, Processor) => { instance = new Processor(); },
  });
  return instance;
}

test("zero target mutes even at zero intensity and unmuting restores unity", () => {
  const leveler = processor("leveler-processor.js");
  const input = new Float32Array(128).fill(0.25);
  const output = new Float32Array(128);
  function render(target, intensity) {
    const params = { target: [target], intensity: [intensity], bypass: [0] };
    // Allow one block for gain interpolation.
    for (let i = 0; i < 2; i++) leveler.process([[input]], [[output]], params);
  }
  for (const intensity of [0, 0.5, 1]) {
    render(0, intensity);
    assert.ok(output.every(x => x === 0), "expected silence at intensity " + intensity);
    render(0.18, 0);
    assert.deepEqual(output, input);
  }
});
