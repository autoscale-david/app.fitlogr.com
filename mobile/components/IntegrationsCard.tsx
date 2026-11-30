import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Linking, Pressable, StyleSheet, Text, View } from "react-native";
import { router, useFocusEffect } from "expo-router";
import { getMediaLibraryPermissionsAsync, requestMediaLibraryPermissionsAsync } from "expo-image-picker";
import { formatLocalDateTime } from "../services/dates";
import { APPLE_PHOTOS_DISABLED_KEY, APPLE_PHOTOS_SYNCED_KEY } from "../services/engine/photoPass";
import { APPLE_HEALTH_DISABLED_KEY } from "../services/health/sync";
import { isExpoGo } from "../services/expoGo";
import { AuthCancelled, useStore } from "../services/store";
import { colors } from "../theme";
import { ui } from "./settingsUi";

type IntegrationId = "google" | "health" | "photos";

export function IntegrationsCard() {
  const store = useStore();
  const storeRef = useRef(store);
  storeRef.current = store;
  const expoGo = isExpoGo();

  const [expanded, setExpanded] = useState<IntegrationId | null>(null);
  const [busy, setBusy] = useState<IntegrationId | null>(null);
  const [notes, setNotes] = useState<Partial<Record<IntegrationId, string>>>({});
  const [healthDisabled, setHealthDisabled] = useState(false);
  const [photosDisabled, setPhotosDisabled] = useState(false);
  const [photosSyncedAt, setPhotosSyncedAt] = useState<string | null>(null);
  const [photosAccess, setPhotosAccess] = useState<"full" | "limited" | "none">("none");

  const refresh = useCallback(async () => {
    const current = storeRef.current;
    const [hOff, pOff, pSynced, access] = await Promise.all([
      current.readLocal(APPLE_HEALTH_DISABLED_KEY),
      current.readLocal(APPLE_PHOTOS_DISABLED_KEY),
      current.readLocal(APPLE_PHOTOS_SYNCED_KEY),
      photoLibraryAccess(),
    ]);
    setHealthDisabled(hOff === "1");
    setPhotosDisabled(pOff === "1");
    setPhotosSyncedAt(pSynced);
    setPhotosAccess(access);
  }, []);

  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );

  useEffect(() => {
    void refresh();
  }, [store.refreshToken, refresh]);

  const signedIn = store.mode === "account";
  const accountSynced = formatLocalDateTime(store.lastSyncedAt);
  const googleStatus = signedIn
    ? `${store.account?.email ? `${store.account.email} (signed in)` : "signed in"}${accountSynced ? `; synced: ${accountSynced}` : ""}`
    : "signed out";

  const healthConnected = !expoGo && !healthDisabled && store.health?.connected === true;
  const healthSynced = formatLocalDateTime(store.health?.lastSyncedAt);
  const healthStatus = expoGo
    ? "Needs the fitlogr iPhone app."
    : healthConnected
      ? `connected${healthSynced ? `; synced: ${healthSynced}` : ""}`
      : `disconnected${healthSynced ? `; synced: ${healthSynced}` : ""}`;

  const photosConnected = !photosDisabled && photosAccess !== "none";
  const photosSynced = formatLocalDateTime(photosSyncedAt);
  const photosStatus = photosDisabled
    ? `disconnected${photosSynced ? `; synced: ${photosSynced}` : ""}`
    : photosAccess === "limited"
      ? `limited access${photosSynced ? `; synced: ${photosSynced}` : ""}`
      : photosConnected
        ? `connected${photosSynced ? `; synced: ${photosSynced}` : ""}`
        : `disconnected${photosSynced ? `; synced: ${photosSynced}` : ""}`;

  function toggle(id: IntegrationId) {
    setExpanded((current) => (current === id ? null : id));
  }

  function setNote(id: IntegrationId, text: string | null) {
    setNotes((prev) => {
      const next = { ...prev };
      if (text) next[id] = text;
      else delete next[id];
      return next;
    });
  }

  async function syncGoogle() {
    if (busy) return;
    setBusy("google");
    setNote("google", null);
    try {
      await store.sync(true, false);
      setNote("google", "Account synced.");
    } catch (error) {
      setNote("google", error instanceof Error ? error.message : "Account sync failed.");
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  async function connectGoogle() {
    if (busy) return;
    setBusy("google");
    setNote("google", null);
    try {
      await store.signIn();
    } catch (error) {
      if (error instanceof AuthCancelled) return;
      setNote("google", error instanceof Error ? error.message : "Sign-in failed.");
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  async function disconnectGoogle() {
    if (busy) return;
    setBusy("google");
    setNote("google", null);
    try {
      await store.signOut();
      setNote("google", "Signed out.");
    } catch (error) {
      setNote("google", error instanceof Error ? error.message : "Could not sign out.");
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  async function syncOrConnectHealth() {
    if (expoGo || busy) return;
    setBusy("health");
    setNote("health", null);
    try {
      const connection = await store.syncHealth();
      if (connection && !connection.connected) setNote("health", connection.message);
      else setNote("health", "Apple Health synced.");
    } catch (error) {
      setNote("health", error instanceof Error ? error.message : "Apple Health sync failed.");
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  async function disconnectHealth() {
    if (busy) return;
    setBusy("health");
    setNote("health", null);
    try {
      await store.disconnectHealth();
      setNote("health", "Apple Health disconnected.");
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  async function syncOrConnectPhotos() {
    if (busy) return;
    setBusy("photos");
    setNote("photos", null);
    try {
      const current = await getMediaLibraryPermissionsAsync();
      if (current.granted && current.accessPrivileges === "limited") {
        await Linking.openSettings();
        return;
      }
      const permission = current.granted ? current : await requestMediaLibraryPermissionsAsync();
      if (!permission.granted) {
        if (!permission.canAskAgain) await Linking.openSettings();
        else setNote("photos", "Photo library access is off. Turn on full access in Settings.");
        return;
      }
      if (permission.accessPrivileges === "limited") {
        setNote("photos", "Limited access: allow all photos in iOS Settings so new meals sync automatically.");
        return;
      }
      if (expoGo) {
        await store.writeLocal(APPLE_PHOTOS_DISABLED_KEY, "0");
        setNote("photos", "Connected. Automatic photo scanning needs the fitlogr iPhone app.");
        return;
      }
      const message = await store.syncApplePhotosNow();
      setNote("photos", message || "Apple Photos synced.");
    } catch (error) {
      setNote("photos", error instanceof Error ? error.message : "Apple Photos sync failed.");
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  async function disconnectPhotos() {
    if (busy) return;
    setBusy("photos");
    setNote("photos", null);
    try {
      await store.disconnectApplePhotos();
      setNote("photos", "Apple Photos disconnected.");
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  return (
    <View style={ui.card}>
      <Text style={ui.cardTitle}>Integrations</Text>

      <IntegrationRow
        first
        title="Google Account"
        status={googleStatus}
        expanded={expanded === "google"}
        busy={busy === "google"}
        note={notes.google ?? null}
        onToggle={() => toggle("google")}
      >
        {signedIn ? (
          <View style={styles.actions}>
            <Pressable style={[ui.primary, styles.action]} disabled={busy !== null} onPress={() => void syncGoogle()} accessibilityRole="button">
              <Text style={ui.primaryText}>Sync Now</Text>
            </Pressable>
            <Pressable style={[ui.danger, styles.action]} disabled={busy !== null} onPress={() => void disconnectGoogle()} accessibilityRole="button">
              <Text style={ui.dangerText}>Disconnect</Text>
            </Pressable>
          </View>
        ) : (
          <View style={styles.actions}>
            <Pressable style={[ui.primary, styles.action]} disabled={busy !== null} onPress={() => void connectGoogle()} accessibilityRole="button">
              <Text style={ui.primaryText}>Sign in</Text>
            </Pressable>
            <Pressable style={[ui.secondary, styles.action]} onPress={() => router.push("/settings/account")} accessibilityRole="button">
              <Text style={ui.secondaryText}>Account</Text>
            </Pressable>
          </View>
        )}
      </IntegrationRow>

      <IntegrationRow
        title="Apple Health"
        status={healthStatus}
        expanded={expanded === "health"}
        busy={busy === "health"}
        disabled={expoGo}
        note={notes.health ?? (!healthConnected && !healthDisabled && !expoGo && store.health?.message && !store.health.message.startsWith("Connect Apple Health") ? store.health.message : null)}
        onToggle={() => toggle("health")}
      >
        {expoGo ? (
          <Text style={ui.meta}>Install the fitlogr iPhone app to connect Apple Health.</Text>
        ) : healthConnected ? (
          <View style={styles.actions}>
            <Pressable style={[ui.primary, styles.action]} disabled={busy !== null} onPress={() => void syncOrConnectHealth()} accessibilityRole="button">
              <Text style={ui.primaryText}>Sync Now</Text>
            </Pressable>
            <Pressable style={[ui.danger, styles.action]} disabled={busy !== null} onPress={() => void disconnectHealth()} accessibilityRole="button">
              <Text style={ui.dangerText}>Disconnect</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable style={ui.primary} disabled={busy !== null} onPress={() => void syncOrConnectHealth()} accessibilityRole="button">
            <Text style={ui.primaryText}>Connect</Text>
          </Pressable>
        )}
      </IntegrationRow>

      <IntegrationRow
        title="Apple Photos"
        status={photosStatus}
        expanded={expanded === "photos"}
        busy={busy === "photos"}
        note={notes.photos ?? null}
        onToggle={() => toggle("photos")}
      >
        {photosConnected && photosAccess === "full" ? (
          <View style={styles.actions}>
            <Pressable style={[ui.primary, styles.action]} disabled={busy !== null} onPress={() => void syncOrConnectPhotos()} accessibilityRole="button">
              <Text style={ui.primaryText}>Sync Now</Text>
            </Pressable>
            <Pressable style={[ui.danger, styles.action]} disabled={busy !== null} onPress={() => void disconnectPhotos()} accessibilityRole="button">
              <Text style={ui.dangerText}>Disconnect</Text>
            </Pressable>
          </View>
        ) : photosConnected && photosAccess === "limited" ? (
          <View style={styles.actions}>
            <Pressable style={[ui.primary, styles.action]} disabled={busy !== null} onPress={() => void syncOrConnectPhotos()} accessibilityRole="button">
              <Text style={ui.primaryText}>Allow all photos</Text>
            </Pressable>
            <Pressable style={[ui.danger, styles.action]} disabled={busy !== null} onPress={() => void disconnectPhotos()} accessibilityRole="button">
              <Text style={ui.dangerText}>Disconnect</Text>
            </Pressable>
          </View>
        ) : (
          <Pressable style={ui.primary} disabled={busy !== null} onPress={() => void syncOrConnectPhotos()} accessibilityRole="button">
            <Text style={ui.primaryText}>Connect</Text>
          </Pressable>
        )}
      </IntegrationRow>
    </View>
  );
}

function IntegrationRow({
  title,
  status,
  expanded,
  busy,
  disabled,
  note,
  first,
  onToggle,
  children,
}: {
  title: string;
  status: string;
  expanded: boolean;
  busy: boolean;
  disabled?: boolean;
  note: string | null;
  first?: boolean;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <View style={[!first && styles.divider]}>
      <Pressable
        style={styles.row}
        onPress={onToggle}
        accessibilityRole="button"
        accessibilityState={{ expanded }}
        accessibilityLabel={`${title}. ${status}`}
      >
        <View style={styles.rowBody}>
          <Text style={[styles.rowTitle, disabled && styles.rowTitleOff]}>{title}</Text>
          <Text style={ui.body}>{status}</Text>
        </View>
        {busy ? <ActivityIndicator color={colors.green} /> : <Text style={ui.meta}>{expanded ? "▲" : "▼"}</Text>}
      </Pressable>
      {expanded ? (
        <View style={styles.drawer}>
          {note ? <Text style={ui.meta}>{note}</Text> : null}
          {children}
        </View>
      ) : null}
    </View>
  );
}

async function photoLibraryAccess(): Promise<"full" | "limited" | "none"> {
  try {
    const permission = await getMediaLibraryPermissionsAsync();
    if (!permission.granted) return "none";
    return permission.accessPrivileges === "limited" ? "limited" : "full";
  } catch {
    return "none";
  }
}

const styles = StyleSheet.create({
  divider: { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: "#2E3338" },
  row: { flexDirection: "row", alignItems: "center", gap: 10, paddingVertical: 10 },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: { color: colors.text, fontSize: 15, fontWeight: "700" },
  rowTitleOff: { color: colors.muted, fontWeight: "600" },
  drawer: { paddingBottom: 10 },
  actions: { flexDirection: "row", gap: 8 },
  action: { flex: 1 },
});
