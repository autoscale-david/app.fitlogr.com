import { createContext, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppState } from "react-native";
import type { SQLiteDatabase } from "expo-sqlite";
import { AI_PHOTO_CONSENT_VERSION, type DailyInsight, type ReviewDay, type TrendsResponse } from "@fitlogr/shared";
import { api, SessionExpired } from "./api";
import { getHealthProvider, readHealthConnection, syncAppleHealth, syncHealthHistory, type HealthConnection } from "./health";
import { APPLE_HEALTH_DISABLED_KEY } from "./health/sync";
import { AuthCancelled, signInWithGoogle } from "./auth";
import {
  enterAccountMode,
  enterDemoMode,
  listWeights,
  loadDay,
  loadWeekStatus,
  localMealPhoto,
  markMealPhotosExcluded,
  loggedDates,
  openFitlogrDatabase,
  pendingChanges,
  readAccount,
  readGoals,
  readMeal,
  readMode,
  readSetting,
  removeMeal,
  restoreSample,
  sealPlanSnapshots,
  writeAccount,
  writeGoals,
  writeMeal,
  writeSetting,
  writeWeightKg,
  type DataMode,
  type DayLog,
  type Goals,
  type MealRecord,
  type WeekDayStatus,
} from "./db";
import { clearSession, migrateKeychain, readSession, saveSession } from "./session";
import { shareAccountExport } from "./exportAccount";
import {
  capturedToday,
  importPreparedPhoto,
  prepareMealImage,
  retryPendingPhotos,
  type HistoryProgress,
  type HistoryScanResult,
  type LibraryAccess,
} from "./photos";
import { decideLabels, getClassifier } from "./engine/classifier";
import { recordPass } from "./engine/activity";
import { debugLog } from "./engine/debugLog";
import { registerBackgroundPass } from "./engine/background";
import { subscribeEngine, runPass } from "./engine/runPass";
import { bindAutoRefresh, onAppForeground } from "./refreshRuntime";
import { APPLE_PHOTOS_DISABLED_KEY, APPLE_PHOTOS_SYNCED_KEY, runPhotoPipeline } from "./engine/photoPass";
import { readRuntimeDiagnostics } from "./diagnostics";
import { queryReviewDays } from "./reviewData";
import { msUntilNextLocalMidnight } from "./lockScreenSummary";
import { syncLockScreenSummaryFromDatabase } from "./lockScreenRuntime";
import { queueMeal, queueMealDelete, queuePhotoExclude, queueSettings, queueWeight, syncAccount } from "./sync";

interface Account {
  email: string;
  displayName: string | null;
}

/** State of the automatic camera-roll scan, for the Log screen. */
export interface PhotoScanState {
  /** True while new photos are being analyzed. */
  active: boolean;
  /** Result worth showing after an automatic scan: meals found, limited access, or the analysis limit. */
  message: string | null;
  /** Photo-library access as of the last scan; null until one has run (or in Expo Go). */
  access: LibraryAccess | null;
}

