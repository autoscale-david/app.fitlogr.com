import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import * as Crypto from "expo-crypto";
import {
  applyCalorieMultiplier,
  applyMacroSplit,
  formatKcal,
  fractionsFromGrams,
  rollupMealTotals,
  round1,
  scaledGrams,
  scaledQuantity,
  type MacroFractions,
} from "@fitlogr/shared";
import { CalorieMultiplierSlider, MacroSplitSlider } from "../../components/MealSliders";
import { MealPhoto } from "../../components/MealPhoto";
import type { MealItemRecord, MealRecord } from "../../services/db";
import { atLocalTime, formatHeading, localDateISO } from "../../services/dates";
import { randomUuid } from "../../services/encoding";
import { mealRemoveAction } from "../../services/mealActions";
import { useStore } from "../../services/store";
import { colors } from "../../theme";

interface MacroBase {
  caloriesKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  quantity: number;
  estimatedGrams: number | null;
}

interface FoodDraft {
  id: string;
  name: string;
  originalName: string;
  quantity: number;
  unit: string;
  estimatedGrams: number | null;
  caloriesKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  base: MacroBase;
  fractions: MacroFractions;
  splitEdited: boolean;
  loadedEdited: boolean;
}

const ITEM_ID = /^[A-Za-z0-9_-]{8,80}$/;

