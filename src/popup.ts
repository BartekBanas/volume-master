import {
  dbFromPercent,
  DEFAULT_INTENSITY,
  formatDb,
  formatTargetDb,
  isCapturableUrl,
  MAX_PERCENT,
  MAX_TARGET,
  NATIVE_PERCENT,
  DEFAULT_TARGET,
  percentFromPosition,
  positionFromPercent,
  type BackgroundRequest,
  type PopupEvent,
  type TabStateView,
  type VolumeUnit,
} from "./messages.js";
import { ArcKnob } from "./knob.js";
import {
  DEFAULT_SETTINGS,
  migrateLegacyUnit,
  onSettingsChanged,
  readSettings,
  writeSettings,
  type Granularity,
  type Settings,
} from "./settings.js";
import {
  indexRatio,
  nearestStopIndex,
  stopsFor,
} from "./stops.js";

const slider = document.querySelector("#slider") as HTMLInputElement;
const sliderWrap = document.querySelector(".slider-wrap") as HTMLElement;
const knobColumn = document.querySelector("#knob-column") as HTMLElement;
const knobHost = document.querySelector("#knob") as HTMLElement;
const readout = document.querySelector("#readout") as HTMLParagraphElement;
const readoutLabel = document.querySelector("#readout-label") as HTMLParagraphElement;
const reset = document.querySelector("#reset") as HTMLButtonElement;
const limiter = document.querySelector("#limiter") as HTMLInputElement;
const limiterChip = document.querySelector(".limiter") as HTMLElement;
const note = document.querySelector("#note") as HTMLParagraphElement;
const bypassedChip = document.querySelector("#bypassed") as HTMLButtonElement;
const panel = document.querySelector("main") as HTMLElement;
const unitSwitch = document.querySelector(".unit-switch") as HTMLElement;
const unitPercent = document.querySelector("#unit-percent") as HTMLButtonElement;
const unitDb = document.querySelector("#unit-db") as HTMLButtonElement;
const tickMin = document.querySelector("#tick-min") as HTMLSpanElement;
const tickNative = document.querySelector("#tick-native") as HTMLSpanElement;
const tickMax = document.querySelector("#tick-max") as HTMLSpanElement;
const settingsToggle = document.querySelector("#settings-toggle") as HTMLButtonElement;
const mainView = document.querySelector("#main-view") as HTMLElement;
const settingsView = document.querySelector("#settings-view") as HTMLElement;
const appVersion = document.querySelector("#app-version") as HTMLElement;
const compressionInput = document.querySelector("#compression") as HTMLInputElement;
const granularitySwitch = document.querySelector(".granularity-switch") as HTMLElement;
const GRANULARITY_LEVELS: Granularity[] = ["off", "on"];
const granularityButtons: Record<Granularity, HTMLButtonElement> = {
  off: document.querySelector("#granularity-off") as HTMLButtonElement,
  on: document.querySelector("#granularity-on") as HTMLButtonElement,
};

let tabId: number | undefined;
let settings: Settings = DEFAULT_SETTINGS;
let unit: VolumeUnit = settings.unit;

const UNAVAILABLE: TabStateView = {
  percent: NATIVE_PERCENT,
  target: DEFAULT_TARGET,
  intensity: DEFAULT_INTENSITY,
  bypassed: true,
  compression: false,
  capturable: false,
  limiter: true,
};
/** Last state the background reported; repainted on unit and mode changes. */
let last: TabStateView = UNAVAILABLE;

function compressionOn(): boolean {
  return last.compression;
}

/* theme */

type Rgb = [number, number, number];
type Stop = [percent: number, color: Rgb];

// Gain mode: cold and dim at 0, indigo at native, then yellow -> orange -> red.
const PRIMARY_STOPS: Stop[] = [
  [0, [0x3a, 0x4a, 0x6b]],
  [50, [0x56, 0x6e, 0xb0]],
  [100, [0x7c, 0x8c, 0xff]],
  [200, [0xe8, 0xd2, 0x7a]],
  [450, [0xff, 0x9b, 0x4a]],
  [1000, [0xff, 0x4d, 0x5e]],
  [2000, [0xf0, 0x22, 0x50]],
];

const SECONDARY_STOPS: Stop[] = [
  [0, [0x2c, 0x3a, 0x58]],
  [50, [0x6a, 0x64, 0xc4]],
  [100, [0xa7, 0x8b, 0xfa]],
  [200, [0xf2, 0xb9, 0x5a]],
  [450, [0xff, 0x6b, 0x4a]],
  [1000, [0xe0, 0x30, 0x4a]],
  [2000, [0xb8, 0x10, 0x40]],
];

