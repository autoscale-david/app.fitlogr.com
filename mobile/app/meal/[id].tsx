import { useEffect, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import { router, useLocalSearchParams } from "expo-router";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import * as Crypto from "expo-crypto";
import {
  applyCalorieMultiplier,
  applyExactCalories,
  applyMacroSplit,
  formatKcal,
  fractionsFromGrams,
  mealFormSnapshot,
  rollupMealTotals,
  round1,
  scaledGrams,
  scaledQuantity,
  type MacroFractions,
} from "@fitlogr/shared";
import { FoodEditCard } from "../../components/FoodEditCard";
import { MealPhoto, MealPhotoGallery } from "../../components/MealPhoto";
import type { MealItemRecord, MealRecord } from "../../services/db";
import { atLocalTime, formatHeading, localDateISO } from "../../services/dates";
import { randomUuid } from "../../services/encoding";
import { useScreenRefresh } from "../../hooks/useScreenRefresh";
import { primeMealPhotos } from "../../services/photos/resolveDisplay";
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
  const [photoIds, setPhotoIds] = useState<string[]>([]);
  const [photoUrls, setPhotoUrls] = useState<string[]>([]);
  const [aiMeal, setAiMeal] = useState(false);
  const [pendingCreate, setPendingCreate] = useState(creating);
  const [ready, setReady] = useState(creating);
  const [localDate, setLocalDate] = useState(rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : localDateISO());
  const [eatenAt, setEatenAt] = useState<string | null>(null);
  const [draggingSlider, setDraggingSlider] = useState(false);
  const [swipingRow, setSwipingRow] = useState(false);
  const [activeSwipeId, setActiveSwipeId] = useState<string | null>(null);
  const dragCount = useRef(0);
  const swipeCount = useRef(0);
  const formBaseline = useRef("");
  const serverUpdatedAt = useRef<string | null>(null);
  const loadedMealType = useRef<string | undefined>(undefined);
  const { refreshControl } = useScreenRefresh();

  useEffect(() => {
    if (creating || !mealId) return;
    let cancelled = false;
    void store.readMeal(mealId).then(async (meal) => {
      if (cancelled || !meal) return;
      await primeMealPhotos([meal]).catch(() => undefined);
      if (cancelled) return;
      const drafts = draftsForMeal(meal, mealId);
      formBaseline.current = mealFormSnapshot(meal.name, committedFoods(drafts));
      serverUpdatedAt.current = meal.updatedAt ?? null;
      loadedMealType.current = meal.mealType;
      setName(meal.name);
      setItems(drafts);
      setPhotoId(meal.photoId ?? null);
      setPhotoIds(meal.photoIds?.length ? meal.photoIds : meal.photoId ? [meal.photoId] : []);
      setPhotoUrls(meal.photoUrls ?? []);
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
  const canSave = !saving && ready && (!creating || hasContent);

  function onDragChange(active: boolean) {
    dragCount.current = Math.max(0, dragCount.current + (active ? 1 : -1));
    setDraggingSlider(dragCount.current > 0);
    if (active) setActiveSwipeId(null);
  }

  function onSwipeLock(active: boolean) {
    swipeCount.current = Math.max(0, swipeCount.current + (active ? 1 : -1));
    setSwipingRow(swipeCount.current > 0);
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

  function deleteItem(id: string) {
    setItems((current) => current.filter((item) => item.id !== id));
    setOpenIds((current) => {
      if (!(id in current)) return current;
      const next = { ...current };
      delete next[id];
      return next;
    });
    setActiveSwipeId((current) => (current === id ? null : current));
  }

  async function save() {
    if (!canSave || (!creating && !mealId)) return;
    if (!creating && mealFormSnapshot(name, committedFoods(items)) === formBaseline.current) {
      router.back();
      return;
    }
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
      mealType: loadedMealType.current,
      photoId,
      items: mealItems,
    };
    try {
      await store.saveMeal(meal, pendingCreate || creating, {
        userEdited: true,
        baseUpdatedAt: serverUpdatedAt.current,
      });
      router.back();
    } catch (error) {
      setSaving(false);
      Alert.alert("Meal not saved", error instanceof Error ? error.message : "Try again.");
    }
  }

  const galleryIds = photoIds.length > 0 ? photoIds : photoId ? [photoId] : [];
  const removeAction = mealRemoveAction({ photoId, photoCount: galleryIds.length });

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
      scrollEnabled={!draggingSlider && !swipingRow}
      automaticallyAdjustKeyboardInsets
      refreshControl={refreshControl}
    >
      <View style={styles.header}>
        <View style={styles.headerText}>
          <Text style={styles.title}>{creating ? "Add Meal" : "Edit Meal"}</Text>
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
          {galleryIds.length > 1 ? (
            <MealPhotoGallery photoIds={galleryIds} photoUrls={photoUrls} mealId={mealId} localDate={localDate} eatenAt={eatenAt} />
          ) : null}
          <View style={styles.summary}>
            {galleryIds.length === 1 && photoId ? (
              <MealPhoto photoId={photoId} photoUrls={photoUrls} mealId={mealId} localDate={localDate} eatenAt={eatenAt} size={84} radius={18} />
            ) : null}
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
            <FoodEditCard
              key={item.id}
              item={item}
              expanded={item.id in openIds ? openIds[item.id] : index === 0}
              aiMeal={aiMeal}
              activeSwipeId={activeSwipeId}
              onToggle={() => toggle(item.id, index)}
              onName={(value) => updateItem(item.id, (current) => ({ ...current, name: value }))}
              onDelete={() => deleteItem(item.id)}
              onMultiplier={(multiplier) => updateItem(item.id, (current) => withMultiplier(current, multiplier))}
              onSplit={(left, right) => updateItem(item.id, (current) => withSplit(current, left, right))}
              onExactCalories={(calories) => updateItem(item.id, (current) => withExactCalories(current, calories))}
              onDragChange={onDragChange}
              onSwipeLock={onSwipeLock}
              onSwipeOpen={setActiveSwipeId}
            />
          ))}
          {items.length === 0 ? <Text style={styles.emptyFoods}>No foods in this meal.</Text> : null}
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

function withExactCalories(item: FoodDraft, caloriesKcal: number): FoodDraft {
  const next = applyExactCalories(
    item.base,
    { caloriesKcal: item.caloriesKcal, proteinG: item.proteinG, carbsG: item.carbsG, fatG: item.fatG },
    caloriesKcal,
    item.fractions,
    item.splitEdited,
  );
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

function committedFoods(drafts: FoodDraft[]) {
  return drafts.map((item) => ({
    id: item.id,
    name: (item.name.trim() || "Food").slice(0, 120),
    quantity: clampQuantity(item.quantity),
    caloriesKcal: round1(clamp(item.caloriesKcal, 0, 20000)),
    proteinG: round1(clamp(item.proteinG, 0, 2000)),
    carbsG: round1(clamp(item.carbsG, 0, 2000)),
    fatG: round1(clamp(item.fatG, 0, 2000)),
  }));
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
  emptyFoods: { color: colors.muted, marginTop: 12, fontSize: 15 },
  hint: { color: colors.muted, textAlign: "center", marginTop: 14, fontSize: 13 },
  delete: { marginTop: 28, alignItems: "center", paddingVertical: 12 },
  deleteText: { color: colors.fat, fontWeight: "700", fontSize: 16 },
});
