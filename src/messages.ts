export const MAX_PERCENT = 2000;
export const NATIVE_PERCENT = 100;
/** Linear slider position for native (100%) volume; 1/3 of the track. */
export const NATIVE_POSITION_RATIO = 1 / 3;
export const NATIVE_POSITION = Math.round(MAX_PERCENT * NATIVE_POSITION_RATIO);

/**
 * Compression-mode target is a slider position 0..MAX_TARGET. Percent mode
 * shows that position. Amplitude follows a power taper:
 * RMS = (position / MAX) ** TARGET_GAMMA, fitted so DEFAULT_TARGET is exactly
 * DEFAULT_TARGET_DB. 0 mutes; MAX is 0 dBFS RMS. Not "native": that word means
 * unity gain, which has no counterpart in compression mode.
 */
/** Compression-mode maximum target position; 100 is 0 dBFS RMS. */
export const MAX_TARGET = 100;
/** Compression-mode default target position; 50% on the track. */
export const DEFAULT_TARGET = 50;
/** Exact RMS dBFS at DEFAULT_TARGET. */
export const DEFAULT_TARGET_DB = -15;
/** Maps slider position to linear RMS. Fitted so the midpoint is -15 dBFS. */
export const TARGET_GAMMA =
  Math.log(10 ** (DEFAULT_TARGET_DB / 20)) / Math.log(DEFAULT_TARGET / MAX_TARGET);
/** Leveling strength 0..1; what a tab uses until its knob is touched. */
export const DEFAULT_INTENSITY = 0.5;

export type BackgroundRequest =
  | { target: "background"; type: "getState"; tabId: number }
  | { target: "background"; type: "setGain"; tabId: number; percent: number; preserveBypass?: boolean }
  | { target: "background"; type: "setTarget"; tabId: number; percent: number; preserveBypass?: boolean }
  | { target: "background"; type: "setIntensity"; tabId: number; intensity: number }
  /** Restore the current mode's defaults. Never changes Bypassed. */
  | { target: "background"; type: "reset"; tabId: number }
  | { target: "background"; type: "setBypassed"; tabId: number; bypassed: boolean }
  | { target: "background"; type: "setLimiter"; tabId: number; enabled: boolean }
  | { target: "background"; type: "setCompression"; tabId: number; enabled: boolean }
  | { target: "background"; type: "watchMeter"; tabId: number }
  | { target: "background"; type: "unwatchMeter" };

export type PopupEvent = {
  target: "popup";
  type: "limiterMeter";
  tabId: number;
  reduction: number;
};

export type TabStateView = {
  percent: number;
  target: number;
  intensity: number;
  /** True while the tab's audio is not captured. */
  bypassed: boolean;
  compression: boolean;
  capturable: boolean;
  captureFailed?: boolean;
  limiter: boolean;
};

/** A tab's last applied values, kept while it is Bypassed. */
export type TabSettings = {
  percent: number;
  target: number;
  intensity: number;
  compression: boolean;
  limiter: boolean;
};

export type OffscreenTabState = TabSettings & { captured: boolean };

export type OffscreenRequest =
  | {
      target: "offscreen";
      type: "attach";
      tabId: number;
      streamId: string;
      percent: number;
      targetPercent: number;
      intensity: number;
      limiter: boolean;
      compression: boolean;
    }
  | { target: "offscreen"; type: "setGain"; tabId: number; percent: number }
  | { target: "offscreen"; type: "setTarget"; tabId: number; percent: number }
  | { target: "offscreen"; type: "setIntensity"; tabId: number; intensity: number }
  | { target: "offscreen"; type: "setCompression"; tabId: number; enabled: boolean }
  | { target: "offscreen"; type: "listStates" }
  | { target: "offscreen"; type: "setLimiter"; tabId: number; enabled: boolean }
  | { target: "offscreen"; type: "detach"; tabId: number }
  | { target: "offscreen"; type: "getState"; tabId: number }
  | { target: "offscreen"; type: "isEmpty" }
  | { target: "offscreen"; type: "watchMeter"; tabId: number | null };

const BLOCKED_PROTOCOLS = new Set([
  "chrome:",
  "chrome-extension:",
  "edge:",
  "about:",
  "devtools:",
  "view-source:",
]);