export default function MealScreen() {
  const insets = useSafeAreaInsets();
  const store = useStore();
  const params = useLocalSearchParams<{ id: string | string[]; date?: string | string[] }>();
  const mealId = (Array.isArray(params.id) ? params.id[0] : params.id) ?? "";
  const rawDate = Array.isArray(params.date) ? params.date[0] : params.date;
  const creating = mealId === "new";
  const [name, setName] = useState("");
  const [saving, setSaving] = useState(false);
  const [items, setItems] = useState<FoodDraft[]>(() => (creating ? [blankDraft()] : []));
  const [openIds, setOpenIds] = useState<Record<string, boolean>>({});
  const [photoId, setPhotoId] = useState<string | null>(null);
  const [aiMeal, setAiMeal] = useState(false);
  const [pendingCreate, setPendingCreate] = useState(creating);
  const [ready, setReady] = useState(creating);
  const [localDate, setLocalDate] = useState(rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : localDateISO());
  const [eatenAt, setEatenAt] = useState<string | null>(null);
  const [draggingSlider, setDraggingSlider] = useState(false);
  const dragCount = useRef(0);

  useEffect(() => {
    if (creating || !mealId) return;
    let cancelled = false;
    void store.readMeal(mealId).then((meal) => {
      if (cancelled || !meal) return;
      setName(meal.name);
      setItems(draftsForMeal(meal, mealId));
      setPhotoId(meal.photoId ?? null);
      setAiMeal(meal.badge === "ai");
      setPendingCreate(meal.pendingCreate);
      setLocalDate(meal.localDate);
      setEatenAt(meal.eatenAt);
      setReady(true);
    });
    return () => {
      cancelled = true;
    };
    // Load once. `store` changes identity as sync state updates and must not reset the form.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [creating, mealId]);

  const totals = rollupMealTotals(items);
  const hasContent = name.trim() !== "" || totals.caloriesKcal > 0 || items.some((item) => item.name.trim() !== "");
  const canSave = !saving && ready && items.length > 0 && (!creating || hasContent);

  function onDragChange(active: boolean) {
    dragCount.current = Math.max(0, dragCount.current + (active ? 1 : -1));
    setDraggingSlider(dragCount.current > 0);
  }

  function updateItem(id: string, patch: (item: FoodDraft) => FoodDraft) {
    setItems((current) => current.map((item) => (item.id === id ? patch(item) : item)));
  }

  function toggle(id: string, index: number) {
    setOpenIds((current) => {
      const open = id in current ? current[id] : index === 0;
      return { ...current, [id]: !open };
    });
  }

  async function save() {
    if (!canSave || (!creating && !mealId)) return;
    setSaving(true);
    const mealItems: MealItemRecord[] = [];
    for (const item of items) {
      mealItems.push({
        id: ITEM_ID.test(item.id) ? item.id : randomUuid(await Crypto.getRandomBytesAsync(16)),
        name: (item.name.trim() || "Food").slice(0, 120),
        quantity: clampQuantity(item.quantity),
        unit: (item.unit.trim() || "serving").slice(0, 30),
        estimatedGrams: clampGrams(item.estimatedGrams),
        caloriesKcal: round1(clamp(item.caloriesKcal, 0, 20000)),
        proteinG: round1(clamp(item.proteinG, 0, 2000)),
        carbsG: round1(clamp(item.carbsG, 0, 2000)),
        fatG: round1(clamp(item.fatG, 0, 2000)),
        isUserEdited: true,
      });
    }
    const rolled = rollupMealTotals(mealItems);
    const meal: MealRecord = {
      id: creating ? randomUuid(await Crypto.getRandomBytesAsync(16)) : mealId,
      localDate,
      name: (name.trim() || "Meal").slice(0, 120),
      eatenAt: eatenAt ?? atLocalTime(localDate, new Date().getHours(), new Date().getMinutes()),
      caloriesKcal: rolled.caloriesKcal,
      proteinG: rolled.proteinG,
      carbsG: rolled.carbsG,
      fatG: rolled.fatG,
      badge: "edited",
      photoId,
      items: mealItems,
    };
    try {
      await store.saveMeal(meal, pendingCreate || creating);
      router.back();
    } catch (error) {
      setSaving(false);
      Alert.alert("Meal not saved", error instanceof Error ? error.message : "Try again.");
    }
  }

  const removeAction = mealRemoveAction({ photoId });

  function remove() {
    Alert.alert(removeAction.confirmTitle, removeAction.confirmMessage, [
      { text: "Cancel", style: "cancel" },
      {
        text: removeAction.confirmButtonLabel,
        style: "destructive",
        onPress: () => {
          void store.deleteMeal(mealId, pendingCreate, photoId).then(() => router.back());
        },
      },
    ]);
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={{ paddingTop: insets.top + 12, paddingHorizontal: 16, paddingBottom: insets.bottom + 28 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      scrollEnabled={!draggingSlider}
      automaticallyAdjustKeyboardInsets
    >
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title}>{creating ? "Add meal" : "Edit meal"}</Text>
          <Text style={styles.date}>{formatHeading(localDate)}</Text>
        </View>
        <Pressable
          onPress={() => void save()}
          disabled={!canSave}
          hitSlop={10}
          accessibilityRole="button"
          accessibilityLabel="Done"
          accessibilityState={{ disabled: !canSave, busy: saving }}
        >
          <Text style={[styles.done, !canSave && styles.doneDisabled]}>{saving ? "Saving…" : "Done"}</Text>
        </Pressable>
      </View>
      {!ready ? null : (
        <>
          <View style={styles.summary}>
            {photoId ? <MealPhoto photoId={photoId} size={84} radius={18} /> : null}
            <View style={styles.summaryBody}>
              <TextInput
                value={name}
                onChangeText={setName}
                placeholder="Meal name"
                placeholderTextColor={colors.faint}
                style={styles.nameInput}
                multiline
                maxLength={120}
                accessibilityLabel="Meal name"
              />
              <Text style={styles.total}>{formatKcal(totals.caloriesKcal)} kcal total</Text>
            </View>
          </View>
          <Text style={styles.section}>Foods</Text>
          {items.map((item, index) => (
            <FoodCard
              key={item.id}
              item={item}
              expanded={item.id in openIds ? openIds[item.id] : index === 0}
              aiMeal={aiMeal}
              onToggle={() => toggle(item.id, index)}
              onName={(value) => updateItem(item.id, (current) => ({ ...current, name: value }))}
              onMultiplier={(multiplier) => updateItem(item.id, (current) => withMultiplier(current, multiplier))}
              onSplit={(left, right) => updateItem(item.id, (current) => withSplit(current, left, right))}
              onDragChange={onDragChange}
            />
          ))}
          {creating && !canSave && !saving ? <Text style={styles.hint}>Enter a name or calories to save.</Text> : null}
          {creating ? null : (
            <Pressable style={styles.delete} onPress={remove} accessibilityRole="button" accessibilityLabel={removeAction.buttonLabel}>
              <Text style={styles.deleteText}>{removeAction.buttonLabel}</Text>
            </Pressable>
          )}
        </>
      )}
    </ScrollView>
  );
}

function FoodCard({
  item,
  expanded,
  aiMeal,
  onToggle,
  onName,
  onMultiplier,
  onSplit,
  onDragChange,
}: {
  item: FoodDraft;
  expanded: boolean;
  aiMeal: boolean;
  onToggle: () => void;
  onName: (value: string) => void;
  onMultiplier: (multiplier: number) => void;
  onSplit: (left: number, right: number) => void;
  onDragChange: (dragging: boolean) => void;
}) {
  const status = itemStatus(item, aiMeal);
  const kcal = `${formatKcal(item.caloriesKcal)} kcal`;
  return (
    <View style={styles.card}>
      {expanded ? (
        <View style={styles.expandedHeader}>
          <TextInput
            value={item.name}
            onChangeText={onName}
            placeholder="Food"
            placeholderTextColor={colors.faint}
            style={styles.foodInput}
            multiline
            maxLength={120}
            accessibilityLabel="Food name"
          />
          {status ? <EstimatePill status={status} /> : null}
          <Pressable onPress={onToggle} hitSlop={10} style={styles.chevronHit} accessibilityRole="button" accessibilityLabel="Collapse food">
            <Ionicons name="chevron-up" size={18} color={colors.muted} />
          </Pressable>
        </View>
      ) : (
        <Pressable onPress={onToggle} style={styles.collapsed} accessibilityRole="button" accessibilityLabel="Expand food" accessibilityState={{ expanded: false }}>
          <View style={styles.collapsedLeft}>
            <Text style={styles.foodName} numberOfLines={1}>
              {item.name.trim() || "Food"}
            </Text>
            {status ? <EstimatePill status={status} /> : null}
          </View>
          <View style={styles.collapsedKcal}>
            <Text style={styles.kcal} numberOfLines={1}>
              {kcal}
            </Text>
            <MiniBar fractions={item.fractions} />
          </View>
          <Ionicons name="chevron-down" size={18} color={colors.muted} />
        </Pressable>
      )}
      {expanded ? (
        <>
          <CalorieMultiplierSlider
            baselineKcal={item.base.caloriesKcal}
            caloriesKcal={item.caloriesKcal}
            onChange={onMultiplier}
            onDragChange={onDragChange}
          />
          <MacroSplitSlider
            caloriesKcal={item.caloriesKcal}
            fractions={item.fractions}
            proteinG={item.proteinG}
            carbsG={item.carbsG}
            fatG={item.fatG}
            onChange={onSplit}
            onDragChange={onDragChange}
          />
        </>
      ) : null}
    </View>
  );
}

function EstimatePill({ status }: { status: "ai" | "edited" }) {
  const ai = status === "ai";
  return (
    <View style={[styles.pill, ai ? styles.pillAi : styles.pillEdited]}>
      <Text style={[styles.pillText, ai ? styles.pillTextAi : styles.pillTextEdited]}>{ai ? "AI estimate" : "Edited"}</Text>
    </View>
  );
}

function MiniBar({ fractions }: { fractions: MacroFractions }) {
  const segments = [
    { share: fractions.protein, color: colors.protein },
    { share: fractions.carbs, color: colors.carbs },
    { share: fractions.fat, color: colors.fat },
  ];
  return (
    <View style={styles.miniTrack}>
      {segments.map((segment) =>
        segment.share > 0.001 ? <View key={segment.color} style={{ flex: segment.share, backgroundColor: segment.color }} /> : null,
      )}
    </View>
  );
}

function itemStatus(item: FoodDraft, aiMeal: boolean): "ai" | "edited" | null {
  const changed = item.loadedEdited || item.splitEdited || item.name.trim() !== item.originalName.trim() || !sameAmounts(item);
  if (changed) return "edited";
  if (aiMeal) return "ai";
  return null;
}

function sameAmounts(item: FoodDraft): boolean {
  return (
    round1(item.caloriesKcal) === round1(item.base.caloriesKcal) &&
    round1(item.proteinG) === round1(item.base.proteinG) &&
    round1(item.carbsG) === round1(item.base.carbsG) &&
    round1(item.fatG) === round1(item.base.fatG)
  );
}

function withMultiplier(item: FoodDraft, multiplier: number): FoodDraft {
  const next = applyCalorieMultiplier(item.base, multiplier, item.fractions, item.splitEdited);
  return {
    ...item,
    caloriesKcal: next.caloriesKcal,
    proteinG: next.proteinG,
    carbsG: next.carbsG,
    fatG: next.fatG,
    quantity: scaledQuantity(item.base.quantity, item.base.caloriesKcal, next.caloriesKcal),
    estimatedGrams: scaledGrams(item.base.estimatedGrams, item.base.caloriesKcal, next.caloriesKcal),
  };
}

function withSplit(item: FoodDraft, left: number, right: number): FoodDraft {
  const next = applyMacroSplit(item.caloriesKcal, left, right);
  return {
    ...item,
    caloriesKcal: next.caloriesKcal,
    proteinG: next.proteinG,
    carbsG: next.carbsG,
    fatG: next.fatG,
    fractions: next.fractions,
    splitEdited: true,
  };
}

function draftsForMeal(meal: MealRecord, mealId: string): FoodDraft[] {
  if (meal.items && meal.items.length > 0) return meal.items.map((item) => toDraft(item));
  return [
    toDraft({
      id: itemIdForMeal(mealId),
      name: meal.name,
      quantity: 1,
      unit: "serving",
      estimatedGrams: null,
      caloriesKcal: meal.caloriesKcal,
      proteinG: meal.proteinG,
      carbsG: meal.carbsG,
      fatG: meal.fatG,
      isUserEdited: false,
    }),
  ];
}

function blankDraft(): FoodDraft {
  return toDraft({
    id: temporaryId(),
    name: "",
    quantity: 1,
    unit: "serving",
    estimatedGrams: null,
    caloriesKcal: 0,
    proteinG: 0,
    carbsG: 0,
    fatG: 0,
    isUserEdited: false,
  });
}

function toDraft(item: {
  id: string;
  name: string;
  quantity: number;
  unit: string;
  estimatedGrams: number | null;
  caloriesKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  isUserEdited: boolean;
}): FoodDraft {
  const quantity = item.quantity > 0 ? item.quantity : 1;
  const estimatedGrams = item.estimatedGrams != null && item.estimatedGrams > 0 ? item.estimatedGrams : null;
  return {
    id: item.id,
    name: item.name,
    originalName: item.name,
    quantity,
    unit: item.unit || "serving",
    estimatedGrams,
    caloriesKcal: item.caloriesKcal,
    proteinG: item.proteinG,
    carbsG: item.carbsG,
    fatG: item.fatG,
    base: {
      caloriesKcal: item.caloriesKcal,
      proteinG: item.proteinG,
      carbsG: item.carbsG,
      fatG: item.fatG,
      quantity,
      estimatedGrams,
    },
    fractions: fractionsFromGrams(item.proteinG, item.carbsG, item.fatG),
    splitEdited: false,
    loadedEdited: item.isUserEdited,
  };
}

function temporaryId(): string {
  const cryptoObj = globalThis.crypto;
  if (cryptoObj?.getRandomValues) return randomUuid(cryptoObj.getRandomValues(new Uint8Array(16)));
  return `item-${Date.now().toString(36)}${Math.floor(Math.random() * 1e8).toString(36)}`;
}

function itemIdForMeal(mealId: string): string {
  const candidate = `${mealId}-item`;
  return ITEM_ID.test(candidate) ? candidate : temporaryId();
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

function clampQuantity(value: number): number {
  const quantity = Number.isFinite(value) && value > 0 ? value : 1;
  return Math.min(Math.max(Math.round(quantity * 100) / 100, 0.01), 1000);
}

function clampGrams(value: number | null): number | null {
  if (value == null || !Number.isFinite(value) || value <= 0) return null;
  return Math.min(value, 5000);
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  header: { flexDirection: "row", alignItems: "flex-start", justifyContent: "space-between", gap: 12 },
  headerText: { flex: 1 },
  title: { color: colors.text, fontSize: 32, fontWeight: "800", letterSpacing: -0.4 },
  date: { color: colors.muted, marginTop: 2, fontSize: 16 },
  done: { color: colors.green, fontSize: 17, fontWeight: "700", paddingTop: 6 },
  doneDisabled: { opacity: 0.35 },
  summary: { flexDirection: "row", alignItems: "flex-start", gap: 12, marginTop: 18 },
  summaryBody: { flex: 1 },
  nameInput: {
    backgroundColor: "#222428",
    color: colors.text,
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    minHeight: 72,
    fontSize: 16,
    lineHeight: 22,
    textAlignVertical: "top",
  },
  total: { color: colors.muted, fontSize: 16, fontWeight: "600", marginTop: 10 },
  section: { color: colors.muted, fontSize: 16, fontWeight: "700", marginTop: 26, marginBottom: 2 },
  card: { marginTop: 10, backgroundColor: "#17191B", borderRadius: 22, paddingHorizontal: 16, paddingVertical: 14 },
  expandedHeader: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  foodInput: { flex: 1, color: colors.text, fontSize: 18, lineHeight: 24, fontWeight: "700", padding: 0, margin: 0, textAlignVertical: "top" },
  chevronHit: { paddingTop: 3 },
  collapsed: { flexDirection: "row", alignItems: "center", gap: 10 },
  collapsedLeft: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  foodName: { flexShrink: 1, color: colors.text, fontSize: 17, fontWeight: "700" },
  collapsedKcal: { alignItems: "flex-end", gap: 6 },
  kcal: { color: colors.text, fontSize: 16, fontWeight: "800" },
  miniTrack: { width: 68, height: 5, borderRadius: 3, overflow: "hidden", flexDirection: "row", backgroundColor: "#2A2D31" },
  pill: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, flexShrink: 0 },
  pillAi: { backgroundColor: "#143226" },
  pillEdited: { backgroundColor: "#2A2D31" },
  pillText: { fontSize: 12, fontWeight: "700" },
  pillTextAi: { color: colors.green },
  pillTextEdited: { color: colors.muted },
  hint: { color: colors.muted, textAlign: "center", marginTop: 14, fontSize: 13 },
  delete: { marginTop: 28, alignItems: "center", paddingVertical: 12 },
  deleteText: { color: colors.fat, fontWeight: "700", fontSize: 16 },
});