// Compression mode: a teal family over 0..100 so the mode reads differently at a glance.
const TARGET_PRIMARY_STOPS: Stop[] = [
  [0, [0x2f, 0x4f, 0x55]],
  [50, [0x38, 0x9c, 0x94]],
  [100, [0x4a, 0xd4, 0xc0]],
];

const TARGET_SECONDARY_STOPS: Stop[] = [
  [0, [0x2a, 0x40, 0x60]],
  [50, [0x3f, 0x8c, 0xc8]],
  [100, [0x6a, 0xb8, 0xff]],
];

function mixColor(stops: readonly Stop[], value: number): string {
  let lo: Stop = stops[0] ?? [0, [0, 0, 0]];
  let hi: Stop = lo;
  for (const stop of stops) {
    if (stop[0] <= value) lo = stop;
    hi = stop;
    if (stop[0] >= value) break;
  }
  const span = hi[0] - lo[0];
  const t = span === 0 ? 0 : (value - lo[0]) / span;
  const lerp = (i: 0 | 1 | 2) => Math.round(lo[1][i] + (hi[1][i] - lo[1][i]) * t);
  return `rgb(${lerp(0)} ${lerp(1)} ${lerp(2)})`;
}

function paintGainTheme(value: number): void {
  panel.style.setProperty("--fill-a", mixColor(PRIMARY_STOPS, value));
  panel.style.setProperty("--fill-b", mixColor(SECONDARY_STOPS, value));
  // 1 at 0%, 0 at native and above: drives panel darkening.
  const dim = Math.max(0, 1 - value / NATIVE_PERCENT);
  panel.style.setProperty("--dim", dim.toFixed(3));
  // 0 at native, 1 at max: drives glow intensity.
  const heat = Math.max(0, (value - NATIVE_PERCENT) / (MAX_PERCENT - NATIVE_PERCENT));
  panel.style.setProperty("--heat", heat.toFixed(3));
}

/** Nothing exceeds full scale in compression mode, so there is no heat. */
function paintTargetTheme(target: number): void {
  panel.style.setProperty("--fill-a", mixColor(TARGET_PRIMARY_STOPS, target));
  panel.style.setProperty("--fill-b", mixColor(TARGET_SECONDARY_STOPS, target));
  panel.style.setProperty("--dim", Math.max(0, 1 - target / MAX_TARGET).toFixed(3));
  panel.style.setProperty("--heat", "0");
}

/* slider domain */

function isGranular(): boolean {
  return settings.granularity !== "off";
}

function activeStops(): readonly number[] {
  if (!isGranular()) return [];
  const kind = compressionOn() ? "target" : "gain";
  return stopsFor(kind);
}

function sliderMax(): number {
  return compressionOn() ? MAX_TARGET : MAX_PERCENT;
}

/** Where the anchor value (native gain, or the default target) sits along the track. */
function anchorRatio(): number {
  const stops = activeStops();
  if (stops.length > 0) {
    const anchor = compressionOn() ? DEFAULT_TARGET : NATIVE_PERCENT;
    return indexRatio(nearestStopIndex(stops, anchor), stops.length);
  }
  return compressionOn()
    ? DEFAULT_TARGET / MAX_TARGET
    : positionFromPercent(NATIVE_PERCENT) / MAX_PERCENT;
}

function configureSliderDomain(): void {
  const stops = activeStops();
  sliderWrap.classList.toggle("granular", stops.length > 0);
  if (stops.length > 0) {
    slider.min = "0";
    slider.max = String(stops.length - 1);
    slider.step = "1";
    sliderWrap.style.setProperty("--stop-count", String(stops.length));
  } else {
    slider.min = "0";
    slider.max = String(sliderMax());
    slider.step = "1";
  }
  sliderWrap.style.setProperty("--native-ratio", String(anchorRatio()));
}

function positionRatio(position: number): number {
  const stops = activeStops();
  if (stops.length > 0) return indexRatio(position, stops.length);
  return position / sliderMax();
}

/** Slider value for a state: stop index when granular, else gamma/linear position. */
function positionFor(state: TabStateView): number {
  const value = compressionOn() ? state.target : state.percent;
  const stops = activeStops();
  if (stops.length > 0) return nearestStopIndex(stops, value);
  return compressionOn() ? value : positionFromPercent(value);
}

function valueFromPosition(position: number): number {
  const stops = activeStops();
  if (stops.length > 0) {
    const index = Math.min(stops.length - 1, Math.max(0, Math.round(position)));
    return stops[index]!;
  }
  return compressionOn() ? Math.round(position) : percentFromPosition(position);
}

