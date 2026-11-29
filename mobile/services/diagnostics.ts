import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { Platform } from "react-native";
import { getClassifier } from "./engine/classifier";
import { isExpoGo, runningInExpoGo } from "./expoGo";
import { healthKitLoadStatus } from "./health/healthkit";
import { getHealthProvider } from "./health/runtime";
import { libraryAccess, type LibraryAccess } from "./photos/library";
import type { HealthPermissionState } from "./health/types";

export interface RuntimeDiagnostics {
  platform: string;
  appVersion: string | null;
  buildNumber: string | null;
  runtimeVersion: string | null;
  updateId: string | null;
  updateChannel: string | null;
  isEmbeddedLaunch: boolean | null;
  executionEnvironment: string | null;
  appOwnership: string | null;
  runningInExpoGo: boolean;
  isExpoGo: boolean;
  expoGoConfigPresent: boolean;
  photoClassifierLoaded: boolean;
  photoClassifierId: string;
  healthKitLoaded: boolean;
  healthKitError: string | null;
  healthProviderId: string;
}

export interface FullRuntimeDiagnostics extends RuntimeDiagnostics {
  photosPermission: LibraryAccess | "error";
  healthPermission: HealthPermissionState | "error";
}

export function readRuntimeDiagnostics(): RuntimeDiagnostics {
  const classifier = getClassifier();
  const hk = healthKitLoadStatus();
  const provider = getHealthProvider();
  const ios = Constants.platform?.ios as { buildNumber?: string | null } | undefined;
  return {
    platform: Platform.OS,
    appVersion: Constants.expoConfig?.version ?? null,
    buildNumber: ios?.buildNumber ?? null,
    runtimeVersion: Updates.runtimeVersion ?? Constants.expoRuntimeVersion ?? null,
    updateId: Updates.updateId ?? null,
    updateChannel: Updates.channel ?? null,
    isEmbeddedLaunch: typeof Updates.isEmbeddedLaunch === "boolean" ? Updates.isEmbeddedLaunch : null,
    executionEnvironment: Constants.executionEnvironment ?? null,
    appOwnership: Constants.appOwnership ?? null,
    runningInExpoGo: runningInExpoGo(),
    isExpoGo: isExpoGo(),
    expoGoConfigPresent: Constants.expoGoConfig != null,
    photoClassifierLoaded: classifier.available,
    photoClassifierId: classifier.id,
    healthKitLoaded: hk.loaded,
    healthKitError: hk.error,
    healthProviderId: provider.id,
  };
}

export async function collectRuntimeDiagnostics(): Promise<FullRuntimeDiagnostics> {
  const base = readRuntimeDiagnostics();
  let photosPermission: LibraryAccess | "error" = "error";
  try {
    photosPermission = await libraryAccess(false);
  } catch {
    photosPermission = "error";
  }
  let healthPermission: HealthPermissionState | "error" = "error";
  try {
    healthPermission = await getHealthProvider().getPermissionState();
  } catch {
    healthPermission = "error";
  }
  return { ...base, photosPermission, healthPermission };
}
