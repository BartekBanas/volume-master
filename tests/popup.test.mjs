import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as flush } from "node:timers/promises";

async function popup(initial = {}) {
  const elements = new Map();
  function element(selector) {
    if (!elements.has(selector)) elements.set(selector, {
      dataset: {}, style: { setProperty() {} }, classList: { add() {}, toggle() {} },
      setAttribute(key, value) { this[key] = value; },
      addEventListener(event, handler) { this[event] = handler; },
      append() {}, querySelector() {},
    });
    return elements.get(selector);
  }
  globalThis.document = {
    querySelector: element, createElement: element, createElementNS: (_, tag) => element(tag),
  };
  globalThis.window = element("window");
  globalThis.matchMedia = () => ({ matches: false });
  globalThis.requestAnimationFrame = () => 1;
  let settings = {}, changed;
  const state = { percent: 112, compression: false, capturable: true, limiter: true,
    target: 50, intensity: 0.5, bypassed: false, ...initial };
  const reset = Promise.withResolvers();
  globalThis.chrome = {
    tabs: { query: async () => [{ id: 1, url: "https://example.com" }] },
    storage: {
      local: {
        get: async () => ({ settings }),
        set: async value => {
          settings = value.settings;
          changed({ settings: { newValue: settings } }, "local");
        },
      },
      onChanged: { addListener(fn) { changed = fn; } },
    },
    runtime: {
      getManifest: () => ({ version: "1" }), onMessage: { addListener() {} },
      async sendMessage(message) {
        switch (message.type) {
          case "reset": await reset.promise; state.percent = 100; break;
          case "setGain":
          case "setTarget":
            state[message.type === "setGain" ? "percent" : "target"] = message.percent;
            if (!message.preserveBypass) state.bypassed = false;
            break;
          case "setBypassed": state.bypassed = message.bypassed; break;
          case "setLimiter":
            assert.equal(message.tabId, 1);
            state.limiter = message.enabled;
            break;
          case "getState": break;
          default: return;
        }
        return { ...state };
      },
    },
  };
  await import("../dist/popup.js?" + (++instance));
  return { element, state, reset };
}
let instance = 0;

test("the popup sends limiter changes for the active tab without starting capture", async () => {
  const { element, state } = await popup({ bypassed: true });
  const limiter = element("#limiter");
  limiter.checked = false;
  limiter.change();
  await flush();
  assert.equal(state.limiter, false);
  assert.equal(state.bypassed, true);
});

test("delayed reset cannot overwrite a newer slider drag", async () => {
  const { element, state, reset } = await popup();
  element("#reset").click();
  const slider = element("#slider");
  slider.value = "2000";
  slider.input();
  reset.resolve();
  await flush();
  assert.equal(state.percent, 2000);
  assert.match(element("#readout").innerHTML, /^2000</);
  assert.equal(slider.value, "2000");
});

test("enabling granular mode snaps saved volume without starting capture", async () => {
  const { element, state } = await popup({ bypassed: true });
  element("#granularity-on").click();
  await flush();
  assert.equal(state.bypassed, true);
  assert.equal(state.percent, 100);
  assert.match(element("#readout").innerHTML, /^100</);
  assert.equal(element("#slider").value, "11");
  element("#unit-db").click();
  await flush();
  assert.match(element("#readout").innerHTML, /^0\.0</);
  element("#bypassed").click();
  await flush();
  assert.equal(state.bypassed, false);
  assert.equal(state.percent, 100);
});

test("granular compression snaps the target and leaves saved gain alone", async () => {
  const { element, state } = await popup({ bypassed: true, compression: true, target: 57 });
  element("#granularity-on").click();
  await flush();
  assert.equal(state.bypassed, true);
  assert.equal(state.target, 60);
  assert.equal(state.percent, 112);
  assert.match(element("#readout").innerHTML, /^60</);
});