function setSliderPosition(position: number): void {
  configureSliderDomain();
  slider.value = String(position);
  slider.style.setProperty("--ratio", String(positionRatio(position)));
}

/** Mode-dependent chrome around the slider: knob, tick labels, anchor position. */
function paintMode(remapSlider = false): void {
  const compression = compressionOn();
  sliderWrap.classList.toggle("compression", compression);
  knobColumn.hidden = !compression;
  readoutLabel.hidden = !compression;
  configureSliderDomain();
  if (remapSlider) {
    setSliderPosition(positionFor(last));
  } else {
    slider.style.setProperty("--ratio", String(positionRatio(Number(slider.value))));
  }
  paintUnitLabels();
}

function paintUnitLabels(): void {
  const db = unit === "db";
  if (compressionOn()) {
    tickMin.textContent = db ? "−∞" : "0";
    tickNative.textContent = db ? formatTargetDb(DEFAULT_TARGET) : String(DEFAULT_TARGET);
    tickMax.textContent = db ? formatTargetDb(MAX_TARGET) : String(MAX_TARGET);
    readoutLabel.textContent = db ? "Target dBFS" : "Target Volume";
    reset.textContent = db
      ? `Reset to ${formatTargetDb(DEFAULT_TARGET)} dB`
      : `Reset to ${DEFAULT_TARGET}%`;
    slider.setAttribute("aria-label", db ? "Target volume in dBFS" : "Target volume");
    return;
  }
  tickMin.textContent = db ? "−∞" : "0";
  tickNative.textContent = db ? "0" : "100";
  tickMax.textContent = db ? `+${Math.round(dbFromPercent(MAX_PERCENT))}` : String(MAX_PERCENT);
  reset.textContent = db ? "Reset to 0 dB" : "Reset to 100%";
  slider.setAttribute("aria-label", db ? "Volume in decibels" : "Volume");
}

/** Paint the unit into every control that shows it. Does not persist. */
function setUnit(next: VolumeUnit): void {
  unit = next;
  unitSwitch.dataset.unit = next;
  unitPercent.setAttribute("aria-pressed", String(next === "percent"));
  unitDb.setAttribute("aria-pressed", String(next === "db"));
  paintUnitLabels();
}

// Several percentages can share a thumb position at high gain.
let displayedValue = NATIVE_PERCENT;

function paintReadout(value: number): void {
  displayedValue = value;
  if (unit === "db") {
    const text = compressionOn() ? formatTargetDb(value) : formatDb(value);
    slider.setAttribute("aria-valuetext", value === 0 ? "Mute" : `${text} ${compressionOn() ? "dBFS" : "dB"}`);
    readout.innerHTML = `${text}<span class="unit">dB</span>`;
    return;
  }
  slider.setAttribute("aria-valuetext", `${value}%`);
  readout.innerHTML = `${value}<span class="unit">%</span>`;
}

function paint(state: TabStateView, syncSlider = true): void {
  last = state;
  compressionInput.checked = state.compression;
  compressionInput.disabled = !state.capturable;
  paintMode(syncSlider);
  const compression = compressionOn();
  const value = compression ? state.target : state.percent;
  if (syncSlider) {
    knob.set(state.intensity);
  }
  paintReadout(value);
  bypassedChip.setAttribute("aria-pressed", String(state.bypassed));
  bypassedChip.disabled = !state.capturable;
  if (compression) paintTargetTheme(state.capturable ? value : DEFAULT_TARGET);
  else paintGainTheme(state.capturable ? value : NATIVE_PERCENT);
  panel.classList.toggle("off", !state.capturable);
  panel.classList.toggle("bypassed", state.capturable && state.bypassed);
  slider.disabled = !state.capturable;
  knob.disabled = !state.capturable;
  reset.disabled = !state.capturable;
  limiter.disabled = !state.capturable;
  limiter.checked = state.limiter;
  note.hidden = state.capturable && !state.captureFailed;
  note.textContent = state.captureFailed
    ? "Audio processing failed. Bypass is on. Toggle Bypass to retry."
    : "Can't control this page";
  if (!state.capturable || !state.limiter) setClip(0);
}

/* messaging */

/** Resolves undefined if the background closed the port without answering. */
async function send(request: BackgroundRequest): Promise<TabStateView | undefined> {
  return chrome.runtime.sendMessage(request);
}

type RequestFor = (tabId: number) => BackgroundRequest;
type Queued = { request: BackgroundRequest; sync: boolean };

const queue: Queued[] = [];
let sending = false;

