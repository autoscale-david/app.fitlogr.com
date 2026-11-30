import { useEffect, useState } from "react";
import { Alert, Image, Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { router } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { caloriePlanSummary } from "@fitlogr/shared";
import { formatSyncedAt, SessionExpiredBanner } from "../../components/AccountBanners";
import { Segmented } from "../../components/planControls";
import { initials, SummaryRow, ui } from "../../components/settingsUi";
import { useScreenRefresh } from "../../hooks/useScreenRefresh";
import { localDateISO } from "../../services/dates";
import { describeLockScreenSummary, setLockScreenSummaryEnabled } from "../../services/lockScreenRuntime";
import { AuthCancelled, useStore } from "../../services/store";
import { useGoalsDraft } from "../../services/useGoalsDraft";
import { colors } from "../../theme";

const APP_VERSION_LABEL = "fitlogr v1.12";
const UNIT_OPTIONS = [
  { value: "imperial" as const, label: "Imperial" },
  { value: "metric" as const, label: "Metric" },
];

export default function SettingsScreen() {
  const insets = useSafeAreaInsets();
  const store = useStore();
  const [draft, save] = useGoalsDraft();
  const [reconnecting, setReconnecting] = useState(false);
  const { refreshControl } = useScreenRefresh();

  if (!draft) {
    return <View style={styles.screen} />;
  }

  const account = store.account;
  const plan = caloriePlanSummary(draft.plan, localDateISO());

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={{ paddingTop: insets.top + 8, paddingHorizontal: 12, paddingBottom: 24, flexGrow: 1 }}
      keyboardShouldPersistTaps="handled"
      refreshControl={refreshControl}
    >
      <Text style={styles.title}>Settings</Text>

      <SessionExpiredBanner
        visible={store.sessionExpired}
        busy={reconnecting}
        onSignIn={() => {
          setReconnecting(true);
          store
            .signIn()
            .catch((error: unknown) => {
              if (error instanceof AuthCancelled) return;
              Alert.alert("Sign in", error instanceof Error ? error.message : "Sign-in failed");
            })
            .finally(() => setReconnecting(false));
        }}
      />

      <View style={[ui.card, styles.list]}>
        <SummaryRow
          first
          title={account ? account.displayName || "Google account" : "Account"}
          lines={account ? [account.email] : ["Not signed in · Connect Google to sync"]}
          leading={<Avatar name={account?.displayName || account?.email || null} />}
          onPress={() => router.push("/settings/account")}
        />
        <SummaryRow title="My Data" lines={dataSummary(store)} onPress={() => router.push("/settings/data")} />
        <SummaryRow title="Calorie Plan" lines={[plan.title, plan.today]} onPress={() => router.push("/settings/plan")} />
      </View>

      <View style={[ui.card, styles.unitsRow]}>
        <Text style={ui.cardTitle}>Units</Text>
        <Segmented
          options={UNIT_OPTIONS}
          value={draft.unitSystem}
          onChange={(unitSystem) => save({ ...draft, unitSystem })}
          style={styles.unitsSegment}
        />
      </View>

      <AlertToggles />
      <LockScreenSummaryToggle />

      <View style={ui.card}>
        <Text style={ui.cardTitle}>Daily targets</Text>
        <NumberField label="Protein (g)" value={draft.proteinTarget} onChange={(proteinTarget) => save({ ...draft, proteinTarget })} />
        <NumberField label="Carbs (g)" value={draft.carbsTarget} onChange={(carbsTarget) => save({ ...draft, carbsTarget })} />
        <NumberField label="Fat (g)" value={draft.fatTarget} onChange={(fatTarget) => save({ ...draft, fatTarget })} />
      </View>

      <View style={styles.footer}>
        <Image source={require("../../assets/logo.png")} style={styles.logo} resizeMode="contain" accessibilityLabel="fitlogr" />
        <Text style={styles.copyright}>{`(C) ${new Date().getFullYear()} - ${APP_VERSION_LABEL}`}</Text>
      </View>
    </ScrollView>
  );
}

