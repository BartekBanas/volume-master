import type { OffscreenRequest, OffscreenTabState, PopupEvent } from "./messages.js";
import {
  DEFAULT_INTENSITY,
  NATIVE_PERCENT,
  DEFAULT_TARGET,
  targetToRms,
} from "./messages.js";

/**
 * Per-tab graph: source -> gain -> leveler -> limiter -> destination.
 * The leveler is always in the chain and bypassed in gain mode, so a mode
 * switch is a parameter change, not a rewire.
 */
type Graph = {
  stream: MediaStream;
  source: MediaStreamAudioSourceNode;
  gain: GainNode;
  leveler: AudioWorkletNode;
  limiter: AudioWorkletNode;
  limiterEnabled: boolean;
  /** Gain-mode volume. Retained while compression pins the GainNode at 1.0. */
  percent: number;
  /** Compression-mode target as a square-taper slider position; see targetToRms. */
  target: number;
  intensity: number;
  compression: boolean;
};

const ctx = new AudioContext();
const graphs = new Map<number, Graph>();

let workletsReady: Promise<void[]> | undefined;
let meterTabId: number | null = null;

function percentToGain(percent: number): number {
  return percent / 100;
}

function param(node: AudioWorkletNode, name: string): AudioParam | undefined {
  return (node.parameters as unknown as Map<string, AudioParam>).get(name);
}

function rampGain(gain: GainNode, value: number): void {
  gain.gain.setTargetAtTime(value, ctx.currentTime, 0.02);
}

function setBypass(node: AudioWorkletNode, enabled: boolean): void {
  param(node, "bypass")?.setValueAtTime(enabled ? 0 : 1, ctx.currentTime);
}

/** Apply this graph's mode: who carries the volume, gain or leveler. */
function applyMode(graph: Graph): void {
  if (graph.compression) {
    rampGain(graph.gain, 1);
    param(graph.leveler, "target")?.setValueAtTime(targetToRms(graph.target), ctx.currentTime);
    param(graph.leveler, "intensity")?.setValueAtTime(graph.intensity, ctx.currentTime);
    setBypass(graph.leveler, true);
  } else {
    setBypass(graph.leveler, false);
    rampGain(graph.gain, percentToGain(graph.percent));
  }
}

function ensureWorklets(): Promise<void[]> {
  workletsReady ??= Promise.all(
    ["limiter-processor.js", "leveler-processor.js"].map(file =>
      ctx.audioWorklet.addModule(chrome.runtime.getURL(file)),
    ),
  ).catch(error => {
    workletsReady = undefined;
    throw error;
  });
  return workletsReady;
}

const WORKLET_OPTIONS: AudioWorkletNodeOptions = {
  numberOfInputs: 1,
  numberOfOutputs: 1,
  outputChannelCount: [2],
  channelCount: 2,
  channelCountMode: "explicit",
  channelInterpretation: "speakers",
};

function createLimiter(tabId: number): AudioWorkletNode {
  const node = new AudioWorkletNode(ctx, "peak-limiter", WORKLET_OPTIONS);
  node.port.onmessage = (event: MessageEvent<number>) => {
    if (meterTabId !== tabId) return;
    const reduction = event.data;
    if (typeof reduction !== "number" || reduction < 0.003) return;
    const message: PopupEvent = {
      target: "popup",
      type: "limiterMeter",
      tabId,
      reduction,
    };
    void chrome.runtime.sendMessage(message).catch(() => undefined);
  };
  return node;
}

function createLeveler(): AudioWorkletNode {
  return new AudioWorkletNode(ctx, "auto-leveler", WORKLET_OPTIONS);
}

async function detach(tabId: number): Promise<void> {
  const graph = graphs.get(tabId);
  if (!graph) return;
  graphs.delete(tabId);
  graph.source.disconnect();
  graph.gain.disconnect();
  graph.leveler.disconnect();
  graph.limiter.disconnect();
  for (const track of graph.stream.getTracks()) {
    track.stop();
  }
}

type AttachOptions = {
  percent: number;
  target: number;
  intensity: number;
  limiter: boolean;
  compression: boolean;
};

