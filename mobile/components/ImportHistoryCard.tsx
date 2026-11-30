import { useCallback, useEffect, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { openFitlogrDatabase } from "../services/db";
import { summarizeHistoryWindow, type HistoryWindowCounts } from "../services/engine/auditQuery";
import { type HistoryProgress } from "../services/photos";
import { useStore } from "../services/store";
import { isExpoGo } from "../services/expoGo";
import { ui } from "./settingsUi";
import { colors } from "../theme";

const RANGES = [
  { label: "3 months", days: 90 },
  { label: "12 months", days: 365 },
] as const;

const NATIVE_IMPORT = "Importing Apple Health and scanning the whole photo library need the fitlogr iPhone app.";
const EMPTY_COUNTS: HistoryWindowCounts = { photos: 0, healthRecords: 0, meals: 0 };

export function ImportHistoryCard({ signedIn }: { signedIn: boolean }) {
  const store = useStore();
  const expoGo = isExpoGo();
  const [days, setDays] = useState<90 | 365>(90);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<HistoryProgress | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [counts, setCounts] = useState<HistoryWindowCounts>(EMPTY_COUNTS);

  const refreshCounts = useCallback(async (windowDays: number) => {
    try {
      const db = await openFitlogrDatabase();
      setCounts(await summarizeHistoryWindow(db, windowDays));
    } catch {
      // Keep the current counts if the local database is still opening.
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refreshCounts(days);
    }, [days, refreshCounts]),
  );

  useEffect(() => {
    void refreshCounts(days);
  }, [days, store.refreshToken, refreshCounts]);

  async function importRange(windowDays: 90 | 365) {
    setDays(windowDays);
    if (!signedIn || busy) return;
    const controller = new AbortController();
    setBusy(true);
    setNote(null);
    try {
      const notes: string[] = [];
      const photoResult = await store.scanHistory(windowDays, setProgress, controller.signal);
      if (photoResult.message) notes.push(photoResult.message);
      if (!expoGo) {
        try {
          const healthResult = await store.importHealthHistory(windowDays);
          if (healthResult.message) notes.push(healthResult.message);
        } catch (error) {
          notes.push(error instanceof Error ? error.message : "Apple Health import failed.");
        }
      }
      setNote(notes.length > 0 ? notes.join(" ") : null);
    } catch (error) {
      setNote(error instanceof Error ? error.message : "History import failed.");
    } finally {
      setBusy(false);
      setProgress(null);
      await refreshCounts(windowDays);
    }
  }

  return (
    <View style={ui.card}>
      <Text style={ui.cardTitle}>Import historical data</Text>
      {!signedIn ? (
        <>
          <Text style={ui.body}>Sign in with Google to import your history.</Text>
          <Pressable style={ui.primary} onPress={() => router.push("/settings/account")} accessibilityRole="button">
            <Text style={ui.primaryText}>Sign in</Text>
          </Pressable>
        </>
      ) : (
        <>
          <View style={styles.segment}>
            {RANGES.map((range) => (
              <Pressable
                key={range.days}
                style={[styles.preset, days === range.days && styles.presetOn]}
                disabled={busy}
                onPress={() => void importRange(range.days)}
                accessibilityRole="button"
                accessibilityLabel={range.label}
                accessibilityState={{ selected: days === range.days, disabled: busy }}
              >
                <Text style={[styles.presetText, days === range.days && styles.presetTextOn]}>{range.label}</Text>
              </Pressable>
            ))}
          </View>
          <Text style={ui.meta}>Apple Photos and Apple Health import on their own for this window.</Text>
          {progress && busy ? (
            <Text style={ui.body}>
              Scanned {progress.scanned}. Meals {progress.meals}. Skipped {progress.skipped}.
            </Text>
          ) : null}
          {expoGo ? <Text style={ui.meta}>{NATIVE_IMPORT}</Text> : null}
          {note ? <Text style={ui.body}>{note}</Text> : null}
          <Text style={ui.body}>
            Photos {counts.photos} · Health records {counts.healthRecords} · Meals {counts.meals}
          </Text>
        </>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  segment: { flexDirection: "row", gap: 6, marginTop: 8 },
  preset: { flex: 1, borderRadius: 10, paddingVertical: 7, alignItems: "center", backgroundColor: "#222428" },
  presetOn: { backgroundColor: "#163524" },
  presetText: { color: colors.muted, fontWeight: "700", fontSize: 13 },
  presetTextOn: { color: colors.green },
});
