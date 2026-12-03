import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  balanceSummary,
  buildReviewBuckets,
  canStepReviewForward,
  energySummary,
  foodMacroAverages,
  foodSummary,
  formatReviewRange,
  REVIEW_SPANS,
  reviewWindow,
  stepReviewWindow,
  type ReviewDay,
  type ReviewSpan,
} from "@fitlogr/shared";
import { SessionExpiredBanner } from "../../components/AccountBanners";
import { CalorieBalanceCard, EnergyBurnCard, FoodConsumptionCard, WeightCard } from "../../components/ReviewCharts";
import { useScreenRefresh } from "../../hooks/useScreenRefresh";
import { localDateISO } from "../../services/dates";
import { AuthCancelled, useStore } from "../../services/store";

const SPAN_LABEL: Record<ReviewSpan, string> = {
  "7d": "7 days",
  "30d": "30 days",
  "3m": "3 months",
  "12m": "12 months",
};

export default function ReviewScreen() {
  const insets = useSafeAreaInsets();
  const store = useStore();
  const today = localDateISO();
  const [span, setSpan] = useState<ReviewSpan>("7d");
  const [end, setEnd] = useState(today);
  const [view, setView] = useState<{ key: string; days: ReviewDay[] } | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const storeRef = useRef(store);
  storeRef.current = store;
  const { refreshControl } = useScreenRefresh();

  const range = reviewWindow(span, end > today ? today : end);
  const key = `${range.span}:${range.start}:${range.end}`;
  const canForward = canStepReviewForward(range, today);
  const days = view?.key === key ? view.days : null;

  useEffect(() => {
    const current = storeRef.current;
    if (!current.ready || !current.goals) return;
    let cancelled = false;
    void current
      .loadReviewDays(range.start, range.end, today)
      .then((next) => {
        if (!cancelled) setView({ key, days: next });
      })
      .catch(() => {
        if (!cancelled) setView({ key, days: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [key, range.end, range.start, store.ready, store.refreshToken, store.goals, today]);

  function step(direction: -1 | 1) {
    setEnd(stepReviewWindow(range, direction, today).end);
  }

  const buckets = days ? buildReviewBuckets(days, span) : [];
  const balance = days ? balanceSummary(days) : null;
  const food = days ? foodSummary(days) : null;
  const macros = days ? foodMacroAverages(days, range) : null;
  const energy = days ? energySummary(days) : null;

  return (
    <View style={[styles.screen, { paddingTop: insets.top + 8 }]}>
      <View style={styles.header}>
        <View style={styles.topRow}>
          <Text style={styles.title} accessibilityRole="header">
            Review
          </Text>
          <View style={styles.segment}>
            {REVIEW_SPANS.map((item) => {
              const active = item === span;
              return (
                <Pressable
                  key={item}
                  onPress={() => setSpan(item)}
                  style={[styles.segmentItem, active && styles.segmentItemOn]}
                  accessibilityRole="button"
                  accessibilityLabel={SPAN_LABEL[item]}
                  accessibilityState={{ selected: active }}
                >
                  <Text style={[styles.segmentText, active && styles.segmentTextOn]}>{item}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>
        <View style={styles.stepper}>
          <Pressable onPress={() => step(-1)} hitSlop={12} accessibilityRole="button" accessibilityLabel="Earlier range">
            <Ionicons name="chevron-back" size={20} color="#C5CAD0" />
          </Pressable>
          <Text style={styles.range} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}>
            {formatReviewRange(range)}
          </Text>
          <Pressable
            onPress={() => step(1)}
            disabled={!canForward}
            hitSlop={12}
            accessibilityRole="button"
            accessibilityLabel="Later range"
            accessibilityState={{ disabled: !canForward }}
          >
            <Ionicons name="chevron-forward" size={20} color={canForward ? "#C5CAD0" : "#3A3D42"} />
          </Pressable>
        </View>
      </View>

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.content}
        refreshControl={refreshControl}
      >
        <SessionExpiredBanner
          visible={store.sessionExpired}
          busy={reconnecting}
          onSignIn={() => {
            setReconnecting(true);
            store
              .signIn()
              .catch((error: unknown) => {
                if (error instanceof AuthCancelled) return;
              })
              .finally(() => setReconnecting(false));
          }}
        />
        {!days || !balance || !food || !macros || !energy ? (
          <ActivityIndicator color={MINT} style={styles.spinner} />
        ) : (
          <>
            <CalorieBalanceCard buckets={buckets} summary={balance} />
            <FoodConsumptionCard buckets={buckets} summary={food} macros={macros} />
            <EnergyBurnCard buckets={buckets} summary={energy} />
            <WeightCard days={days} buckets={buckets} />
          </>
        )}
      </ScrollView>
    </View>
  );
}

const MINT = "#3DDE86";

const styles = StyleSheet.create({
  screen: { backgroundColor: "#000000", flex: 1 },
  header: { backgroundColor: "#000000", paddingBottom: 6, paddingHorizontal: 16 },
  topRow: { alignItems: "center", flexDirection: "row", justifyContent: "space-between", gap: 12 },
  title: { color: "#FFFFFF", flexShrink: 1, fontSize: 34, fontWeight: "800", letterSpacing: -0.6 },
  segment: { backgroundColor: "#1C1E22", borderRadius: 999, flexDirection: "row", padding: 3 },
  segmentItem: { borderRadius: 999, paddingHorizontal: 10, paddingVertical: 5 },
  segmentItemOn: { backgroundColor: "#163524" },
  segmentText: { color: "#8E939A", fontSize: 13, fontWeight: "700" },
  segmentTextOn: { color: MINT },
  stepper: { alignItems: "center", flexDirection: "row", gap: 14, justifyContent: "center", marginTop: 14 },
  range: { color: "#E6E8EB", flexShrink: 1, fontSize: 15, fontVariant: ["tabular-nums"], fontWeight: "600" },
  scroll: { flex: 1 },
  content: { paddingBottom: 28, paddingHorizontal: 16 },
  spinner: { marginTop: 48 },
});
