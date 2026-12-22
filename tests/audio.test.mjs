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

test("limiter keeps stereo transients below the ceiling without flattening them", () => {
  for (const rate of [44100, 48000, 96000]) {
    for (const bypass of [0, 1]) {
      const limiter = processor("limiter-processor.js", rate);
      const delay = Math.round(rate * 0.005);
      const left = new Float32Array(768);
      const right = new Float32Array(768);
      left.set([2, -1.9, 1.85], 127);
      right[127] = -1;
      const outputs = [new Float32Array(768), new Float32Array(768)];
      for (let i = 0; i < left.length; i += 128) {
        const block = channel => channel.subarray(i, i + 128);
        limiter.process([[left, right].map(block)], [outputs.map(block)], { bypass: [bypass] });
      }
      const peak = delay + 127;
      const expected = bypass ? 2 : 0.99;
      assert.ok(Math.abs(outputs[0][peak] - expected) < 1e-6, "peak " + outputs[0][peak]);
      assert.ok(Math.abs(outputs[1][peak] + expected / 2) < 1e-6);
      assert.ok(Math.abs(outputs[0][peak + 1]) < expected);
      assert.ok(outputs[0][peak + 2] < Math.abs(outputs[0][peak + 1]));
    }
  }
});