export function isCapturableUrl(url: string | undefined): boolean {
  if (!url) return false;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  if (BLOCKED_PROTOCOLS.has(parsed.protocol)) return false;
  if (parsed.hostname === "chromewebstore.google.com") return false;
  if (parsed.hostname === "chrome.google.com" && parsed.pathname.startsWith("/webstore")) {
    return false;
  }
  if (
    parsed.hostname === "microsoftedge.microsoft.com" &&
    parsed.pathname.includes("/addons")
  ) {
    return false;
  }
  return true;
}

/** Full-range gamma: anchors 100% at one-third of the track. */
export const SLIDER_GAMMA =
  Math.log(NATIVE_PERCENT / MAX_PERCENT) / Math.log(NATIVE_POSITION_RATIO);
/** Gentler curve for 0–100%; half the exponent of the full range. */
export const NATIVE_GAMMA = SLIDER_GAMMA / 2;

export function clampPercent(raw: number): number {
  if (!Number.isFinite(raw)) return NATIVE_PERCENT;
  return Math.min(MAX_PERCENT, Math.max(0, raw));
}

export function snapPercent(raw: number): number {
  if (!Number.isFinite(raw)) return NATIVE_PERCENT;
  return Math.min(MAX_PERCENT, Math.max(0, Math.round(raw)));
}

/** Map a linear slider position (0–MAX) onto volume percent. */
export function percentFromPosition(position: number): number {
  const pos = Math.min(MAX_PERCENT, Math.max(0, Math.round(position)));
  if (pos <= NATIVE_POSITION) {
    const t = pos / NATIVE_POSITION;
    return snapPercent(NATIVE_PERCENT * t ** NATIVE_GAMMA);
  }
  const t = pos / MAX_PERCENT;
  return snapPercent(MAX_PERCENT * t ** SLIDER_GAMMA);
}

export function positionFromPercent(percent: number): number {
  const p = snapPercent(percent);
  if (p <= NATIVE_PERCENT) {
    const t = p / NATIVE_PERCENT;
    return Math.round(NATIVE_POSITION * t ** (1 / NATIVE_GAMMA));
  }
  const t = p / MAX_PERCENT;
  return Math.round(MAX_PERCENT * t ** (1 / SLIDER_GAMMA));
}

export function snapTarget(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_TARGET;
  return Math.min(MAX_TARGET, Math.max(0, Math.round(raw)));
}

/** Linear RMS amplitude the leveler aims for. Position 0 gives 0, which mutes. */
export function targetToRms(position: number): number {
  const p = snapTarget(position);
  if (p <= 0) return 0;
  return (p / MAX_TARGET) ** TARGET_GAMMA;
}

export function clampIntensity(raw: number): number {
  if (!Number.isFinite(raw)) return DEFAULT_INTENSITY;
  return Math.min(1, Math.max(0, Math.round(raw * 100) / 100));
}

export type VolumeUnit = "percent" | "db";

/** Amplitude dB from percent. 100% is 0 dB, 2000% is +26 dB, 0% is −∞. */
export function dbFromPercent(percent: number): number {
  const p = snapPercent(percent);
  if (p <= 0) return Number.NEGATIVE_INFINITY;
  return 20 * Math.log10(p / NATIVE_PERCENT);
}

/** RMS dBFS from a compression target position. MAX is 0 dBFS, 0 is −∞ (mute). */
export function dbFromTarget(position: number): number {
  const rms = targetToRms(position);
  if (rms <= 0) return Number.NEGATIVE_INFINITY;
  return 20 * Math.log10(rms);
}

function formatDbValue(db: number): string {
  if (!Number.isFinite(db)) return "−∞";
  const rounded = Math.round(db * 10) / 10;
  if (Object.is(rounded, -0) || rounded === 0) return "0.0";
  const abs = Math.abs(rounded).toFixed(1);
  return `${rounded > 0 ? "+" : "−"}${abs}`;
}

export function formatDb(percent: number): string {
  return formatDbValue(dbFromPercent(percent));
}

export function formatTargetDb(percent: number): string {
  return formatDbValue(dbFromTarget(percent));
}
