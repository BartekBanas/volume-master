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
const limiters = [];
globalThis.AudioWorkletNode = class extends Node {
  port = {};
  parameters = new Map();
  constructor(_, name) {
    super();
    if (failure === name) throw Error(name);
    if (name === "peak-limiter") {
      limiters.push(this);
      this.parameters.set("bypass", { setValueAtTime: value => { this.bypass = value; } });
    }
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

test("limiter follows its tab across bypass and recapture without changing other streams", async () => {
  await import("../dist/offscreen.js?tabs");
  limiters.length = 0;
  const session = {};
  const event = { addListener() {} };
  const badges = new Map();
  let request, onUpdated;
  Object.assign(chrome.runtime, {
    ContextType: {}, getContexts: async () => [{}], sendMessage: send,
    onMessage: { addListener(listener) {
      request = (tabId, type, extra) => new Promise(resolve =>
        listener({ target: "background", tabId, type, ...extra }, {}, resolve));
    } },
  });
  Object.assign(chrome, {
    storage: {
      local: { get: async () => ({ settings: { limiter: false } }) },
      session: { get: async () => session, set: async patch => Object.assign(session, patch) },
      onChanged: event,
    },
    tabs: {
      get: async () => ({ url: "https://example.com" }),
      onUpdated: { addListener(listener) { onUpdated = listener; } },
      onRemoved: event,
    },
    windows: { onRemoved: event },
    tabCapture: { getMediaStreamId: async () => "stream", onStatusChanged: event },
    action: {
      setTitle: async ({ tabId, title }) => { badges.set(tabId, { ...badges.get(tabId), title }); },
      setBadgeText: async ({ tabId, text }) => { badges.set(tabId, { ...badges.get(tabId), text }); },
      setBadgeBackgroundColor: async ({ tabId, color }) => {
        badges.set(tabId, { ...badges.get(tabId), color });
      },
    },
  });
  await import("../dist/background.js");
  const capture = id => request(id, "setBypassed", { bypassed: false });
  const disable = id => request(id, "setLimiter", { enabled: false });
  assert.equal((await disable(1)).bypassed, true);
  assert.equal(limiters.length, 0);
  assert.equal((await capture(1)).limiter, false);
  assert.equal((await capture(2)).limiter, true);
  assert.deepEqual(limiters.map(node => node.bypass), [1, 0]);
  await request(1, "setLimiter", { enabled: true });
  await disable(2);
  assert.deepEqual(limiters.map(node => node.bypass), [0, 1]);
  assert.equal((await request(1, "getState")).limiter, true);
  assert.equal(session.tabSettings[2].limiter, false);
  await request(2, "setBypassed", { bypassed: true });
  assert.equal((await capture(2)).limiter, false);
  assert.equal(limiters[2].bypass, 1);

  // Chromium clears per-tab badges on reload without sending a changed URL.
  await request(1, "setGain", { percent: 762 });
  assert.equal(badges.get(1).text, "762");
  const capturesBeforeReload = captures;
  badges.delete(1);
  onUpdated(1, { status: "loading" });
  onUpdated(1, { status: "complete" });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(badges.get(1)?.text, "762");
  assert.equal(captures, capturesBeforeReload);

  // Bypassed tabs stay blank on reload.
  await request(2, "setBypassed", { bypassed: true });
  badges.delete(2);
  onUpdated(2, { status: "complete" });
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.equal(badges.has(2), false);

  // Opening the popup also heals a cleared badge on a captured tab.
  badges.delete(1);
  await request(1, "getState");
  assert.equal(badges.get(1)?.text, "762");
});