async function attach(tabId: number, streamId: string, options: AttachOptions): Promise<void> {
  await detach(tabId);
  if (ctx.state === "suspended") {
    await ctx.resume();
  }
  // Both stages must be available before capture, including for later mode changes.
  await ensureWorklets();
  const leveler = createLeveler();
  const limiter = createLimiter(tabId);
  setBypass(limiter, options.limiter);
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: {
      mandatory: {
        chromeMediaSource: "tab",
        chromeMediaSourceId: streamId,
      },
    } as unknown as MediaTrackConstraints,
    video: false,
  });
  const source = ctx.createMediaStreamSource(stream);
  const gain = ctx.createGain();
  gain.gain.value = options.compression ? 1 : percentToGain(options.percent);

  const graph: Graph = {
    stream,
    source,
    gain,
    leveler,
    limiter,
    limiterEnabled: options.limiter,
    percent: options.percent,
    target: options.target,
    intensity: options.intensity,
    compression: options.compression,
  };
  applyMode(graph);
  source.connect(gain).connect(leveler).connect(limiter).connect(ctx.destination);
  graphs.set(tabId, graph);
}

function setGain(tabId: number, percent: number): void {
  const graph = graphs.get(tabId);
  if (!graph) return;
  graph.percent = percent;
  if (!graph.compression) rampGain(graph.gain, percentToGain(percent));
}

function setTarget(tabId: number, percent: number): void {
  const graph = graphs.get(tabId);
  if (!graph) return;
  graph.target = percent;
  if (graph.compression) {
    const target = param(graph.leveler, "target");
    // The processor needs exact zero for mute and ramps gain over one block.
    if (percent === 0) target?.setValueAtTime(0, ctx.currentTime);
    else target?.setTargetAtTime(targetToRms(percent), ctx.currentTime, 0.02);
  }
}

function setIntensity(tabId: number, intensity: number): void {
  const graph = graphs.get(tabId);
  if (!graph) return;
  graph.intensity = intensity;
  if (graph.compression) {
    param(graph.leveler, "intensity")?.setTargetAtTime(intensity, ctx.currentTime, 0.02);
  }
}

function setLimiter(tabId: number, enabled: boolean): void {
  const graph = graphs.get(tabId);
  if (!graph) return;
  setBypass(graph.limiter, enabled);
  graph.limiterEnabled = enabled;
}

function setCompression(tabId: number, enabled: boolean): void {
  const graph = graphs.get(tabId);
  if (!graph) return;
  graph.compression = enabled;
  applyMode(graph);
}

function getState(tabId: number): OffscreenTabState {
  const graph = graphs.get(tabId);
  return graph
    ? {
        captured: true,
        percent: graph.percent,
        target: graph.target,
        intensity: graph.intensity,
        compression: graph.compression,
        limiter: graph.limiterEnabled,
      }
    : {
        captured: false,
        percent: NATIVE_PERCENT,
        target: DEFAULT_TARGET,
        intensity: DEFAULT_INTENSITY,
        compression: false,
        limiter: true,
      };
}

function listStates(): Array<OffscreenTabState & { tabId: number }> {
  return [...graphs.keys()].map((tabId) => ({ tabId, ...getState(tabId) }));
}

async function handle(message: OffscreenRequest): Promise<unknown> {
  switch (message.type) {
    case "attach":
      await attach(message.tabId, message.streamId, {
        percent: message.percent,
        target: message.targetPercent,
        intensity: message.intensity,
        limiter: message.limiter,
        compression: message.compression,
      });
      return { ok: true };
    case "setGain":
      setGain(message.tabId, message.percent);
      return { ok: true };
    case "setTarget":
      setTarget(message.tabId, message.percent);
      return { ok: true };
    case "setIntensity":
      setIntensity(message.tabId, message.intensity);
      return { ok: true };
    case "setCompression":
      setCompression(message.tabId, message.enabled);
      return { ok: true };
    case "listStates":
      return { ok: true, states: listStates() };
    case "setLimiter":
      setLimiter(message.tabId, message.enabled);
      return { ok: true };
    case "detach":
      await detach(message.tabId);
      return { ok: true };
    case "getState":
      return { ok: true, ...getState(message.tabId) };
    case "isEmpty":
      return { ok: true, empty: graphs.size === 0 };
    case "watchMeter":
      meterTabId = message.tabId;
      return { ok: true };
  }
}

chrome.runtime.onMessage.addListener((message: OffscreenRequest, _sender, sendResponse) => {
  if (!message || message.target !== "offscreen") return;
  void handle(message).then(sendResponse, (err: unknown) => {
    const error = err instanceof Error ? err.message : String(err);
    sendResponse({ ok: false, error });
  });
  return true;
});