/**
 * Serialize requests to the background. Rapid input of the same type (slider,
 * knob) coalesces so only the newest value is sent; a request of a different
 * type is never dropped, so a mode switch queued behind a slider drag survives.
 */
async function apply(build: RequestFor, syncSlider = false): Promise<void> {
  if (tabId === undefined) return;
  const request = build(tabId);
  const tail = queue[queue.length - 1];
  if (tail && tail.request.type === request.type) {
    tail.request = request;
    tail.sync = tail.sync || syncSlider;
  } else {
    queue.push({ request, sync: syncSlider });
  }
  if (sending) return;
  sending = true;
  try {
    let next: Queued | undefined;
    while ((next = queue.shift()) !== undefined) {
      let state: TabStateView | undefined;
      try {
        state = await send(next.request);
      } catch (err) {
        // Service worker went away mid-request. Skip this one; the queue stays alive.
        console.warn("background unreachable", err);
        continue;
      }
      if (!state) continue;
      const pending = queue[0];
      // Keep the latest slider input visible while earlier replies arrive.
      if (pending && !next.sync && (pending.request.type === "setGain" || pending.request.type === "setTarget")) {
        continue;
      }
      if (pending && (next.sync || state.compression !== last.compression)) {
        // A newer gesture owns the controls. Sync both controls from the
        // final reply so a reset can still update the untouched one.
        pending.sync = true;
        continue;
      }
      paint(state, next.sync);
    }
  } finally {
    sending = false;
  }
}

function applySliderValue(value: number): void {
  paintReadout(value);
  if (compressionOn()) {
    void apply((id) => ({ target: "background", type: "setTarget", tabId: id, percent: value }));
  } else {
    void apply((id) => ({ target: "background", type: "setGain", tabId: id, percent: value }));
  }
}

slider.addEventListener("input", () => {
  const position = Number(slider.value);
  slider.style.setProperty("--ratio", String(positionRatio(position)));
  applySliderValue(valueFromPosition(position));
});

slider.addEventListener("keydown", (event) => {
  // Target and granular sliders already advance one value or stop per arrow.
  if (slider.disabled || compressionOn() || isGranular() || event.altKey || event.ctrlKey || event.metaKey) return;
  let value = displayedValue;
  switch (event.key) {
    case "Home": value = 0; break;
    case "End": value = MAX_PERCENT; break;
    case "ArrowUp":
    case "ArrowRight":
    case "ArrowDown":
    case "ArrowLeft": {
      const direction = event.key === "ArrowUp" || event.key === "ArrowRight" ? 1 : -1;
      if (unit === "percent") {
        const step = event.shiftKey ? 1 : 5;
        value = Math.max(0, Math.min(MAX_PERCENT, value + direction * step));
        break;
      }
      // Gain is stored in whole percentages. Always move at least one point.
      const stepDb = event.shiftKey ? 0.1 : 0.5;
      const desired = Math.round(value * 10 ** (direction * stepDb / 20));
      const step = Math.max(1, Math.abs(desired - value));
      do {
        value = Math.max(0, Math.min(MAX_PERCENT, value + direction * step));
      } while (value > 0 && value < MAX_PERCENT && formatDb(value) === formatDb(displayedValue));
      break;
    }
    default: return;
  }
  event.preventDefault();
  if (value === displayedValue) return;
  setSliderPosition(positionFromPercent(value));
  applySliderValue(value);
});

const knob = new ArcKnob(knobHost, {
  label: "Leveling intensity",
  onInput: (value) => {
    void apply((id) => ({ target: "background", type: "setIntensity", tabId: id, intensity: value }));
  },
});

reset.addEventListener("click", () => {
  void apply((id) => ({ target: "background", type: "reset", tabId: id }), true);
});

bypassedChip.addEventListener("click", () => {
  const bypassed = !last.bypassed;
  void apply((id) => ({ target: "background", type: "setBypassed", tabId: id, bypassed }), true);
});

/* settings */

function chooseUnit(next: VolumeUnit): void {
  setUnit(next);
  paintReadout(compressionOn() ? last.target : last.percent);
  void writeSettings({ unit: next });
}

unitPercent.addEventListener("click", () => chooseUnit("percent"));
unitDb.addEventListener("click", () => chooseUnit("db"));

compressionInput.addEventListener("change", () => {
  const enabled = compressionInput.checked;
  last = { ...last, compression: enabled };
  paintMode(true);
  void apply(
    (id) => ({ target: "background", type: "setCompression", tabId: id, enabled }),
    true,
  );
});

