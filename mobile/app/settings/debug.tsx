import { useCallback, useState } from "react";
import { Pressable, Share, Text, View } from "react-native";
import { useFocusEffect } from "expo-router";
import { DetailScreen, ui } from "../../components/settingsUi";
import { collectRuntimeDiagnostics, type FullRuntimeDiagnostics } from "../../services/diagnostics";
import { listPasses, type PassLogEntry } from "../../services/engine/activity";
import { listDebug, type DebugEntry } from "../../services/engine/debugLog";
import { openFitlogrDatabase } from "../../services/db";

export default function DebugLogScreen() {
  const [entries, setEntries] = useState<DebugEntry[]>([]);
  const [passes, setPasses] = useState<PassLogEntry[]>([]);
  const [diag, setDiag] = useState<FullRuntimeDiagnostics | null>(null);
  const [area, setArea] = useState<string>("all");

  const load = useCallback(async () => {
    const db = await openFitlogrDatabase();
    const [nextEntries, nextPasses, nextDiag] = await Promise.all([
      listDebug(db),
      listPasses(db),
      collectRuntimeDiagnostics(),
    ]);
    setEntries(nextEntries);
    setPasses(nextPasses);
    setDiag(nextDiag);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const shown = area === "all" ? entries : entries.filter((entry) => entry.area === area);

  function shareReport() {
    const lines = [
      "fitlogr diagnostics",
      JSON.stringify(diag, null, 2),
      "",
      "Recent passes:",
      ...passes.slice(0, 15).map((p) => `${formatLocalStamp(p.ranAt)} ${p.reason} ${Math.round(p.durationMs / 1000)}s ${p.error ?? ""}`),
      "",
      "Recent debug entries:",
      ...entries.slice(0, 40).map((e) => `${formatLocalStamp(e.at)} [${e.area}] ${e.message}${e.detail ? ` ${e.detail}` : ""}`),
    ];
    void Share.share({ message: lines.join("\n") });
  }

  return (
    <DetailScreen title="Debug log">
      {diag ? (
        <View style={ui.card}>
          <Text style={ui.cardTitle}>Runtime & native modules</Text>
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
          <Pressable style={ui.secondary} onPress={shareReport} accessibilityRole="button">
            <Text style={ui.secondaryText}>Share diagnostics</Text>
          </Pressable>
        </View>
      ) : null}

      <Text style={ui.body}>Photo picks, scans, Apple Health syncs, and why a pass did or did not run. Newest first.</Text>
      <Text style={ui.meta}>
        {["all", "photo", "scan", "analysis", "health"].map((name) => (
          <Text key={name} onPress={() => setArea(name)} style={{ fontWeight: area === name ? "800" : "400" }}>
            {name}{"  "}
          </Text>
        ))}
      </Text>
      {shown.length === 0 ? <Text style={ui.body}>No debug entries yet.</Text> : null}
      {shown.map((entry, index) => (
        <Pressable key={`${entry.at}-${index}`} style={ui.card}>
          <Text style={ui.cardTitle}>
            {formatLocalStamp(entry.at)} · {entry.area}
          </Text>
          <Text style={ui.body}>{entry.message}</Text>
          {entry.detail ? <Text style={ui.meta}>{entry.detail}</Text> : null}
        </Pressable>
      ))}
      <Text style={[ui.cardTitle, { marginTop: 16 }]}>Passes</Text>
      {passes.length === 0 ? <Text style={ui.meta}>No passes recorded yet.</Text> : null}
      {passes.map((pass) => (
        <Text key={pass.ranAt} style={ui.meta}>
          {formatLocalStamp(pass.ranAt)} {pass.reason} · {Math.round(pass.durationMs / 1000)}s
          {pass.counts ? ` · ${pass.counts.checked} checked · ${pass.counts.meals} meals · ${pass.counts.waiting} waiting` : ""}
          {pass.error ? ` · ${pass.error}` : ""}
        </Text>
      ))}
    </DetailScreen>
  );
}

function formatLocalStamp(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso.slice(11, 19);
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");
  return `${month}-${day} ${hours}:${minutes}:${seconds}`;
}
