import { isRunningInExpoGo } from "expo";
import Constants from "expo-constants";

/**
 * Pure Expo Go check, split out for tests.
 * Never inspect `Constants.expoGoConfig`: in `expo-constants`, when a native preview/standalone build
 * launches its embedded manifest (which has no `metadata` key), `Constants.expoGoConfig` falls back to
 * returning the embedded manifest object itself, making it truthy outside Expo Go.
 */
export function detectExpoGo(input: { runningInExpoGo: boolean; appOwnership?: string | null }): boolean {
  return input.runningInExpoGo || input.appOwnership === "expo";
}

export function runningInExpoGo(): boolean {
  try {
    return isRunningInExpoGo();
  } catch {
    return false;
  }
}

/**
 * True only inside the Expo Go client app.
 * Native preview, ad-hoc, dev-client, and release builds return false.
 */
export function isExpoGo(): boolean {
  return detectExpoGo({
    runningInExpoGo: runningInExpoGo(),
    appOwnership: Constants.appOwnership ?? null,
  });
}
