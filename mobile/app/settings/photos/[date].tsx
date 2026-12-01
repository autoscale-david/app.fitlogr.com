import { useCallback, useRef, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import type { PhotoErrorReportRequest } from "@fitlogr/shared";
import { MealPhoto } from "../../../components/MealPhoto";
import { ReportErrorSheet } from "../../../components/ReportErrorSheet";
import { DetailScreen, ui } from "../../../components/settingsUi";
import { api, ApiError, OfflineError } from "../../../services/api";
import { copyText } from "../../../services/copyText";
import { uploadDayForDebugging, uploadEventForDebugging } from "../../../services/debugCase";
import {
  eventPhotoUrls,
  formatDebugDayCounts,
  formatReportSummary,
  formatStoredError,
  linkedWorkoutForEvent,
  sameStoredError,
  type EventDebugInput,
} from "../../../services/debugCopy";
import { performResetAndRebuild, rebuildSummary } from "../../../services/debugRebuild";
import { finishDebugUpload, uploadFailureMessage } from "../../../services/debugUpload";
import { dayHealth, listAuditEntries, type AuditEntry, type DayHealth, type DayWorkout } from "../../../services/engine/auditQuery";
import { debugLog } from "../../../services/engine/debugLog";
import { copyMealThumb } from "../../../services/engine/thumbs";
import { openFitlogrDatabase } from "../../../services/db";
import { formatLocalDateTime, localDateISO } from "../../../services/dates";
import { prepareLibraryPhoto } from "../../../services/photos/library";
import { importPreparedPhoto } from "../../../services/photos/upload";
import { listPhotoErrorReports, savePhotoErrorReport, type PhotoErrorReport } from "../../../services/photos/errorReports";
import { queuePhotoUnexclude } from "../../../services/sync";
import { clearLocalPhotoExclusion } from "../../../services/photos/unexclude";
import { useStore } from "../../../services/store";

export default function PhotoDayScreen() {
  const params = useLocalSearchParams<{ date: string }>();
  const date = typeof params.date === "string" ? params.date : "";
  const store = useStore();
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [health, setHealth] = useState<DayHealth | null>(null);
  const [reports, setReports] = useState<PhotoErrorReport[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [rowNotes, setRowNotes] = useState<Record<string, string>>({});
  const [confirmations, setConfirmations] = useState<Record<string, string>>({});
  const [reportFor, setReportFor] = useState<AuditEntry | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [busyLabel, setBusyLabel] = useState("Uploading...");
  const [uploadNotes, setUploadNotes] = useState<Record<string, string>>({});
  const [uploadErrors, setUploadErrors] = useState<Record<string, string>>({});
  const uploading = useRef(false);

  const load = useCallback(async () => {
    if (!date) {
      setReady(true);
      return;
    }
    setLoadError(null);
    try {
      const db = await openFitlogrDatabase();
      const [nextRows, nextHealth, nextReports] = await Promise.all([
        listAuditEntries(db, date, "all"),
        dayHealth(db, date),
        listPhotoErrorReports(db, date),
      ]);
      setRows(nextRows);
      setHealth(nextHealth);
      setReports(nextReports);
    } catch (error) {
      setLoadError(error instanceof Error ? error.message : "Could not read this day.");
    } finally {
      setReady(true);
    }
  }, [date]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const counts = dayCounts(rows, health);
  const events = rows.map((row) => eventInput(row, health, reports));

  async function uploadScope(key: string, run: (onProgress: (label: string) => void) => Promise<string>) {
    if (uploading.current) return;
    uploading.current = true;
    setBusyKey(key);
    setBusyLabel("Uploading...");
    setUploadNotes((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    setUploadErrors((prev) => {
      const next = { ...prev };
      delete next[key];
      return next;
    });
    try {
      const reference = await run((label) => setBusyLabel(label));
      setUploadNotes((prev) => ({ ...prev, [key]: finishDebugUpload(reference, copyText) }));
    } catch (error) {
      setUploadErrors((prev) => ({ ...prev, [key]: uploadFailureMessage(error) }));
    } finally {
      uploading.current = false;
      setBusyKey(null);
    }
  }

  async function analyzeRow(row: AuditEntry) {
    if (analyzingId) return;
    setAnalyzingId(row.id);
    setRowNotes((prev) => ({ ...prev, [row.id]: "Analyzing photo…" }));
    try {
      const db = await openFitlogrDatabase();
      if (row.aiState === "excluded") await releaseExclusion(row);
      const prepared = await prepareLibraryPhoto(row.id);
      const result = await importPreparedPhoto(db, prepared, {
        capturedAt: row.capturedAt ?? new Date().toISOString(),
        localDate: row.captureDate || date || localDateISO(),
        source: "device_library",
        assetId: row.id,
        forceMeal: true,
        onDeviceVerdict: row.verdict ?? undefined,
        onDeviceLabels: row.labels,
      });
      const nowIso = new Date().toISOString();
      const nextState =
        result.kind === "meal"
          ? "meal"
          : result.classification === "workout"
            ? "workout"
            : result.kind === "not_meal"
              ? "ignore"
              : result.kind === "duplicate"
                ? row.aiState === "meal"
                  ? "meal"
                  : "duplicate"
                : result.kind === "skipped"
                  ? "excluded"
                  : result.kind === "offline" || result.kind === "error"
                    ? "error"
                    : row.aiState;
      const thumb = result.kind === "meal" && result.mealId ? await copyMealThumb(prepared.uri, result.mealId, result.thumbVariant) : null;
      await db.runAsync(
        `UPDATE local_media_assets
         SET scan_status = ?,
             ai_classification = COALESCE(?, ai_classification),
             ai_confidence = COALESCE(?, ai_confidence),
             ai_estimate_json = COALESCE(?, ai_estimate_json),
             ai_at = ?,
             remote_photo_id = COALESCE(?, remote_photo_id),
             meal_id = COALESCE(?, meal_id),
             thumb_uri = COALESCE(?, thumb_uri),
             last_error = ?,
             updated_at = ?
         WHERE local_asset_id = ?`,
        nextState,
        result.classification ?? null,
        result.confidence ?? null,
        result.estimate ? JSON.stringify(result.estimate) : null,
        nowIso,
        result.remotePhotoId ?? null,
        result.mealId ?? null,
        thumb,
        result.kind === "error" || result.kind === "offline" ? result.message : null,
        nowIso,
        row.id,
      );
      await debugLog(db, {
        area: "photo",
        message: `Analyze Now finished for ${row.captureDate}: ${result.message}`,
        detail: { assetId: row.id, kind: result.kind, mealId: result.mealId ?? null, kcal: result.kcal ?? null },
      });
      setRowNotes((prev) => ({ ...prev, [row.id]: result.message }));
      store.notifyChange();
      await load();
      if (result.kind === "meal" || result.kind === "duplicate") void store.sync(true, false);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Could not analyze this photo.";
      setRowNotes((prev) => ({ ...prev, [row.id]: message }));
    } finally {
      setAnalyzingId(null);
    }
  }

  async function releaseExclusion(row: AuditEntry): Promise<void> {
    const db = await openFitlogrDatabase();
    const remoteId = await clearLocalPhotoExclusion(db, row.id);
    const photoId = remoteId ?? row.remotePhotoId;
    if (!photoId) return;
    try {
      await api.send("DELETE", `/photos/${photoId}/exclude`);
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return;
      if (error instanceof OfflineError) {
        await queuePhotoUnexclude(db, photoId);
        return;
      }
      throw error;
    }
  }

  function confirmRebuild() {
    if (!date || busyKey) return;
    Alert.alert(
      "Reset and Rebuild",
      "This removes meals, workouts, and photo results for this day on this phone and on fitlogr, then scans the photos and Apple Health again.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Reset and Rebuild", style: "destructive", onPress: () => void runRebuild() },
      ],
    );
  }

  async function runRebuild() {
    if (!date || uploading.current) return;
    uploading.current = true;
    setBusyKey("rebuild");
    setUploadErrors((prev) => ({ ...prev, rebuild: "" }));
    setUploadNotes((prev) => ({ ...prev, rebuild: "" }));
    try {
      const result = await performResetAndRebuild(date, (phase) => {
        setBusyLabel(phase === "resetting" ? "Resetting this day..." : phase === "rescanning" ? "Rescanning photos and workouts..." : "Done");
      });
      setUploadNotes((prev) => ({ ...prev, rebuild: rebuildSummary(result) }));
      store.notifyChange();
      await load();
    } catch (error) {
      setUploadErrors((prev) => ({
        ...prev,
        rebuild: error instanceof Error ? error.message : "Could not reset this day.",
      }));
    } finally {
      uploading.current = false;
      setBusyKey(null);
      setBusyLabel("Uploading...");
    }
  }

  async function unexcludeRow(row: AuditEntry) {
    if (analyzingId) return;
    try {
      await releaseExclusion(row);
      setRowNotes((prev) => ({ ...prev, [row.id]: "This photo can be analyzed again." }));
      store.notifyChange();
      await load();
    } catch (error) {
      setRowNotes((prev) => ({ ...prev, [row.id]: error instanceof Error ? error.message : "Could not update photo." }));
    }
  }

  async function markNotMeal(row: AuditEntry) {
    try {
      if (row.remotePhotoId) await api.send("POST", `/photos/${row.remotePhotoId}/exclude`, { reason: "not_meal" });
      if (row.mealId) await store.deleteMeal(row.mealId, false, row.remotePhotoId);
      const db = await openFitlogrDatabase();
      await db.runAsync(
        `UPDATE local_media_assets SET scan_status = 'excluded', meal_id = NULL, updated_at = ? WHERE local_asset_id = ?`,
        new Date().toISOString(),
        row.id,
      );
      store.notifyChange();
      await load();
    } catch (error) {
      setRowNotes((prev) => ({ ...prev, [row.id]: error instanceof Error ? error.message : "Could not update photo." }));
    }
  }

  return (
    <DetailScreen title={date || "Debug Log"} onReload={load}>
      <Pressable
        style={ui.primary}
        disabled={busyKey !== null}
        onPress={() => void uploadScope("day", (onProgress) => uploadDayForDebugging(date, onProgress))}
        accessibilityRole="button"
        accessibilityLabel="Upload For Debugging"
      >
        <Text style={ui.primaryText}>{busyKey === "day" ? busyLabel : "Upload For Debugging"}</Text>
      </Pressable>
      <Pressable
        style={ui.danger}
        disabled={busyKey !== null || !date}
        onPress={confirmRebuild}
        accessibilityRole="button"
        accessibilityLabel="Reset and Rebuild"
      >
        <Text style={ui.dangerText}>{busyKey === "rebuild" ? busyLabel : "Reset and Rebuild"}</Text>
      </Pressable>
      {uploadNotes.day ? <Text style={ui.body}>{uploadNotes.day}</Text> : null}
      {uploadNotes.rebuild ? <Text style={ui.body}>{uploadNotes.rebuild}</Text> : null}
      {uploadErrors.day ? <Text style={ui.error}>{uploadErrors.day}</Text> : null}
      {uploadErrors.rebuild ? <Text style={ui.error}>{uploadErrors.rebuild}</Text> : null}
      {loadError ? <Text style={ui.error}>{loadError}</Text> : null}
      <View style={ui.card}>
        <Text style={ui.cardTitle}>{formatDebugDayCounts(counts)}</Text>
        {health ? <HealthLines health={health} /> : null}
      </View>
      {ready && rows.length === 0 ? <Text style={ui.body}>No photos for this day.</Text> : null}
      {events.map((input) => {
        const row = input.row;
        const busy = analyzingId === row.id;
        const errorText = formatStoredError(row.error);
        const note = rowNotes[row.id];
        const showNote = Boolean(note) && !sameStoredError(note, row.error);
        const latest = input.reports?.[0] ?? null;
        const meal = health?.meals.find((item) => item.id === row.mealId) ?? null;
        return (
          <View key={row.id} style={ui.card}>
            <MealPhoto
              photoId={row.remotePhotoId}
              mealId={row.mealId}
              assetId={row.id}
              photoUrls={eventPhotoUrls(row)}
              localDate={row.captureDate || date}
              eatenAt={row.capturedAt}
              size={280}
              height={180}
              radius={12}
              detailed
            />
            <Text style={[ui.cardTitle, styles.section]}>Details</Text>
            <Text style={ui.body}>{clock(row.capturedAt)}</Text>
            <Text style={ui.body}>
              {row.verdict ?? "unchecked"}
              {row.labels.length ? ` · ${row.labels.map((label) => `${label.id} ${Math.round(label.confidence * 100)}%`).join(" · ")}` : " · No labels"}
            </Text>
            <Text style={ui.meta}>Status: {aiLine(row)}</Text>
            {meal ? (
              <Pressable onPress={() => router.push({ pathname: "/meal/[id]", params: { id: meal.id } })} accessibilityRole="button">
                <Text style={ui.body}>
                  Linked meal: {clock(meal.eatenAt)} {meal.name} · {Math.round(meal.kcal)} kcal
                </Text>
              </Pressable>
            ) : (
              <Text style={ui.body}>Linked meal: {row.mealId ? (row.estimate?.name ?? "Meal") : "None"}</Text>
            )}
            <Text style={ui.body}>Linked workout: {workoutLabel(row, input.workout ?? null)}</Text>
            <Text style={ui.meta}>
              Classified {formatLocalDateTime(row.classifiedAt) ?? "—"} · Analyzed {formatLocalDateTime(row.aiAt) ?? "—"}
            </Text>
            <Text style={[ui.cardTitle, styles.section]}>Analysis</Text>
            {analysisLines(row).map((line, index) => (
              <Text key={`${row.id}-analysis-${index}`} style={ui.body}>
                {line}
              </Text>
            ))}
            {showNote ? <Text style={ui.body}>{note}</Text> : null}
            <Text style={[ui.cardTitle, styles.section]}>Errors</Text>
            <Text style={errorText ? ui.error : ui.body}>{errorText ?? "None"}</Text>
            {latest ? (
              <>
                <Text style={[ui.cardTitle, styles.section]}>Reported Error</Text>
                <Text style={ui.body}>{formatReportSummary(latest)}</Text>
              </>
            ) : null}
            {confirmations[row.id] ? <Text style={ui.body}>{confirmations[row.id]}</Text> : null}
            <Pressable
              style={ui.primary}
              disabled={analyzingId !== null}
              onPress={() => void analyzeRow(row)}
              accessibilityRole="button"
            >
              {busy ? <ActivityIndicator color="#062214" /> : <Text style={ui.primaryText}>Analyze Now</Text>}
            </Pressable>
            <Pressable style={ui.secondary} onPress={() => setReportFor(row)} accessibilityRole="button">
              <Text style={ui.secondaryText}>Report Error</Text>
            </Pressable>
            {uploadNotes[row.id] ? <Text style={ui.body}>{uploadNotes[row.id]}</Text> : null}
            {uploadErrors[row.id] ? <Text style={ui.error}>{uploadErrors[row.id]}</Text> : null}
            <Pressable
              style={ui.secondary}
              disabled={busyKey !== null}
              onPress={() => void uploadScope(row.id, (onProgress) => uploadEventForDebugging(date, row.id, onProgress))}
              accessibilityRole="button"
              accessibilityLabel="Upload For Debugging"
            >
              <Text style={ui.secondaryText}>{busyKey === row.id ? busyLabel : "Upload For Debugging"}</Text>
            </Pressable>
            {row.aiState === "excluded" ? (
              <Pressable style={ui.secondary} disabled={analyzingId !== null} onPress={() => void unexcludeRow(row)} accessibilityRole="button">
                <Text style={ui.secondaryText}>Un-Exclude</Text>
              </Pressable>
            ) : (
              <Pressable style={ui.secondary} disabled={analyzingId !== null} onPress={() => void markNotMeal(row)} accessibilityRole="button">
                <Text style={ui.secondaryText}>Not a meal</Text>
              </Pressable>
            )}
          </View>
        );
      })}
      <ReportErrorSheet
        visible={reportFor != null}
        onClose={() => setReportFor(null)}
        onSubmit={async (draft) => {
          if (!reportFor) return;
          const db = await openFitlogrDatabase();
          const saved = await savePhotoErrorReport(
            db,
            {
              localAssetId: reportFor.id,
              remotePhotoId: reportFor.remotePhotoId,
              captureDate: (reportFor.captureDate || date).slice(0, 10),
              ...draft,
            },
            { send: (body: PhotoErrorReportRequest) => api.send("POST", "/photos/error-reports", body) },
          );
          setConfirmations((prev) => ({ ...prev, [reportFor.id]: "Report saved." }));
          setReports((prev) => [saved, ...prev.filter((item) => item.id !== saved.id)]);
          setReportFor(null);
          await load();
        }}
      />
    </DetailScreen>
  );
}

function eventInput(row: AuditEntry, health: DayHealth | null, reports: readonly PhotoErrorReport[]): EventDebugInput {
  const meal = health?.meals.find((item) => item.id === row.mealId) ?? null;
  return {
    row,
    mealName: meal?.name ?? row.estimate?.name ?? null,
    workout: linkedWorkoutForEvent(row.capturedAt, health?.workouts ?? []),
    reports: reports
      .filter((report) => report.localAssetId === row.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  };
}

function dayCounts(rows: readonly AuditEntry[], health: DayHealth | null): { photos: number; meals: number; workouts: number } {
  const photoWorkouts = rows.filter((row) => row.aiState === "workout" || row.classification === "workout").length;
  return {
    photos: rows.length,
    meals: health?.meals.length ?? 0,
    workouts: Math.max(health?.workouts.length ?? 0, photoWorkouts),
  };
}

function HealthLines({ health }: { health: DayHealth }) {
  const bits = [
    health.steps != null ? `${Math.round(health.steps).toLocaleString()} steps` : null,
    health.activeKcal != null ? `${Math.round(health.activeKcal)} kcal burned` : null,
    health.avgHr != null ? `${Math.round(health.avgHr)} bpm` : null,
    health.weightKg != null ? `${health.weightKg.toFixed(1)} kg` : null,
  ].filter(Boolean);
  return (
    <View>
      {bits.length ? <Text style={ui.meta}>{bits.join(" · ")}</Text> : null}
      {health.meals.map((meal) => (
        <Pressable key={meal.id} onPress={() => router.push({ pathname: "/meal/[id]", params: { id: meal.id } })}>
          <Text style={ui.body}>
            {clock(meal.eatenAt)} {meal.name} · {Math.round(meal.kcal)} kcal
          </Text>
        </Pressable>
      ))}
      {health.workouts.map((workout) => (
        <Text key={workout.id} style={ui.body}>
          {clock(workout.startTime)} {workout.name} · {Math.round(workout.kcal)} kcal · {workout.minutes} min
        </Text>
      ))}
      {health.meals.length === 0 && health.workouts.length === 0 && bits.length === 0 ? (
        <Text style={ui.body}>No meals or workouts on this day.</Text>
      ) : null}
    </View>
  );
}

function workoutLabel(row: AuditEntry, workout: DayWorkout | null): string {
  if (workout) return `${clock(workout.startTime)} ${workout.name} · ${Math.round(workout.kcal)} kcal · ${workout.minutes} min`;
  if (row.aiState === "workout" || row.classification === "workout") return "Workout photo";
  return "None";
}

function analysisLines(row: AuditEntry): string[] {
  const estimate = row.estimate;
  const workout = row.aiState === "workout" || row.classification === "workout" || estimate?.kind === "workout";
  if (!estimate && !row.classification) return ["No analysis yet."];
  const lines: string[] = [];
  const name = estimate?.name?.trim();
  const kcal = typeof estimate?.kcal === "number" ? Math.round(estimate.kcal) : null;
  if (workout) {
    lines.push(kcal != null ? `${name || "Workout"} · ${kcal} kcal burned` : name || "Workout");
  } else if (name || kcal != null) {
    lines.push([name, kcal != null ? `${kcal} kcal` : null].filter(Boolean).join(" · "));
  } else {
    lines.push(aiLine(row));
  }
  const macros = formatMacros(estimate);
  if (macros && !workout) lines.push(macros);
  if (estimate?.items?.length) lines.push(estimate.items.map((item) => `${item.name} ${Math.round(item.kcal)} kcal`).join(" · "));
  if (estimate?.reason) lines.push(estimate.reason);
  return lines;
}

export function aiLine(row: Pick<AuditEntry, "aiState" | "classification" | "mealId">): string {
  if (row.aiState === "duplicate") return "skipped (duplicate)";
  if (row.aiState === "excluded") return "excluded";
  if (row.aiState === "not_sent") return "not sent";
  if (row.aiState === "meal" || row.classification === "meal") return "meal";
  if (row.aiState === "workout" || row.classification === "workout") return "workout";
  if (row.aiState === "ignore" || row.classification === "ignore") return "not a meal";
  return row.aiState;
}

function formatMacros(estimate: AuditEntry["estimate"]): string | null {
  if (!estimate) return null;
  const parts: string[] = [];
  if (typeof estimate.protein_g === "number") parts.push(`P ${Math.round(estimate.protein_g)}g`);
  if (typeof estimate.carbs_g === "number") parts.push(`C ${Math.round(estimate.carbs_g)}g`);
  if (typeof estimate.fat_g === "number") parts.push(`F ${Math.round(estimate.fat_g)}g`);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function clock(iso: string | null): string {
  if (!iso) return "Unknown time";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Unknown time";
  return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

const styles = StyleSheet.create({
  section: { marginTop: 10 },
});