function setGranularityUI(level: Granularity): void {
  granularitySwitch.dataset.granularity = level;
  for (const g of GRANULARITY_LEVELS) {
    granularityButtons[g].setAttribute("aria-pressed", String(g === level));
  }
}

function chooseGranularity(level: Granularity): void {
  if (level === settings.granularity) return;
  void writeSettings({ granularity: level });
}

for (const g of GRANULARITY_LEVELS) {
  granularityButtons[g].addEventListener("click", () => chooseGranularity(g));
}

/** Snap the current tab to the nearest stop when granularity changes. Never captures. */
function applyGranularity(): void {
  paintMode(true);
  if (!isGranular() || !last.capturable || tabId === undefined) return;
  const value = valueFromSlider();
  if (compressionOn()) {
    void apply((id) => ({ target: "background", type: "setTarget", tabId: id, percent: value, preserveBypass: true }));
  } else {
    void apply((id) => ({ target: "background", type: "setGain", tabId: id, percent: value, preserveBypass: true }));
  }
}

function showSettings(open: boolean): void {
  settingsToggle.setAttribute("aria-expanded", String(open));
  settingsToggle.setAttribute("aria-label", open ? "Back" : "Settings");
  mainView.hidden = open;
  settingsView.hidden = !open;
}

settingsToggle.addEventListener("click", () => {
  showSettings(settingsToggle.getAttribute("aria-expanded") !== "true");
});

/** Reflect the persisted settings in the settings view and the mode-dependent main view. */
function applySettings(next: Settings): void {
  const granularityChanged = next.granularity !== settings.granularity;
  settings = next;
  setGranularityUI(next.granularity);
  if (next.unit !== unit) {
    setUnit(next.unit);
    paintReadout(compressionOn() ? last.target : last.percent);
  }
  if (granularityChanged) {
    applyGranularity();
  }
}

function valueFromSlider(): number {
  return valueFromPosition(Number(slider.value));
}

limiter.addEventListener("change", () => {
  const enabled = limiter.checked;
  if (!enabled) setClip(0);
  void apply((id) => ({ target: "background", type: "setLimiter", tabId: id, enabled }));
});

/* limiter clip meter */

const motionOk = !matchMedia("(prefers-reduced-motion: reduce)").matches;
let clipShown = 0;
let clipPeak = 0;
let clipRaf = 0;

function setClip(value: number): void {
  if (value <= 0) {
    clipShown = 0;
    clipPeak = 0;
    if (clipRaf) {
      cancelAnimationFrame(clipRaf);
      clipRaf = 0;
    }
  }
  limiterChip.style.setProperty("--clip", value.toFixed(3));
}

function tickClip(): void {
  if (clipPeak > clipShown) clipShown = clipPeak;
  else clipShown *= 0.82;
  clipPeak *= 0.7;
  if (clipShown < 0.008 && clipPeak < 0.008) {
    clipShown = 0;
    clipPeak = 0;
    clipRaf = 0;
    setClip(0);
    return;
  }
  setClip(clipShown);
  clipRaf = requestAnimationFrame(tickClip);
}

function bumpClip(reduction: number): void {
  if (!motionOk || !limiter.checked) return;
  const visual = Math.sqrt(Math.min(1, Math.max(0, reduction)));
  clipPeak = Math.max(clipPeak, visual);
  if (!clipRaf) clipRaf = requestAnimationFrame(tickClip);
}

/* startup */

appVersion.textContent = `Version ${chrome.runtime.getManifest().version}`;
await migrateLegacyUnit();
settings = await readSettings();
setUnit(settings.unit);
setGranularityUI(settings.granularity);
configureSliderDomain();
onSettingsChanged(applySettings);
requestAnimationFrame(() => {
  unitSwitch.classList.add("ready");
  granularitySwitch.classList.add("ready");
});

chrome.runtime.onMessage.addListener((message: PopupEvent) => {
  if (message?.target !== "popup" || message.type !== "limiterMeter") return;
  if (message.tabId !== tabId) return;
  bumpClip(message.reduction);
});

const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
tabId = tab?.id;
if (tabId === undefined || !isCapturableUrl(tab?.url)) {
  paint(UNAVAILABLE);
} else {
  const state = await send({ target: "background", type: "getState", tabId });
  paint(state ?? UNAVAILABLE);
  void chrome.runtime.sendMessage({
    target: "background",
    type: "watchMeter",
    tabId,
  }).catch(() => undefined);
}

window.addEventListener("pagehide", () => {
  void chrome.runtime.sendMessage({ target: "background", type: "unwatchMeter" }).catch(
    () => undefined,
  );
});
