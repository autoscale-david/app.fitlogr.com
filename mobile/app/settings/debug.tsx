import { useCallback, useEffect, useRef, useState } from "react";
import { Pressable, Text } from "react-native";
import { router } from "expo-router";
import { DetailScreen, ui } from "../../components/settingsUi";
import { copyText } from "../../services/copyText";
import { uploadGlobalForDebugging } from "../../services/debugCase";
import { formatDebugDayCounts, isDebugLogDay } from "../../services/debugCopy";
import { finishDebugUpload, uploadFailureMessage } from "../../services/debugUpload";
import { listAuditDays, type AuditDay } from "../../services/engine/auditQuery";
import { subscribeDebugLog } from "../../services/engine/debugLog";
import { subscribeEngine } from "../../services/engine/runPass";
import { openFitlogrDatabase } from "../../services/db";

export default function DebugLogScreen() {
  const [days, setDays] = useState<AuditDay[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const uploading = useRef(false);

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
    try {
      const next = await listAuditDays(db);
      setDays(next.filter(isDebugLogDay));
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not read the log.");
    } finally {
      setReady(true);
    }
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

  async function uploadReport() {
    if (uploading.current) return;
    uploading.current = true;
    setNote(null);
    setUploadError(null);
    setBusyLabel("Uploading...");
    try {
      const reference = await uploadGlobalForDebugging((label) => setBusyLabel(label));
      setNote(finishDebugUpload(reference, copyText));
    } catch (error) {
      setUploadError(uploadFailureMessage(error));
    } finally {
      uploading.current = false;
      setBusyLabel(null);
    }
  }

  return (
    <DetailScreen title="Debug Log" onReload={load}>
      <Pressable
        style={ui.primary}
        disabled={busyLabel !== null}
        onPress={() => void uploadReport()}
        accessibilityRole="button"
        accessibilityLabel="Upload For Debugging"
      >
        <Text style={ui.primaryText}>{busyLabel ?? "Upload For Debugging"}</Text>
      </Pressable>
      {note ? <Text style={ui.body}>{note}</Text> : null}
      {uploadError ? <Text style={ui.error}>{uploadError}</Text> : null}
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
