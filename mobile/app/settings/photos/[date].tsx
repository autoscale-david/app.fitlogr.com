import { useCallback, useState } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { Image } from "expo-image";
import { router, useFocusEffect, useLocalSearchParams } from "expo-router";
import { DetailScreen, ui } from "../../../components/settingsUi";
import { dayHealth, listAuditEntries, type AuditEntry, type AuditFilter, type DayHealth } from "../../../services/engine/auditQuery";
import { debugLog } from "../../../services/engine/debugLog";
import { copyMealThumb } from "../../../services/engine/thumbs";
import { openFitlogrDatabase } from "../../../services/db";
import { formatLocalDateTime, localDateISO } from "../../../services/dates";
import { prepareLibraryPhoto } from "../../../services/photos/library";
import { importPreparedPhoto } from "../../../services/photos/upload";
import { ApiError, OfflineError, api } from "../../../services/api";
import { queuePhotoUnexclude } from "../../../services/sync";
import { clearLocalPhotoExclusion } from "../../../services/photos/unexclude";
import { useStore } from "../../../services/store";
import { colors } from "../../../theme";

const FILTERS: { id: AuditFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "sent", label: "Sent to AI" },
  { id: "meals", label: "Meals" },
  { id: "kept", label: "Kept on phone" },
];

export default function PhotoDayScreen() {
  const params = useLocalSearchParams<{ date: string }>();
  const date = params.date;
  const store = useStore();
  const [filter, setFilter] = useState<AuditFilter>("all");
  const [rows, setRows] = useState<AuditEntry[]>([]);
  const [health, setHealth] = useState<DayHealth | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [analyzingId, setAnalyzingId] = useState<string | null>(null);
  const [rowNotes, setRowNotes] = useState<Record<string, string>>({});

  const load = useCallback(async () => {
    if (!date) return;
    const db = await openFitlogrDatabase();
    setRows(await listAuditEntries(db, date, filter));
    setHealth(await dayHealth(db, date));
  }, [date, filter]);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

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
        localDate: row.captureDate || localDateISO(),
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
      // Immediately notify the shared store so Today's Log tab updates right away, then refresh this screen and sync.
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
      setSelected(null);
      store.notifyChange();
      await load();
    } catch (error) {
      setRowNotes((prev) => ({ ...prev, [row.id]: error instanceof Error ? error.message : "Could not update photo." }));
    }
  }

  return (
    <DetailScreen title={date || "Daily Log"} onReload={load}>
      {health ? <HealthBlock health={health} /> : null}
      <Text style={[ui.cardTitle, { marginTop: 12 }]}>Photos</Text>
      <View style={styles.filters}>
        {FILTERS.map((item) => (
          <Pressable key={item.id} onPress={() => setFilter(item.id)} style={[styles.chip, filter === item.id && styles.chipOn]}>
            <Text style={styles.chipText}>{item.label}</Text>
          </Pressable>
        ))}
      </View>
      {rows.length === 0 ? <Text style={ui.body}>No photos for this filter.</Text> : null}
      {rows.map((row) => {
        const expanded = selected === row.id;
        const busy = analyzingId === row.id;
        const rowNote = rowNotes[row.id];
        const statusText = aiLine(row);
        const macros = formatMacros(row.estimate);
        return (
          <View key={row.id}>
            <Pressable
              style={styles.line}
              onPress={() => setSelected((current) => (current === row.id ? null : row.id))}
              accessibilityRole="button"
              accessibilityState={{ expanded }}
            >
              <PhotoThumb row={row} />
              <View style={{ flex: 1 }}>
                <Text style={ui.cardTitle}>{clock(row.capturedAt)}</Text>
                <Text style={ui.body}>
                  {row.verdict ?? "unchecked"}
                  {row.labels[0] ? ` · ${row.labels[0].id} ${Math.round(row.labels[0].confidence * 100)}%` : ""}
                </Text>
                <Text style={ui.meta}>
                  {statusText}
                  {row.estimate?.kcal !== undefined && row.aiState !== "duplicate" ? ` · ${Math.round(row.estimate.kcal)} kcal` : ""}
                  {row.aiState === "meal" && !row.mealId ? " · not on the log" : ""}
                </Text>
              </View>
              <Text style={ui.meta}>{expanded ? "▲" : "▼"}</Text>
            </Pressable>
            {expanded ? (
              <View style={[ui.card, styles.inlineDetail]}>
                <PhotoThumb row={row} large />
                <Text style={[ui.cardTitle, { marginTop: 8 }]}>
                  {row.estimate?.name
                    ? `${row.estimate.name}${row.estimate.kcal !== undefined ? ` · ${Math.round(row.estimate.kcal)} kcal` : ""}`
                    : statusText}
                </Text>
                {macros ? <Text style={ui.body}>{macros}</Text> : null}
                {row.estimate?.items?.length ? (
                  <Text style={ui.meta}>
                    {row.estimate.items.map((item) => `${item.name} ${Math.round(item.kcal)} kcal`).join(" · ")}
                  </Text>
                ) : null}
                {row.estimate?.reason ? <Text style={ui.body}>{row.estimate.reason}</Text> : null}
                <Text style={ui.meta}>
                  Status: {statusText}
                </Text>
                <Text style={ui.body}>
                  {row.labels.map((label) => `${label.id} ${Math.round(label.confidence * 100)}%`).join(" · ") || "No labels"}
                </Text>
                <Text style={ui.meta}>
                  Classified {formatLocalDateTime(row.classifiedAt) ?? "—"} · Analyzed {formatLocalDateTime(row.aiAt) ?? "—"}
                </Text>
                {row.error ? <Text style={ui.error}>{row.error}</Text> : null}
                {rowNote ? <Text style={ui.body}>{rowNote}</Text> : null}
                <Pressable
                  style={ui.primary}
                  disabled={analyzingId !== null}
                  onPress={() => void analyzeRow(row)}
                  accessibilityRole="button"
                >
                  {busy ? (
                    <ActivityIndicator color="#062214" />
                  ) : (
                    <Text style={ui.primaryText}>Analyze Now</Text>
                  )}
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
                {row.mealId ? (
                  <Pressable style={ui.secondary} onPress={() => router.push({ pathname: "/meal/[id]", params: { id: row.mealId! } })} accessibilityRole="button">
                    <Text style={ui.secondaryText}>Open Meal</Text>
                  </Pressable>
                ) : null}
              </View>
            ) : null}
          </View>
        );
      })}
    </DetailScreen>
  );
}

