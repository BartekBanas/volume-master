import test from "node:test";
import assert from "node:assert/strict";

let send, failure, captures = 0;
globalThis.chrome = { runtime: {
  getURL: file => file,
  onMessage: { addListener(listener) {
    send = message => new Promise(resolve =>
      listener({ target: "offscreen", tabId: 1, ...message }, {}, resolve));
  } },
} };

class Node {
  connect(next) { return next; }
  disconnect() {}
  gain = { setTargetAtTime() {} };
}
globalThis.AudioContext = class {
  audioWorklet = { addModule: async file => {
    if (failure === file) throw Error(file);
  } };
  createGain() { return new Node(); }
  createMediaStreamSource() { return new Node(); }
};
globalThis.AudioWorkletNode = class extends Node {
  port = {};
  parameters = new Map();
  constructor(_, name) {
    super();
    if (failure === name) throw Error(name);
  }
};
Object.defineProperty(navigator, "mediaDevices", { value: {
  async getUserMedia() {
    captures++;
    return { getTracks: () => [] };
  },
} });

test("worklet startup failures never attach an unprotected graph", async () => {
  const request = { type: "attach", streamId: "test", percent: 500,
    targetPercent: 0, intensity: 0.5, compression: true, limiter: true };
  for (failure of ["leveler-processor.js", "limiter-processor.js", "auto-leveler", "peak-limiter"]) {
    await import("../dist/offscreen.js?" + failure);
    assert.equal((await send(request)).ok, false, failure);
    assert.equal((await send({ type: "getState" })).captured, false);
    assert.equal(captures, 0);
  }
  failure = null;
  assert.equal((await send(request)).ok, true);
  assert.equal(captures, 1);
});
