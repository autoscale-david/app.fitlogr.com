import { useCallback, useEffect, useState } from "react";
import { Clipboard, Pressable, Share, StyleSheet, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { DetailScreen, ui } from "../../components/settingsUi";
import { formatLocalDateTime } from "../../services/dates";
import {
  collectRuntimeDiagnostics,
  formatDebugReport,
  readRuntimeDiagnostics,
  type FullRuntimeDiagnostics,
} from "../../services/diagnostics";
import { listPasses, type PassLogEntry } from "../../services/engine/activity";
import { listDebug, subscribeDebugLog, type DebugEntry } from "../../services/engine/debugLog";
import { subscribeEngine } from "../../services/engine/runPass";
import { openFitlogrDatabase } from "../../services/db";

export default function DebugLogScreen() {
  const [entries, setEntries] = useState<DebugEntry[]>([]);
  const [passes, setPasses] = useState<PassLogEntry[]>([]);
  const [diag, setDiag] = useState<FullRuntimeDiagnostics | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [area, setArea] = useState<string>("all");

  const load = useCallback(async () => {
    setLoadError(null);
    let db;
    try {
      db = await openFitlogrDatabase();
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not open local database.");
      return;
    }

    // Load entries, passes, and runtime diagnostics independently so a failure or stall in one never blanks the others.
    const loadEntries = listDebug(db)
      .then((next) => setEntries(next))
      .catch((error: unknown) => {
        setLoadError((prev) => prev ?? (error instanceof Error ? error.message : "Could not read debug entries."));
      });

    const loadPasses = listPasses(db)
      .then((next) => setPasses(next))
      .catch(() => {
        // Passes failure must not block debug entries.
      });

    const loadDiag = collectRuntimeDiagnostics()
      .then((next) => setDiag(next))
      .catch(() => {
        setDiag({ ...readRuntimeDiagnostics(), photosPermission: "error", healthPermission: "error" });
      });

    await Promise.all([loadEntries, loadPasses, loadDiag]);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  useEffect(() => {
    const unsubLog = subscribeDebugLog(() => {
      void load();
    });
    const unsubEngine = subscribeEngine(() => {
      void load();
    });
    return () => {
      unsubLog();
      unsubEngine();
    };
  }, [load]);

  const shown = area === "all" ? entries : entries.filter((entry) => entry.area === area);

  function copyReport() {
    const text = formatDebugReport(diag, passes, entries);
    try {
      if (Clipboard && typeof Clipboard.setString === "function") {
        Clipboard.setString(text);
        setCopied(true);
        setTimeout(() => setCopied(false), 2500);
        return;
      }
    } catch {
      // Fall back to the system share sheet if the native clipboard call is unavailable.
    }
    void Share.share({ message: text });
  }

  function shareReport() {
    void Share.share({ message: formatDebugReport(diag, passes, entries) });
  }

  return (
    <DetailScreen title="Debug log">
      <View style={ui.card}>
        <Text style={ui.cardTitle}>Runtime & native modules</Text>
        {diag ? (
          <>
            <Text style={ui.body}>
              App {diag.appVersion ?? "?"} (build {diag.buildNumber ?? "?"}) · runtime {diag.runtimeVersion ?? "?"}
            </Text>
            <Text style={ui.meta}>
              Update: {diag.isEmbeddedLaunch ? "embedded" : diag.updateId ? `OTA ${diag.updateId.slice(0, 8)}` : "unknown"}
              {diag.updateChannel ? ` · channel ${diag.updateChannel}` : ""}
            </Text>
            <Text style={ui.meta}>
              Env: {diag.executionEnvironment ?? "null"} · ownership {diag.appOwnership ?? "null"} · ExpoGo {diag.isExpoGo ? "yes" : "no"} (native {diag.runningInExpoGo ? "yes" : "no"}, expoGoConfig {diag.expoGoConfigPresent ? "present" : "null"})
            </Text>
            <Text style={ui.meta}>
              PhotoClassifier: {diag.photoClassifierLoaded ? `loaded (${diag.photoClassifierId})` : "missing"} · Photos access: {diag.photosPermission}
            </Text>
            <Text style={ui.meta}>
              HealthKit: {diag.healthKitLoaded ? "loaded" : `missing${diag.healthKitError ? ` (${diag.healthKitError})` : ""}`} · provider {diag.healthProviderId} · permission {diag.healthPermission}
            </Text>
            {diag.lastDebugWriteError ? <Text style={ui.error}>Log write error: {diag.lastDebugWriteError}</Text> : null}
          </>
        ) : (
          <Text style={ui.meta}>Loading runtime diagnostics…</Text>
        )}
        <View style={styles.actions}>
          <Pressable style={[ui.primary, styles.action]} onPress={copyReport} accessibilityRole="button">
            <Text style={ui.primaryText}>{copied ? "Copied" : "Copy debug log"}</Text>
          </Pressable>
          <Pressable style={[ui.secondary, styles.action]} onPress={shareReport} accessibilityRole="button">
            <Text style={ui.secondaryText}>Share</Text>
          </Pressable>
        </View>
      </View>

      {loadError ? <Text style={ui.error}>{loadError}</Text> : null}

      <Text style={ui.body}>Photo picks, scans, Apple Health syncs, and why a pass did or did not run. Newest first.</Text>
      <Text style={ui.meta}>
        {["all", "sync", "photo", "scan", "analysis", "health"].map((name) => (
          <Text key={name} onPress={() => setArea(name)} style={{ fontWeight: area === name ? "800" : "400" }}>
            {name}{"  "}
          </Text>
        ))}
      </Text>
      {shown.length === 0 ? <Text style={ui.body}>No debug entries yet.</Text> : null}
      {shown.map((entry, index) => (
        <View key={`${entry.at}-${index}`} style={ui.card}>
          <Text style={ui.cardTitle}>
            {formatLogStamp(entry.at)} · {entry.area}
          </Text>
          <Text style={ui.body}>{entry.message}</Text>
          {entry.detail ? <Text style={ui.meta}>{entry.detail}</Text> : null}
        </View>
      ))}
      <Text style={[ui.cardTitle, { marginTop: 16 }]}>Passes</Text>
      {passes.length === 0 ? <Text style={ui.meta}>No passes recorded yet.</Text> : null}
      {passes.map((pass, index) => (
        <Text key={`${pass.ranAt}-${index}`} style={ui.meta}>
          {formatLogStamp(pass.ranAt)} {pass.reason} · {Math.round(pass.durationMs / 1000)}s
          {pass.counts ? ` · ${pass.counts.checked} checked · ${pass.counts.meals} meals · ${pass.counts.waiting} waiting` : ""}
          {pass.error ? ` · ${pass.error}` : ""}
        </Text>
      ))}
    </DetailScreen>
  );
}

function formatLogStamp(iso: string): string {
  return formatLocalDateTime(iso) ?? iso;
}

const styles = StyleSheet.create({
  actions: { flexDirection: "row", gap: 8, marginTop: 4 },
  action: { flex: 1 },
});