function HealthBlock({ health }: { health: DayHealth }) {
  const bits = [
    health.steps != null ? `${Math.round(health.steps).toLocaleString()} steps` : null,
    health.activeKcal != null ? `${Math.round(health.activeKcal)} kcal burned` : null,
    health.avgHr != null ? `${Math.round(health.avgHr)} bpm` : null,
    health.weightKg != null ? `${health.weightKg.toFixed(1)} kg` : null,
  ].filter(Boolean);
  return (
    <View style={ui.card}>
      <Text style={ui.cardTitle}>Health</Text>
      <Text style={ui.body}>{bits.length ? bits.join(" · ") : "No health totals for this day."}</Text>
      {health.workouts.map((workout) => (
        <Text key={workout.id} style={ui.meta}>
          {clock(workout.startTime)} {workout.name} · {Math.round(workout.kcal)} kcal · {workout.minutes} min
        </Text>
      ))}
      <Text style={[ui.cardTitle, { marginTop: 8 }]}>Meals on the Log</Text>
      {health.meals.length === 0 ? <Text style={ui.body}>No meal on this day.</Text> : null}
      {health.meals.map((meal) => (
        <Pressable key={meal.id} onPress={() => router.push({ pathname: "/meal/[id]", params: { id: meal.id } })}>
          <Text style={ui.body}>
            {clock(meal.eatenAt)} {meal.name} · {Math.round(meal.kcal)} kcal
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

function PhotoThumb({ row, large }: { row: AuditEntry; large?: boolean }) {
  // Rejected photos are shown from the library id only. fitlogr does not keep a copy of them.
  const uri = row.thumbUri || (row.id.startsWith("ph://") || row.id.startsWith("file:") ? row.id : null);
  const size = large ? 220 : 56;
  const [failed, setFailed] = useState(false);
  if (!uri || failed) {
    return (
      <View style={[styles.thumb, { width: size, height: size }]}>
        <Text style={styles.placeholder}>Photo</Text>
      </View>
    );
  }
  return (
    <Image
      source={{ uri }}
      style={{ width: size, height: size, borderRadius: 10, backgroundColor: "#222428" }}
      contentFit="cover"
      onError={() => setFailed(true)}
    />
  );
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
  filters: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 8 },
  chip: { backgroundColor: "#222428", borderRadius: 999, paddingHorizontal: 10, paddingVertical: 6 },
  chipOn: { backgroundColor: "#163524" },
  chipText: { color: colors.text, fontWeight: "700", fontSize: 13 },
  line: { flexDirection: "row", gap: 10, alignItems: "center", marginTop: 10 },
  inlineDetail: { marginTop: 6, marginBottom: 4 },
  thumb: { backgroundColor: "#222428", borderRadius: 10, alignItems: "center", justifyContent: "center" },
  placeholder: { color: colors.faint, fontSize: 11 },
});
