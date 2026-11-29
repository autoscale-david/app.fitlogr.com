import { useCallback, useState } from "react";
import { Pressable, Text } from "react-native";
import { useFocusEffect } from "expo-router";
import { DetailScreen, ui } from "../../components/settingsUi";
import { listPasses, type PassLogEntry } from "../../services/engine/activity";
import { listDebug, type DebugEntry } from "../../services/engine/debugLog";
import { openFitlogrDatabase } from "../../services/db";

export default function DebugLogScreen() {
  const [entries, setEntries] = useState<DebugEntry[]>([]);
  const [passes, setPasses] = useState<PassLogEntry[]>([]);
  const [area, setArea] = useState<string>("all");

  const load = useCallback(async () => {
    const db = await openFitlogrDatabase();
    setEntries(await listDebug(db));
    setPasses(await listPasses(db));
  }, []);

  useFocusEffect(
    useCallback(() => {
      void load();
    }, [load]),
  );

  const shown = area === "all" ? entries : entries.filter((entry) => entry.area === area);

  return (
    <DetailScreen title="Debug log">
      <Text style={ui.body}>Photo picks, scans, and why a photo did or did not become a meal. Newest first.</Text>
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
            {entry.at.slice(11, 19)} · {entry.area}
          </Text>
          <Text style={ui.body}>{entry.message}</Text>
          {entry.detail ? <Text style={ui.meta}>{entry.detail}</Text> : null}
        </Pressable>
      ))}
      <Text style={[ui.cardTitle, { marginTop: 16 }]}>Passes</Text>
      {passes.map((pass) => (
        <Text key={pass.ranAt} style={ui.meta}>
          {pass.ranAt.slice(11, 19)} {pass.reason} · {Math.round(pass.durationMs / 1000)}s
          {pass.counts ? ` · ${pass.counts.meals} meals · ${pass.counts.waiting} waiting` : ""}
          {pass.error ? ` · ${pass.error}` : ""}
        </Text>
      ))}
    </DetailScreen>
  );
}