interface Store {
  ready: boolean;
  goals: Goals | null;
  refreshToken: number;
  mode: DataMode;
  account: Account | null;
  syncing: boolean;
  pending: number;
  syncError: string | null;
  photoConsent: boolean;
  health: HealthConnection | null;
  /** Signed-in data is still on this phone, but the session ended; sign in again to resume syncing. */
  sessionExpired: boolean;
  photoScan: PhotoScanState;
  calorieNotice: string | null;
  dismissCalorieNotice: () => void;
  /** Local calendar day the Log should show after a photo is logged. */
  focusDate: string | null;
  lastSyncedAt: string | null;
  loadDay: (date: string) => Promise<DayLog>;
  loadWeek: (from: string, to: string) => Promise<Record<string, WeekDayStatus>>;
  readLocal: (key: string) => Promise<string | null>;
  writeLocal: (key: string, value: string) => Promise<void>;
  listWeights: (from: string, to: string) => Promise<{ localDate: string; weightKg: number }[]>;
  /** Daily review rows for an inclusive local date range. Local SQLite, including synced history. */
  loadReviewDays: (from: string, to: string, today: string) => Promise<ReviewDay[]>;
  loadInsight: (date: string) => Promise<DailyInsight | null>;
  loadTrends: (days: 7 | 14 | 30) => Promise<TrendsResponse | null>;
  localMealPhoto: (photoId: string) => Promise<{ thumbUri: string | null; fileUri: string | null; libraryId: string | null } | null>;
  exportAccount: () => Promise<void>;
  deleteAccount: () => Promise<void>;
  loggedDates: () => Promise<string[]>;
  saveGoals: (goals: Goals) => Promise<void>;
  restoreSample: () => Promise<void>;
  signIn: () => Promise<void>;
  signOut: () => Promise<void>;
  sync: (force?: boolean, recentPhotos?: boolean) => Promise<void>;
  syncHealth: () => Promise<HealthConnection | null>;
  disconnectHealth: () => Promise<void>;
  syncApplePhotosNow: () => Promise<string>;
  disconnectApplePhotos: () => Promise<void>;
  readMeal: (id: string) => Promise<(MealRecord & { pendingCreate: boolean }) | null>;
  saveMeal: (meal: MealRecord, pendingCreate: boolean, edit?: { userEdited?: boolean; baseUpdatedAt?: string | null }) => Promise<void>;
  deleteMeal: (id: string, pendingCreate: boolean, photoId?: string | null) => Promise<void>;
  logWeight: (localDate: string, weightKg: number) => Promise<void>;
  acceptPhotoConsent: () => Promise<void>;
  addMealPhoto: (uri: string, captured?: { capturedAt: string; localDate: string }, assetId?: string) => Promise<string>;
  /** Triggers an immediate UI reload of day/week/log screens after direct SQLite writes. */
  notifyChange: () => void;
  /** Returns "" when nothing new turned up, unless `announceEmpty` asks for that message too. */
  scanMealPhotos: (announceEmpty?: boolean) => Promise<string>;
  scanHistory: (days: number, onProgress: (progress: HistoryProgress) => void, signal: AbortSignal) => Promise<HistoryScanResult>;
  importHealthHistory: (days: number) => Promise<{ message: string; total: number; workouts: number }>;
}

const StoreContext = createContext<Store | null>(null);
let syncChain: Promise<void> = Promise.resolve();

