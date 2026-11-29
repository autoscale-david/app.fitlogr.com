import Constants from "expo-constants";
import { Platform } from "react-native";
import { EXPO_GO_EXECUTION_ENVIRONMENT, resolveHealthProviderKind } from "@fitlogr/shared";
import { isExpoGo } from "../expoGo";
import { HealthConnectProvider } from "./health-connect";
import { HealthKitProvider, loadHealthKitModule } from "./healthkit";
import type { HealthProvider } from "./types";
import { unsupportedProvider } from "./unsupported";

let cached: HealthProvider | null = null;

/** Resolves a provider without evaluating HealthKit inside Expo Go. A dev client still loads it. */
export function getHealthProvider(): HealthProvider {
  if (cached) return cached;
  const os = Platform.OS;
  if (isExpoGo()) {
    cached = unsupportedProvider(os, EXPO_GO_EXECUTION_ENVIRONMENT);
    return cached;
  }
  const executionEnvironment = Constants.executionEnvironment ?? null;
  const native = os === "ios" ? loadHealthKitModule() : null;
  const kind = resolveHealthProviderKind({
    os,
    executionEnvironment,
    nativeModuleLoaded: native != null,
    expoGo: false,
  });
  if (kind === "healthkit") {
    cached = native ? new HealthKitProvider(native) : unsupportedProvider(os, executionEnvironment);
    return cached;
  }
  if (kind === "health_connect") {
    cached = new HealthConnectProvider();
    return cached;
  }
  cached = unsupportedProvider(os, executionEnvironment);
  return cached;
}
