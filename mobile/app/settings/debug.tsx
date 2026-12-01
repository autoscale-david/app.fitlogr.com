import { useCallback, useEffect, useRef, useState } from "react";
import { Alert, Pressable, Text } from "react-native";
import { router } from "expo-router";
import { DetailScreen, ui } from "../../components/settingsUi";
import { copyText } from "../../services/copyText";
import { uploadGlobalForDebugging } from "../../services/debugCase";
import { formatDebugDayCounts, isDebugLogDay } from "../../services/debugCopy";
import { performResetAndRebuild, rebuildSummary } from "../../services/debugRebuild";
import { finishDebugUpload, uploadFailureMessage } from "../../services/debugUpload";
import { localDateISO } from "../../services/dates";
import { listAuditDays, type AuditDay } from "../../services/engine/auditQuery";
import { subscribeDebugLog } from "../../services/engine/debugLog";
import { subscribeEngine } from "../../services/engine/runPass";
import { openFitlogrDatabase } from "../../services/db";
import { useStore } from "../../services/store";

export default function DebugLogScreen() {
  const store = useStore();
  const [days, setDays] = useState<AuditDay[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [busyLabel, setBusyLabel] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [rebuildLabel, setRebuildLabel] = useState<string | null>(null);
  const [rebuildNote, setRebuildNote] = useState<string | null>(null);
  const [rebuildError, setRebuildError] = useState<string | null>(null);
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

  const today = localDateISO();
  const showToday = days.some((day) => day.date === today);

  function confirmRebuildToday() {
    if (uploading.current || !showToday) return;
    Alert.alert(
      "Reset and Rebuild",
      "This removes meals, workouts, and photo results for today on this phone and on fitlogr, then scans the photos and Apple Health again.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Reset and Rebuild", style: "destructive", onPress: () => void rebuildToday() },
      ],
    );
  }

  async function rebuildToday() {
    if (uploading.current) return;
    uploading.current = true;
    setRebuildNote(null);
    setRebuildError(null);
    setRebuildLabel("Resetting this day...");
    try {
      const result = await performResetAndRebuild(today, (phase) => {
        setRebuildLabel(phase === "resetting" ? "Resetting this day..." : phase === "rescanning" ? "Rescanning photos and workouts..." : "Done");
      });
      setRebuildNote(rebuildSummary(result));
      store.notifyChange();
      await load();
    } catch (error) {
      setRebuildError(error instanceof Error ? error.message : "Could not reset this day.");
    } finally {
      uploading.current = false;
      setRebuildLabel(null);
    }
  }

  return (
    <DetailScreen title="Debug Log" onReload={load}>
      <Pressable
        style={ui.primary}
        disabled={busyLabel !== null || rebuildLabel !== null}
        onPress={() => void uploadReport()}
        accessibilityRole="button"
        accessibilityLabel="Upload For Debugging"
      >
        <Text style={ui.primaryText}>{busyLabel ?? "Upload For Debugging"}</Text>
      </Pressable>
      {showToday ? (
        <Pressable
          style={ui.danger}
          disabled={busyLabel !== null || rebuildLabel !== null}
          onPress={confirmRebuildToday}
          accessibilityRole="button"
          accessibilityLabel="Reset and Rebuild Today"
        >
          <Text style={ui.dangerText}>{rebuildLabel ?? "Reset and Rebuild Today"}</Text>
        </Pressable>
      ) : null}
      {note ? <Text style={ui.body}>{note}</Text> : null}
      {rebuildNote ? <Text style={ui.body}>{rebuildNote}</Text> : null}
      {uploadError ? <Text style={ui.error}>{uploadError}</Text> : null}
      {rebuildError ? <Text style={ui.error}>{rebuildError}</Text> : null}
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