export function StoreProvider({ children }: { children: ReactNode }) {
  const [db, setDb] = useState<SQLiteDatabase | null>(null);
  const [goals, setGoals] = useState<Goals | null>(null);
  const [refreshToken, setRefreshToken] = useState(0);
  const [mode, setMode] = useState<DataMode>("demo");
  const [account, setAccount] = useState<Account | null>(null);
  const [syncing, setSyncing] = useState(false);
  const [pending, setPending] = useState(0);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [photoConsent, setPhotoConsent] = useState(false);
  const [health, setHealth] = useState<HealthConnection | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [photoScan, setPhotoScan] = useState<PhotoScanState>({ active: false, message: null, access: null });
  const [calorieNotice, setCalorieNotice] = useState<string | null>(null);
  const [focusDate, setFocusDate] = useState<string | null>(null);

  /**
   * Stores a new session. Re-signing into the account already on this phone keeps its data and queued
   * changes; only a different account (or leaving the sample preview) starts from an empty log.
   */
  async function adoptSession(database: SQLiteDatabase, session: Awaited<ReturnType<typeof signInWithGoogle>>) {
    await saveSession(session);
    const current = await readAccount(database);
    const sameAccount = (await readMode(database)) === "account" && current?.email === session.user.email;
    if (!sameAccount) {
      await enterAccountMode(database);
      if ((await readSetting(database, "ai_photo_consent_version")) === AI_PHOTO_CONSENT_VERSION) {
        await writeSetting(database, "ai_photo_consent_pending", "1");
        setPhotoConsent(true);
      }
    }
    await writeAccount(database, session.user.email, session.user.display_name);
    setMode("account");
    setAccount({ email: session.user.email, displayName: session.user.display_name });
    setSessionExpired(false);
    setSyncError(null);
    setGoals(await readGoals(database));
  }

  async function refreshPending(database: SQLiteDatabase) {
    setPending(await pendingChanges(database));
  }

  async function runSync(database: SQLiteDatabase, force = false, recentPhotos = false) {
    const currentMode = (await readSetting(database, "data_mode")) === "account" ? "account" : "demo";
    if (currentMode !== "account") {
      setHealth(await readHealthConnection(database));
      setRefreshToken((token) => token + 1);
      return;
    }
    if (!(await readSession()).refreshToken) {
      // Session ended earlier: nothing can sync until the person signs in again.
      setSessionExpired(true);
      setRefreshToken((token) => token + 1);
      return;
    }
    setSyncing(true);
    try {
      let rejected = 0;
      let healthError: string | null = null;
      try {
        rejected = (await syncAccount(database, force)).rejected;
        await retryPendingPhotos(database);
      } catch (error) {
        if (error instanceof SessionExpired) throw error;
        healthError = error instanceof Error ? error.message : "Sync failed";
      }
      try {
        await syncAppleHealth(database, { force, upload: true });
        rejected += (await syncAccount(database, true)).rejected;
      } catch (error) {
        if (error instanceof SessionExpired) throw error;
        healthError = healthError ?? (error instanceof Error ? error.message : "Apple Health sync failed");
      }
      if (recentPhotos) {
        const started = Date.now();
        setPhotoScan({ active: true, message: "Checking the last 7 days, newest first…", access: null });
        await debugLog(database, {
          area: "scan",
          message: "Sync now started (last 7 local days + Apple Health).",
          detail: readRuntimeDiagnostics(),
        });
        try {
          const photos = await runPhotoPipeline(database, {
            calendarDays: 7,
            budgetMs: Number.POSITIVE_INFINITY,
            ask: false,
            trigger: "sync-now",
            onProgress: (counts) =>
              setPhotoScan({
                active: true,
                message: `${counts.checked} photos checked · ${counts.meals} meals · ${counts.waiting} still waiting`,
                access: null,
              }),
          });
          setPhotoScan({
            active: false,
            message: photos.message || "Last 7 days checked.",
            access: photos.access,
          });
          await recordPass(database, {
            reason: "sync-now",
            durationMs: Date.now() - started,
            counts: photos.counts,
            error: null,
          });
        } catch (error) {
          if (error instanceof SessionExpired) throw error;
          const detail = error instanceof Error ? error.message : String(error);
          await debugLog(database, {
            area: "scan",
            message: `Sync now photo scan failed: ${detail}`,
            detail: { error: detail },
          });
          await recordPass(database, {
            reason: "sync-now",
            durationMs: Date.now() - started,
            counts: null,
            error: detail,
          });
          setPhotoScan({
            active: false,
            message: "The photo check stopped early. Sync now continues from the photos still waiting.",
            access: null,
          });
        }
      }
      setGoals(await readGoals(database));
      setHealth(await readHealthConnection(database));
      setSessionExpired(false);
      const rejectedNote = rejected > 0 ? `${rejected} change${rejected === 1 ? " was" : "s were"} rejected by fitlogr.com and not saved there.` : null;
      setSyncError(healthError ?? rejectedNote);
      const stamp = new Date().toISOString();
      await writeSetting(database, "last_synced_at", stamp);
      setLastSyncedAt(stamp);
      await debugLog(database, {
        area: "sync",
        message: `Account sync finished${healthError ? ` (note: ${healthError})` : ""}.`,
        detail: { force, recentPhotos, rejected, error: healthError },
      });
      setRefreshToken((token) => token + 1);
    } catch (error) {
      if (error instanceof SessionExpired) {
        // Keep the log and any unsynced changes on the phone. They sync after the person signs in again.
        await clearSession();
        setSessionExpired(true);
        setSyncError("Your session ended. Sign in again to keep syncing. Everything on this phone is kept.");
        setRefreshToken((token) => token + 1);
      } else {
        setSyncError(error instanceof Error ? error.message : "Sync failed");
      }
    } finally {
      setSyncing(false);
      await refreshPending(database);
    }
  }

  function sync(database: SQLiteDatabase, force = false, recentPhotos = false) {
    const run = syncChain.then(() => runSync(database, force, recentPhotos));
    syncChain = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }

  useEffect(() => {
    let cancelled = false;
    openFitlogrDatabase()
      .then(async (database) => {
        if (AppState.currentState === "active") await migrateKeychain();
        const session = await readSession();
        let nextMode = await readMode(database);
        if (session.refreshToken && nextMode !== "account") {
          await enterAccountMode(database);
          nextMode = "account";
        }
        // Account data without a session means the session ended. Keep the data and ask to sign in.
        const expired = !session.refreshToken && nextMode === "account";
        const nextGoals = await readGoals(database);
        const nextAccount = nextMode === "account" ? await readAccount(database) : null;
        const nextConsent = (await readSetting(database, "ai_photo_consent_version")) === AI_PHOTO_CONSENT_VERSION;
        if (!cancelled) {
          setDb(database);
          setGoals(nextGoals);
          setMode(nextMode);
          setAccount(nextAccount);
          setPhotoConsent(nextConsent);
          setPending(await pendingChanges(database));
          setHealth(await readHealthConnection(database));
          const syncedAt = await readSetting(database, "last_synced_at");
          setLastSyncedAt(syncedAt || null);
          setSessionExpired(expired);
          if (expired) setSyncError("Your session ended. Sign in again to keep syncing. Everything on this phone is kept.");
        }
        // A quick scan starts once the database is ready. See the AppState effect below.
      })
      .catch((error: unknown) => {
        console.error("Failed to open fitlogr database", error);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    if (!db) return;
    const unsubscribe = subscribeEngine((event) => {
      if (event.type === "meal" || event.type === "state") {
        setRefreshToken((token) => token + 1);
        void refreshPending(db);
        void readGoals(db).then(setGoals);
        void readHealthConnection(db).then(setHealth);
      }
      if (event.type === "progress" && event.message) {
        setPhotoScan((current) => ({ ...current, active: false, message: event.message }));
      }
      if (event.type === "alert") setCalorieNotice(event.body);
    });
    bindAutoRefresh({
      notifyChange: () => {
        setRefreshToken((token) => token + 1);
        void refreshPending(db);
        void readGoals(db).then(setGoals);
        void readHealthConnection(db).then(setHealth);
        void readSetting(db, "last_synced_at").then((value) => setLastSyncedAt(value || null));
      },
      refreshStatus: (reason) => sync(db, reason === "pull", false),
      onPhotoScan: (snapshot) => setPhotoScan(snapshot),
    });
    const subscription = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      void onAppForeground();
      void registerBackgroundPass();
    });
    if (AppState.currentState === "active") {
      void onAppForeground();
      void registerBackgroundPass();
    }
    return () => {
      unsubscribe();
      subscription.remove();
      bindAutoRefresh({ notifyChange: () => {}, refreshStatus: async () => {} });
    };
  }, [db]);

  useEffect(() => {
    if (!db || !goals) return;
    void syncLockScreenSummaryFromDatabase();
  }, [db, goals, refreshToken]);

  useEffect(() => {
    if (!db || !goals) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      timer = setTimeout(() => {
        void syncLockScreenSummaryFromDatabase({ immediate: true });
        schedule();
      }, msUntilNextLocalMidnight());
    };
    schedule();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }, [db, goals]);

  const value = useMemo<Store>(
    () => ({
      ready: db !== null && goals !== null,
      goals,
      refreshToken,
      mode,
      account,
      syncing,
      pending,
      syncError,
      photoConsent,
      health,
      sessionExpired,
      photoScan,
      calorieNotice,
      dismissCalorieNotice: () => setCalorieNotice(null),
      focusDate,
      lastSyncedAt,
      loadDay: (date) => {
        if (!db) throw new Error("Database is not open");
        return loadDay(db, date);
      },
      loadWeek: async (from, to) => {
        if (!db) throw new Error("Database is not open");
        if (goals) await sealPlanSnapshots(db, goals);
        return loadWeekStatus(db, from, to);
      },
      readLocal: (key) => {
        if (!db) return Promise.resolve(null);
        return readSetting(db, key);
      },
      writeLocal: async (key, value) => {
        if (!db) return;
        await writeSetting(db, key, value);
      },
      loggedDates: () => {
        if (!db) throw new Error("Database is not open");
        return loggedDates(db);
      },
      listWeights: (from, to) => {
        if (!db) throw new Error("Database is not open");
        return listWeights(db, from, to);
      },
      loadReviewDays: (from, to, today) => {
        if (!db || !goals) return Promise.resolve([]);
        const plan = goals.plan;
        return sealPlanSnapshots(db, goals, today).then(() => queryReviewDays(db, plan, from, to, today));
      },
      loadInsight: async (date) => {
        if (!db || mode !== "account") return null;
        try {
          const body = await api.send<DailyInsight>("GET", `/insights/${date}`);
          await writeSetting(db, "insight_cache", JSON.stringify(body));
          return body;
        } catch {
          const raw = await readSetting(db, "insight_cache");
          if (!raw) return null;
          try {
            const cached = JSON.parse(raw) as DailyInsight;
            if (cached.date !== date) return null;
            return { ...cached, cached: true };
          } catch {
            return null;
          }
        }
      },
      loadTrends: async (days) => {
        if (mode !== "account") return null;
        try {
          return await api.send<TrendsResponse>("GET", `/review/trends?days=${days}`);
        } catch {
          return null;
        }
      },
      localMealPhoto: (photoId) => {
        if (!db) return Promise.resolve(null);
        return localMealPhoto(db, photoId);
      },
      exportAccount: async () => {
        if (mode !== "account") throw new Error("Sign in to export your fitlogr data");
        const data = await api.send<unknown>("GET", "/account/export");
        await shareAccountExport(JSON.stringify(data, null, 2));
      },
      deleteAccount: async () => {
        if (!db || mode !== "account") return;
        await api.send("DELETE", "/account", { confirm: true });
        await clearSession();
        await enterDemoMode(db);
        await writeSetting(db, "last_synced_at", "");
        await writeSetting(db, "insight_cache", "");
        setMode("demo");
        setAccount(null);
        setSessionExpired(false);
        setLastSyncedAt(null);
        setSyncError(null);
        setPending(0);
        setGoals(await readGoals(db));
        setRefreshToken((token) => token + 1);
      },
      saveGoals: async (next) => {
        if (!db) return;
        await writeGoals(db, next);
        setGoals(next);
        if (mode === "account") {
          await queueSettings(db, next);
          await refreshPending(db);
          void sync(db, true);
        }
        setRefreshToken((token) => token + 1);
      },
      restoreSample: async () => {
        if (!db || mode === "account") return;
        await restoreSample(db);
        setGoals(await readGoals(db));
        setRefreshToken((token) => token + 1);
      },
      signIn: async () => {
        if (!db) return;
        await adoptSession(db, await signInWithGoogle());
        await sync(db, true);
      },
      signOut: async () => {
        if (!db) return;
        try {
          await api.logout();
        } catch {
          // Local sign-out still clears the phone if the network is down.
        }
        await clearSession();
        await enterDemoMode(db);
        await writeSetting(db, "last_synced_at", "");
        setMode("demo");
        setAccount(null);
        setSessionExpired(false);
        setLastSyncedAt(null);
        setSyncError(null);
        setGoals(await readGoals(db));
        setPending(0);
        setRefreshToken((token) => token + 1);
      },
      sync: (force = false, recentPhotos = false) => {
        if (!db) return Promise.resolve();
        return sync(db, force, recentPhotos);
      },
      syncHealth: async () => {
        if (!db) return null;
        await writeSetting(db, APPLE_HEALTH_DISABLED_KEY, "0");
        try {
          const provider = getHealthProvider();
          const before = await provider.getPermissionState();
          await debugLog(db, {
            area: "health",
            message: `Apple Health sync tapped (provider=${provider.id}, permission=${before}).`,
            detail: { providerId: provider.id, permissionBefore: before, diagnostics: readRuntimeDiagnostics() },
          });
          let after = before;
          if (provider.id === "healthkit" && before !== "authorized") {
            after = await provider.requestPermissions();
            await debugLog(db, {
              area: "health",
              message: `Apple Health permission request finished: ${after}.`,
              detail: { permissionBefore: before, permissionAfter: after },
            });
          }
          if (mode !== "account") {
            const connection = await syncAppleHealth(db, { force: true, upload: false });
            setHealth(connection);
            setRefreshToken((token) => token + 1);
            return connection;
          }
          await sync(db, true);
          const connection = await readHealthConnection(db);
          setHealth(connection);
          return connection;
        } catch (error) {
          const message = error instanceof Error ? error.message : "Apple Health sync failed";
          await debugLog(db, {
            area: "health",
            message: `Apple Health connect/sync failed: ${message}`,
            detail: { error: message },
          });
          setSyncError(message);
          const connection = await readHealthConnection(db);
          setHealth(connection);
          return connection;
        }
      },
      disconnectHealth: async () => {
        if (!db) return;
        await writeSetting(db, APPLE_HEALTH_DISABLED_KEY, "1");
        await debugLog(db, {
          area: "health",
          message: "Apple Health disconnected in app settings.",
        });
        setHealth(await readHealthConnection(db));
        setRefreshToken((token) => token + 1);
      },
      syncApplePhotosNow: async () => {
        if (!db) return "";
        await writeSetting(db, APPLE_PHOTOS_DISABLED_KEY, "0");
        if (mode !== "account") {
          await debugLog(db, { area: "scan", message: "Apple Photos sync skipped: not signed in." });
          return "Sign in with Google to sync meal photos.";
        }
        if (sessionExpired) {
          await debugLog(db, { area: "scan", message: "Apple Photos sync skipped: session expired." });
          return "Sign in again to keep syncing meal photos.";
        }
        const started = Date.now();
        setPhotoScan({ active: true, message: "Checking the last 7 days, newest first…", access: null });
        try {
          const result = await runPhotoPipeline(db, {
            calendarDays: 7,
            budgetMs: Number.POSITIVE_INFINITY,
            ask: true,
            trigger: "integration-sync",
            onProgress: (counts) =>
              setPhotoScan({
                active: true,
                message: `${counts.checked} photos checked · ${counts.meals} meals · ${counts.waiting} still waiting`,
                access: null,
              }),
          });
          setPhotoScan({ active: false, message: result.message || "Last 7 days checked.", access: result.access });
          await recordPass(db, { reason: "photos-sync", durationMs: Date.now() - started, counts: result.counts, error: null });
          setRefreshToken((token) => token + 1);
          return result.message || "Last 7 days checked.";
        } catch (error) {
          const message = error instanceof Error ? error.message : "Apple Photos sync failed.";
          await debugLog(db, { area: "scan", message: `Apple Photos sync failed: ${message}`, detail: { error: message } });
          await recordPass(db, { reason: "photos-sync", durationMs: Date.now() - started, counts: null, error: message });
          setPhotoScan({ active: false, message, access: null });
          return message;
        }
      },
      disconnectApplePhotos: async () => {
        if (!db) return;
        await writeSetting(db, APPLE_PHOTOS_DISABLED_KEY, "1");
        await debugLog(db, {
          area: "scan",
          message: "Apple Photos disconnected in app settings.",
        });
        setRefreshToken((token) => token + 1);
      },
      readMeal: (id) => {
        if (!db) throw new Error("Database is not open");
        return readMeal(db, id);
      },
      saveMeal: async (meal, pendingCreate, edit) => {
        if (!db) return;
        await writeMeal(db, meal, mode === "account" && pendingCreate);
        if (mode === "account") {
          await queueMeal(db, meal, pendingCreate, edit);
          await refreshPending(db);
          void sync(db, true);
        }
        setRefreshToken((token) => token + 1);
      },
      deleteMeal: async (id, pendingCreate, photoId) => {
        if (!db) return;
        const existing = await readMeal(db, id);
        const photoIds = [...new Set([...(existing?.photoIds ?? []), existing?.photoId, photoId].filter((value): value is string => Boolean(value)))];
        await removeMeal(db, id);
        if (photoIds.length > 0) await markMealPhotosExcluded(db, id, photoIds);
        if (mode === "account") {
          if (photoIds.length > 0) {
            for (const idToExclude of photoIds) await queuePhotoExclude(db, idToExclude);
          } else await queueMealDelete(db, id, pendingCreate);
          await refreshPending(db);
          void sync(db, true);
        }
        setRefreshToken((token) => token + 1);
      },
      acceptPhotoConsent: async () => {
        if (!db) return;
        await writeSetting(db, "ai_photo_consent_version", AI_PHOTO_CONSENT_VERSION);
        await writeSetting(db, "ai_photo_consent_at", new Date().toISOString());
        setPhotoConsent(true);
        if (mode !== "account") return;
        try {
          await api.send("PUT", "/settings", { accept_ai_consent: true, ai_consent_version: AI_PHOTO_CONSENT_VERSION });
          await writeSetting(db, "ai_photo_consent_pending", "0");
        } catch {
          await writeSetting(db, "ai_photo_consent_pending", "1");
        }
        setRefreshToken((token) => token + 1);
        if (AppState.currentState === "active") void runPass({ reason: "foreground", active: true });
      },
      notifyChange: () => {
        setRefreshToken((token) => token + 1);
      },
      addMealPhoto: async (uri, captured, assetId) => {
        if (!db || mode !== "account") return "Sign in with Google before analyzing a meal photo.";
        const prepared = await prepareMealImage(uri);
        const when = captured ?? capturedToday();
        const classifier = getClassifier();
        let onDeviceVerdict: string | undefined;
        let onDeviceLabels: { id: string; confidence: number }[] | undefined;
        if (classifier.available) {
          const classified = await classifier.classifyFile(prepared.uri);
          if (!("error" in classified)) {
            onDeviceLabels = classified.labels;
            onDeviceVerdict = decideLabels(classified.labels).verdict;
          }
        }
        const result = await importPreparedPhoto(db, prepared, {
          ...when,
          source: "manual",
          assetId,
          forceMeal: true,
          onDeviceVerdict,
          onDeviceLabels,
        });
        if (result.kind === "meal" || result.kind === "duplicate") setFocusDate(when.localDate);
        // The meal is already in the local log. Refresh before sync so a picker blur cannot skip the update.
        setRefreshToken((token) => token + 1);
        try {
          await sync(db, true);
        } finally {
          setRefreshToken((token) => token + 1);
        }
        return result.message;
      },
      scanHistory: async (days, onProgress, signal) => {
        if (!db || mode !== "account") {
          if (db) {
            await debugLog(db, {
              area: "scan",
              message: `History import skipped (${days} days): not signed in.`,
              detail: { days, mode },
            });
          }
          return {
            status: "unavailable",
            capped: false,
            scanned: 0,
            skipped: 0,
            meals: 0,
            nonMeals: 0,
            errors: 0,
            message: "Sign in with Google before importing history.",
          };
        }
        const started = Date.now();
        try {
          const result = await runPhotoPipeline(db, {
            days,
            budgetMs: Number.POSITIVE_INFINITY,
            ask: true,
            trigger: `history-${days}d`,
            signal,
            onProgress: (counts) =>
              onProgress({
                scanned: counts.checked,
                skipped: 0,
                meals: counts.meals,
                nonMeals: Math.max(0, counts.analysed - counts.meals),
                errors: counts.errors,
              }),
          });
          setPhotoScan({ active: false, message: result.message, access: result.access });
          await recordPass(db, {
            reason: `history-${days}d`,
            durationMs: Date.now() - started,
            counts: result.counts,
            error: null,
          });
          setRefreshToken((token) => token + 1);
          return {
            status: result.access === "denied" || result.access === "undetermined" ? "permission_denied" : signal.aborted ? "cancelled" : "imported",
            capped: result.stoppedForBudget,
            scanned: result.counts.checked,
            skipped: 0,
            meals: result.counts.meals,
            nonMeals: Math.max(0, result.counts.analysed - result.counts.meals),
            errors: result.counts.errors,
            message: result.message,
          };
        } catch (error) {
          const message = error instanceof Error ? error.message : "History scan failed.";
          await debugLog(db, {
            area: "scan",
            message: `History import failed (${days} days): ${message}`,
            detail: { days, error: message },
          });
          await recordPass(db, {
            reason: `history-${days}d`,
            durationMs: Date.now() - started,
            counts: null,
            error: message,
          });
          throw error;
        }
      },
      importHealthHistory: async (days) => {
        if (!db || mode !== "account") {
          if (db) {
            await debugLog(db, {
              area: "health",
              message: `Apple Health history import skipped (${days} days): not signed in.`,
              detail: { days, mode },
            });
          }
          return { message: "Sign in with Google before importing Apple Health.", total: 0, workouts: 0 };
        }
        const result = await syncHealthHistory(db, days);
        setRefreshToken((token) => token + 1);
        return { message: result.message, total: result.records, workouts: result.workouts };
      },
      scanMealPhotos: async (announceEmpty = false) => {
        if (!db || mode !== "account" || !photoConsent) return "";
        if (sessionExpired) return announceEmpty ? "Sign in again to keep importing meal photos." : "";
        setPhotoScan((current) => ({ ...current, active: true, message: null }));
        const result = await runPass({ reason: "manual", active: AppState.currentState === "active" });
        const message = result.photos?.message ?? "";
        setPhotoScan({ active: false, message: message || null, access: result.photos?.access ?? null });
        return !message || (!announceEmpty && (result.photos?.counts.meals ?? 0) === 0) ? "" : message;
      },
      logWeight: async (localDate, weightKg) => {
        if (!db) return;
        await writeWeightKg(db, localDate, weightKg);
        if (mode === "account") {
          await queueWeight(db, localDate, weightKg);
          await refreshPending(db);
          void sync(db, true);
        }
        setRefreshToken((token) => token + 1);
      },
    }),
    [account, calorieNotice, db, focusDate, goals, health, lastSyncedAt, mode, pending, photoConsent, photoScan, refreshToken, sessionExpired, syncError, syncing],
  );

  return <StoreContext.Provider value={value}>{children}</StoreContext.Provider>;
}

export function useStore(): Store {
  const store = useContext(StoreContext);
  if (!store) throw new Error("useStore must be used inside StoreProvider");
  return store;
}

export { AuthCancelled };