function LockScreenSummaryToggle() {
  const store = useStore();
  const [enabled, setEnabled] = useState(false);
  const [detail, setDetail] = useState("Shows today's calories on the Lock Screen.");
  useEffect(() => {
    let cancelled = false;
    void describeLockScreenSummary().then((report) => {
      if (cancelled) return;
      setEnabled(report.enabled);
      setDetail(report.message);
    });
    return () => {
      cancelled = true;
    };
  }, [store.refreshToken]);
  return (
    <View style={ui.card}>
      <View style={styles.lockRow}>
        <Text style={ui.cardTitle}>Lock Screen Summary</Text>
        <Switch
          value={enabled}
          onValueChange={(next) => {
            setEnabled(next);
            void setLockScreenSummaryEnabled(next).then((report) => {
              setEnabled(report.enabled);
              setDetail(report.message);
            });
          }}
          trackColor={{ true: colors.green, false: "#3A3E44" }}
          accessibilityLabel="Lock Screen Summary"
        />
      </View>
      <Text style={ui.body}>{detail}</Text>
    </View>
  );
}

function AlertToggles() {
  const store = useStore();
  const [meals, setMeals] = useState(true);
  const [usedUp, setUsedUp] = useState(true);
  useEffect(() => {
    void store.readLocal("notify_meals").then((value) => setMeals(value !== "0"));
    void store.readLocal("notify_used_up").then((value) => setUsedUp(value !== "0"));
  }, [store]);
  function toggle(key: "notify_meals" | "notify_used_up", current: boolean, set: (value: boolean) => void) {
    const next = !current;
    set(next);
    void store.writeLocal(key, next ? "1" : "0");
  }
  return (
    <View style={ui.card}>
      <Text style={ui.cardTitle}>Alerts</Text>
      <Pressable onPress={() => toggle("notify_meals", meals, setMeals)} accessibilityRole="button">
        <Text style={ui.body}>{meals ? "Meal logged alerts are on" : "Meal logged alerts are off"}</Text>
      </Pressable>
      <Pressable onPress={() => toggle("notify_used_up", usedUp, setUsedUp)} accessibilityRole="button">
        <Text style={ui.body}>{usedUp ? "Calories-used-up alert is on" : "Calories-used-up alert is off"}</Text>
      </Pressable>
    </View>
  );
}

function dataSummary(store: ReturnType<typeof useStore>): string[] {
  const imports = "Setup · Import · Export";
  if (store.mode !== "account") return ["Sample preview · sign in to sync", imports];
  if (store.syncError) return ["Sync needs attention · tap to retry", imports];
  if (store.syncing) return ["Syncing now", imports];
  if (store.pending > 0) return [`${store.pending} change${store.pending === 1 ? "" : "s"} waiting to sync`, imports];
  return [store.lastSyncedAt ? `Synced ${formatSyncedAt(store.lastSyncedAt)} · nothing waiting` : "Not synced yet", imports];
}

function Avatar({ name }: { name: string | null }) {
  return (
    <View style={styles.avatar}>
      <Text style={styles.avatarText}>{initials(name)}</Text>
    </View>
  );
}

function NumberField({ label, value, onChange }: { label: string; value: number; onChange: (value: number) => void }) {
  const [text, setText] = useState(String(value));
  useEffect(() => setText(String(value)), [value]);
  return (
    <View style={ui.inlineRow}>
      <Text style={ui.label}>{label}</Text>
      <TextInput
        value={text}
        keyboardType="number-pad"
        onChangeText={setText}
        onEndEditing={() => {
          const parsed = Number(text);
          if (Number.isFinite(parsed) && parsed >= 0) onChange(Math.round(parsed));
          else setText(String(value));
        }}
        style={[ui.input, styles.numberInput]}
        placeholderTextColor={colors.faint}
        accessibilityLabel={label}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  title: { color: colors.text, fontSize: 28, fontWeight: "800", letterSpacing: -0.5, marginBottom: 2 },
  list: { paddingHorizontal: 0, paddingVertical: 0, overflow: "hidden" },
  unitsRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  unitsSegment: { marginTop: 0, width: 190 },
  numberInput: { width: 76, textAlign: "right" },
  lockRow: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 10 },
  avatar: { width: 34, height: 34, borderRadius: 17, backgroundColor: "#C48B78", alignItems: "center", justifyContent: "center" },
  avatarText: { color: "#2B1710", fontWeight: "800", fontSize: 13 },
  footer: { alignItems: "center", marginTop: 20 },
  logo: { width: 150, height: 42 },
  copyright: { color: colors.faint, fontSize: 11, marginTop: 2 },
});
