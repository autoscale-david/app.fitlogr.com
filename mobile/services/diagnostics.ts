import Constants from "expo-constants";
import * as Updates from "expo-updates";
import { Platform } from "react-native";
import { formatLocalDateTime } from "./dates";
import { getClassifier } from "./engine/classifier";
import { getDebugLogWriteError, type DebugEntry } from "./engine/debugLog";
import type { PassLogEntry } from "./engine/activity";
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
  lastDebugWriteError: string | null;
}

export interface FullRuntimeDiagnostics extends RuntimeDiagnostics {
  photosPermission: LibraryAccess | "timeout" | "error";
  healthPermission: HealthPermissionState | "timeout" | "error";
}

function safeRead<T>(reader: () => T, fallback: T): T {
  try {
    return reader();
  } catch {
    return fallback;
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, timeoutValue: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(timeoutValue), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function readRuntimeDiagnostics(): RuntimeDiagnostics {
  const classifier = safeRead(() => getClassifier(), { id: "error", available: false } as ReturnType<typeof getClassifier>);
  const hk = safeRead(() => healthKitLoadStatus(), { loaded: false, error: "diagnostics error" });
  const provider = safeRead(() => getHealthProvider(), { id: "unsupported" } as ReturnType<typeof getHealthProvider>);
  const ios = safeRead(() => Constants.platform?.ios as { buildNumber?: string | null } | undefined, undefined);
  return {
    platform: safeRead(() => Platform.OS, "unknown"),
    appVersion: safeRead(() => Constants.expoConfig?.version ?? null, null),
    buildNumber: ios?.buildNumber ?? null,
    runtimeVersion: safeRead(() => Updates.runtimeVersion ?? Constants.expoRuntimeVersion ?? null, null),
    updateId: safeRead(() => Updates.updateId ?? null, null),
    updateChannel: safeRead(() => Updates.channel ?? null, null),
    isEmbeddedLaunch: safeRead(() => (typeof Updates.isEmbeddedLaunch === "boolean" ? Updates.isEmbeddedLaunch : null), null),
    executionEnvironment: safeRead(() => Constants.executionEnvironment ?? null, null),
    appOwnership: safeRead(() => Constants.appOwnership ?? null, null),
    runningInExpoGo: safeRead(() => runningInExpoGo(), false),
    isExpoGo: safeRead(() => isExpoGo(), false),
    expoGoConfigPresent: safeRead(() => Constants.expoGoConfig != null, false),
    photoClassifierLoaded: classifier.available,
    photoClassifierId: classifier.id,
    healthKitLoaded: hk.loaded,
    healthKitError: hk.error,
    healthProviderId: provider.id,
    lastDebugWriteError: getDebugLogWriteError(),
  };
}

export async function collectRuntimeDiagnostics(timeoutMs = 2000): Promise<FullRuntimeDiagnostics> {
  const base = readRuntimeDiagnostics();
  let photosPermission: LibraryAccess | "timeout" | "error" = "error";
  try {
    photosPermission = await withTimeout<LibraryAccess | "timeout">(libraryAccess(false), timeoutMs, "timeout");
  } catch {
    photosPermission = "error";
  }
  let healthPermission: HealthPermissionState | "timeout" | "error" = "error";
  try {
    healthPermission = await withTimeout<HealthPermissionState | "timeout">(
      getHealthProvider().getPermissionState(),
      timeoutMs,
      "timeout",
    );
  } catch {
    healthPermission = "error";
  }
  return { ...base, photosPermission, healthPermission };
}

export function formatDebugReport(
  diag: FullRuntimeDiagnostics | RuntimeDiagnostics | null,
  passes: readonly PassLogEntry[],
  entries: readonly DebugEntry[],
): string {
  const lines = [
    "fitlogr debug log",
    `Exported: ${formatLocalDateTime(new Date().toISOString()) ?? "now"}`,
    "",
    "Runtime & native modules:",
    JSON.stringify(diag ?? readRuntimeDiagnostics(), null, 2),
    "",
    `Passes (${passes.length}):`,
    ...(passes.length === 0
      ? ["(none)"]
      : passes.slice(0, 30).map((p) => {
          const stamp = formatLocalDateTime(p.ranAt) ?? p.ranAt;
          const counts = p.counts ? ` · ${p.counts.checked} checked · ${p.counts.meals} meals · ${p.counts.waiting} waiting` : "";
          const err = p.error ? ` · error: ${p.error}` : "";
          return `${stamp} ${p.reason} (${Math.round(p.durationMs / 1000)}s)${counts}${err}`;
        })),
    "",
    `Debug entries (${entries.length}):`,
    ...(entries.length === 0
      ? ["(none)"]
      : entries.slice(0, 100).map((e) => {
          const stamp = formatLocalDateTime(e.at) ?? e.at;
          return `${stamp} [${e.area}] ${e.message}${e.detail ? ` ${e.detail}` : ""}`;
        })),
  ];
  return lines.join("\n");
}
