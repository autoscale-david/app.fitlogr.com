import { useCallback, useEffect, useState } from "react";
import { Pressable, Text } from "react-native";
import { router } from "expo-router";
import { DetailScreen, ui } from "../../components/settingsUi";
import { copyText } from "../../services/copyText";
import { buildGlobalDebugData, formatDebugDayCounts, formatDebugJson, isDebugLogDay } from "../../services/debugCopy";
import { collectRuntimeDiagnostics, readRuntimeDiagnostics, type FullRuntimeDiagnostics } from "../../services/diagnostics";
import { listPasses, type PassLogEntry } from "../../services/engine/activity";
import { listRecentPhotoErrorReports, type PhotoErrorReport } from "../../services/photos/errorReports";
import { listAuditDays, type AuditDay } from "../../services/engine/auditQuery";
import { listDebug, subscribeDebugLog, type DebugEntry } from "../../services/engine/debugLog";
import { subscribeEngine } from "../../services/engine/runPass";
import { openFitlogrDatabase } from "../../services/db";

export default function DebugLogScreen() {
  const [days, setDays] = useState<AuditDay[]>([]);
  const [entries, setEntries] = useState<DebugEntry[]>([]);
  const [passes, setPasses] = useState<PassLogEntry[]>([]);
  const [reports, setReports] = useState<PhotoErrorReport[]>([]);
  const [diag, setDiag] = useState<FullRuntimeDiagnostics | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    setLoadError(null);
    let db;
    try {
      db = await openFitlogrDatabase();
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not open local database.");
      setReady(true);
      return;
    }
    const loadDays = listAuditDays(db)
      .then((next) => setDays(next.filter(isDebugLogDay)))
      .catch((error: unknown) => {
        setLoadError((prev) => prev ?? (error instanceof Error ? error.message : "Could not read the log."));
      });
    const loadEntries = listDebug(db)
      .then((next) => setEntries(next))
      .catch(() => {
        // A debug-entry failure still leaves the day list on screen.
      });
    const loadPassRows = listPasses(db)
      .then((next) => setPasses(next))
      .catch(() => {
        // Pass history is only needed for the copied report.
      });
    const loadReports = listRecentPhotoErrorReports(db)
      .then((next) => setReports(next))
      .catch(() => {
        // Reports are included in the copy when the table can be read.
      });
    const loadDiag = collectRuntimeDiagnostics()
      .then((next) => setDiag(next))
      .catch(() => {
        setDiag({ ...readRuntimeDiagnostics(), photosPermission: "error", healthPermission: "error" });
      });
    await Promise.all([loadDays, loadEntries, loadPassRows, loadReports, loadDiag]);
    setReady(true);
  }, []);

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

  function copyReport() {
    const text = formatDebugJson(
      buildGlobalDebugData({
        exportedAt: new Date().toISOString(),
        diagnostics: diag ?? readRuntimeDiagnostics(),
        days,
        passes,
        entries,
        reports,
      }),
    );
    if (copyText(text)) {
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    }
  }

  return (
    <DetailScreen title="Debug Log" onReload={load}>
      <Pressable style={ui.primary} onPress={copyReport} accessibilityRole="button" accessibilityLabel="Copy Debug Data">
        <Text style={ui.primaryText}>{copied ? "Copied" : "Copy Debug Data"}</Text>
      </Pressable>
      {loadError ? <Text style={ui.error}>{loadError}</Text> : null}
      {ready && days.length === 0 ? <Text style={ui.body}>No photos, meals, or workouts yet.</Text> : null}
      {days.map((day) => (
        <Pressable
          key={day.date}
          style={ui.card}
          onPress={() => router.push({ pathname: "/settings/photos/[date]", params: { date: day.date } })}
          accessibilityRole="button"
          accessibilityLabel={`${day.date}, ${formatDebugDayCounts(day)}`}
        >
          <Text style={ui.cardTitle}>{day.date}</Text>
          <Text style={ui.body}>{formatDebugDayCounts(day)}</Text>
        </Pressable>
      ))}
    </DetailScreen>
  );
}
