import Constants from "expo-constants";

/**
 * True only inside the Expo Go app.
 * A fitlogr development or preview binary also reports `executionEnvironment === "storeClient"`
 * (that value means Expo Go or a dev client) but it includes HealthKit and the photo scanner.
 * `expoGoConfig` is set only in Expo Go.
 */
export function isExpoGo(): boolean {
  return Constants.expoGoConfig != null || Constants.appOwnership === "expo";
}
