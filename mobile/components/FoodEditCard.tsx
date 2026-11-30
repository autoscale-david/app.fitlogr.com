import { useEffect, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, Text, TextInput, View, type PanResponderGestureState } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { commitFoodName, foodItemEdited, formatKcal, type MacroFractions } from "@fitlogr/shared";
import { CalorieMultiplierSlider, MacroSplitSlider } from "./MealSliders";
import { colors } from "../theme";

const REVEAL = 116;

export interface FoodEditItem {
  id: string;
  name: string;
  originalName: string;
  caloriesKcal: number;
  proteinG: number;
  carbsG: number;
  fatG: number;
  base: {
    caloriesKcal: number;
    proteinG: number;
    carbsG: number;
    fatG: number;
  };
  fractions: MacroFractions;
}

export function FoodEditCard({
  item,
  expanded,
  aiMeal,
  activeSwipeId,
  onToggle,
  onName,
  onDelete,
  onMultiplier,
  onSplit,
  onExactCalories,
  onDragChange,
  onSwipeLock,
  onSwipeOpen,
}: {
  item: FoodEditItem;
  expanded: boolean;
  aiMeal: boolean;
  activeSwipeId: string | null;
  onToggle: () => void;
  onName: (value: string) => void;
  onDelete: () => void;
  onMultiplier: (multiplier: number) => void;
  onSplit: (left: number, right: number) => void;
  onExactCalories: (caloriesKcal: number) => void;
  onDragChange: (dragging: boolean) => void;
  onSwipeLock: (active: boolean) => void;
  onSwipeOpen: (id: string | null) => void;
}) {
  const translate = useRef(new Animated.Value(0)).current;
  const offset = useRef(0);
  const dragOrigin = useRef(0);
  const opened = useRef(false);
  const [open, setOpen] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [nameDraft, setNameDraft] = useState(item.name);
  const nameDraftRef = useRef(item.name);
  const finishing = useRef(false);
  const locked = useRef(false);
  const draggingSwipe = useRef(false);
  const renamingRef = useRef(false);
  const itemIdRef = useRef(item.id);
  const onToggleRef = useRef(onToggle);
  const onSwipeLockRef = useRef(onSwipeLock);
  const onSwipeOpenRef = useRef(onSwipeOpen);
  itemIdRef.current = item.id;
  onToggleRef.current = onToggle;
  onSwipeLockRef.current = onSwipeLock;
  onSwipeOpenRef.current = onSwipeOpen;
  renamingRef.current = renaming;

  useEffect(() => {
    const id = translate.addListener(({ value }) => {
      offset.current = value;
    });
    return () => translate.removeListener(id);
  }, [translate]);

  function setSwipeLock(active: boolean) {
    if (locked.current === active) return;
    locked.current = active;
    onSwipeLockRef.current(active);
  }

  function snap(next: boolean) {
    opened.current = next;
    setOpen(next);
    setSwipeLock(false);
    Animated.spring(translate, {
      toValue: next ? -REVEAL : 0,
      useNativeDriver: false,
      bounciness: 0,
      speed: 22,
    }).start();
  }

  function closeNow() {
    if (!opened.current && offset.current === 0) return;
    opened.current = false;
    setOpen(false);
    setSwipeLock(false);
    translate.setValue(0);
    onSwipeOpenRef.current(null);
  }

  useEffect(() => {
    if (activeSwipeId === item.id || !opened.current) return;
    snap(false);
  }, [activeSwipeId, item.id]);

  function finishRename() {
    if (finishing.current) return;
    finishing.current = true;
    const next = commitFoodName(item.name, nameDraftRef.current);
    if (next !== item.name) onName(next);
    setRenaming(false);
  }

  function startRename() {
    closeNow();
    finishing.current = false;
    nameDraftRef.current = item.name;
    setNameDraft(item.name);
    setRenaming(true);
  }

  function onHeaderPress() {
    if (opened.current) {
      snap(false);
      onSwipeOpenRef.current(null);
      return;
    }
    onToggleRef.current();
  }

  const pan = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => false,
      onMoveShouldSetPanResponder: (_, gesture) => claimSwipe(gesture),
      onMoveShouldSetPanResponderCapture: (_, gesture) => claimSwipe(gesture),
      onPanResponderTerminationRequest: () => !draggingSwipe.current,
      onPanResponderGrant: () => {
        draggingSwipe.current = true;
        setSwipeLock(true);
        dragOrigin.current = offset.current;
        translate.stopAnimation();
      },
      onPanResponderMove: (_, gesture) => {
        const next = Math.min(0, Math.max(-REVEAL, dragOrigin.current + gesture.dx));
        translate.setValue(next);
      },
      onPanResponderRelease: (_, gesture) => {
        draggingSwipe.current = false;
        const projected = Math.min(0, Math.max(-REVEAL, dragOrigin.current + gesture.dx));
        const shouldOpen = gesture.vx < -0.35 || (gesture.vx <= 0.35 && projected <= -REVEAL * 0.45);
        snap(shouldOpen);
        onSwipeOpenRef.current(shouldOpen ? itemIdRef.current : null);
      },
      onPanResponderTerminate: () => {
        draggingSwipe.current = false;
        snap(opened.current);
      },
    }),
  ).current;

  function claimSwipe(gesture: PanResponderGestureState): boolean {
    if (renamingRef.current) return false;
    if (Math.abs(gesture.dx) < 12 || Math.abs(gesture.dx) < Math.abs(gesture.dy) * 1.15) return false;
    if (gesture.dx < 0) return true;
    return opened.current || offset.current < -8;
  }

  function onSliderDrag(active: boolean) {
    if (active) closeNow();
    onDragChange(active);
  }

  const status = foodItemEdited(item.name, item.originalName, item, item.base) ? "edited" : aiMeal ? "ai" : null;
  const kcal = `${formatKcal(item.caloriesKcal)} kcal`;

  return (
    <View style={styles.card}>
      <Animated.View style={[styles.swipeRow, { transform: [{ translateX: translate }] }]}>
        <View style={styles.face}>
          {renaming ? (
            <View style={styles.header}>
              <TextInput
                value={nameDraft}
                onChangeText={(value) => {
                  nameDraftRef.current = value;
                  setNameDraft(value);
                }}
                onBlur={finishRename}
                onSubmitEditing={finishRename}
                placeholder="Food"
                placeholderTextColor={colors.faint}
                style={styles.nameInput}
                autoFocus
                selectTextOnFocus
                blurOnSubmit
                returnKeyType="done"
                maxLength={120}
                accessibilityLabel="Food name"
              />
              <Pressable onPressIn={finishRename} hitSlop={8} accessibilityRole="button" accessibilityLabel="Save name">
                <Ionicons name="checkmark" size={22} color={colors.green} />
              </Pressable>
              {status ? <EstimatePill status={status} /> : null}
              <Pressable onPress={onToggle} hitSlop={10} accessibilityRole="button" accessibilityLabel={expanded ? "Collapse food" : "Expand food"}>
                <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={colors.muted} />
              </Pressable>
            </View>
          ) : (
            <View {...pan.panHandlers}>
              <Pressable
                onPress={onHeaderPress}
                style={styles.header}
                accessibilityRole="button"
                accessibilityLabel={expanded ? "Collapse food" : "Expand food"}
                accessibilityState={{ expanded }}
              >
                <View style={styles.nameColumn}>
                  <Text style={styles.foodName} numberOfLines={expanded ? 2 : 1}>
                    {item.name.trim() || "Food"}
                  </Text>
                  {status ? <EstimatePill status={status} /> : null}
                </View>
                {expanded ? null : (
                  <View style={styles.kcalColumn}>
                    <Text style={styles.kcal} numberOfLines={1}>
                      {kcal}
                    </Text>
                    <MiniBar fractions={item.fractions} />
                  </View>
                )}
                <Ionicons name={expanded ? "chevron-up" : "chevron-down"} size={18} color={colors.muted} />
              </Pressable>
            </View>
          )}
          {expanded ? (
            <>
              <CalorieMultiplierSlider
                baselineKcal={item.base.caloriesKcal}
                caloriesKcal={item.caloriesKcal}
                onChange={onMultiplier}
                onExactCalories={(calories) => {
                  if (opened.current) closeNow();
                  onExactCalories(calories);
                }}
                onDragChange={onSliderDrag}
              />
              <MacroSplitSlider
                caloriesKcal={item.caloriesKcal}
                fractions={item.fractions}
                proteinG={item.proteinG}
                carbsG={item.carbsG}
                fatG={item.fatG}
                onChange={onSplit}
                onDragChange={onSliderDrag}
              />
            </>
          ) : null}
        </View>
        <View
          style={styles.actions}
          pointerEvents={open ? "auto" : "none"}
          accessibilityElementsHidden={!open}
          importantForAccessibility={open ? "auto" : "no-hide-descendants"}
        >
          <Pressable style={styles.rename} onPress={startRename} accessibilityRole="button" accessibilityLabel="Rename">
            <Ionicons name="pencil" size={20} color={colors.text} />
          </Pressable>
          <Pressable style={styles.remove} onPress={onDelete} accessibilityRole="button" accessibilityLabel="Delete">
            <Ionicons name="trash" size={20} color={colors.white} />
          </Pressable>
        </View>
      </Animated.View>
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
      {segments.map((segment) => (segment.share > 0.001 ? <View key={segment.color} style={{ flex: segment.share, backgroundColor: segment.color }} /> : null))}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { marginTop: 10, backgroundColor: "#17191B", borderRadius: 22, overflow: "hidden" },
  swipeRow: { flexDirection: "row", alignItems: "flex-start", width: "100%" },
  face: { width: "100%", paddingHorizontal: 16, paddingVertical: 14 },
  header: { flexDirection: "row", alignItems: "center", gap: 10 },
  nameColumn: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  nameInput: { flex: 1, color: colors.text, fontSize: 17, fontWeight: "700", padding: 0, margin: 0 },
  foodName: { flexShrink: 1, color: colors.text, fontSize: 17, fontWeight: "700" },
  kcalColumn: { alignItems: "flex-end", gap: 6 },
  kcal: { color: colors.text, fontSize: 16, fontWeight: "800" },
  miniTrack: { width: 68, height: 5, borderRadius: 3, overflow: "hidden", flexDirection: "row", backgroundColor: "#2A2D31" },
  actions: { width: REVEAL, paddingTop: 14, paddingRight: 12, flexDirection: "row", justifyContent: "flex-end", gap: 8 },
  rename: { width: 44, height: 44, borderRadius: 14, backgroundColor: "#2A2D31", alignItems: "center", justifyContent: "center" },
  remove: { width: 44, height: 44, borderRadius: 14, backgroundColor: colors.fat, alignItems: "center", justifyContent: "center" },
  pill: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, flexShrink: 0 },
  pillAi: { backgroundColor: "#143226" },
  pillEdited: { backgroundColor: "#2A2D31" },
  pillText: { fontSize: 12, fontWeight: "700" },
  pillTextAi: { color: colors.green },
  pillTextEdited: { color: colors.muted },
});
