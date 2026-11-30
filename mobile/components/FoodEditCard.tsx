import { useEffect, useRef, useState } from "react";
import { Animated, PanResponder, Pressable, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type PanResponderGestureState } from "react-native";
import { Ionicons } from "@expo/vector-icons";
import { commitFoodName, foodItemEdited, formatKcal, type MacroFractions } from "@fitlogr/shared";
import { CalorieMultiplierSlider, MacroSplitSlider } from "./MealSliders";
import { colors } from "../theme";

const ACTION = 44;
const ACTION_WIDTH = 10 + ACTION + 8 + ACTION + 10;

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
  const moved = useRef(false);
  const opened = useRef(false);
  const [open, setOpen] = useState(false);
  const [headerHeight, setHeaderHeight] = useState(0);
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

  function setSwipeLock(active: boolean) {
    if (locked.current === active) return;
    locked.current = active;
    onSwipeLockRef.current(active);
  }

  function snap(next: boolean) {
    const to = next ? -ACTION_WIDTH : 0;
    opened.current = next;
    offset.current = to;
    setOpen(next);
    setSwipeLock(false);
    Animated.spring(translate, {
      toValue: to,
      useNativeDriver: true,
      bounciness: 0,
      speed: 20,
      overshootClamping: true,
    }).start();
  }

  function closeNow() {
    if (!opened.current && offset.current === 0) return;
    opened.current = false;
    offset.current = 0;
    setOpen(false);
    setSwipeLock(false);
    translate.stopAnimation();
    translate.setValue(0);
    onSwipeOpenRef.current(null);
  }

  function shouldStick(gesture: { dx: number; vx: number }): boolean {
    const finalOffset = Math.min(0, Math.max(-ACTION_WIDTH, dragOrigin.current + gesture.dx));
    if (gesture.vx > 0.25) return false;
    return finalOffset < -ACTION_WIDTH * 0.35 || gesture.vx < -0.25;
  }

  function settle(gesture: { dx: number; vx: number }) {
    draggingSwipe.current = false;
    const next = shouldStick(gesture);
    snap(next);
    onSwipeOpenRef.current(next ? itemIdRef.current : null);
  }

  useEffect(() => {
    if (activeSwipeId === item.id || !opened.current) return;
    snap(false);
  }, [activeSwipeId, item.id]);

  useEffect(
    () => () => {
      if (locked.current) onSwipeLockRef.current(false);
    },
    [],
  );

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
        moved.current = false;
        setSwipeLock(true);
        dragOrigin.current = offset.current;
        translate.stopAnimation((value) => {
          if (moved.current || typeof value !== "number" || !Number.isFinite(value)) return;
          dragOrigin.current = Math.min(0, Math.max(-ACTION_WIDTH, value));
          offset.current = dragOrigin.current;
        });
      },
      onPanResponderMove: (_, gesture) => {
        moved.current = true;
        const next = Math.min(0, Math.max(-ACTION_WIDTH, dragOrigin.current + gesture.dx));
        offset.current = next;
        translate.setValue(next);
      },
      onPanResponderRelease: (_, gesture) => settle(gesture),
      onPanResponderTerminate: (_, gesture) => settle(gesture),
    }),
  ).current;

  function claimSwipe(gesture: PanResponderGestureState): boolean {
    if (renamingRef.current) return false;
    if (!(Math.abs(gesture.dx) > 6 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.2)) return false;
    const horizontal = gesture.dx < 0 || opened.current || offset.current < -1;
    if (!horizontal) return false;
    draggingSwipe.current = true;
    return true;
  }

  function onHeaderLayout(event: LayoutChangeEvent) {
    const next = Math.round(event.nativeEvent.layout.height);
    setHeaderHeight((current) => (current === next ? current : next));
  }

  function onSliderDrag(active: boolean) {
    if (active) closeNow();
    onDragChange(active);
  }

  const status = foodItemEdited(item.name, item.originalName, item, item.base) ? "edited" : aiMeal ? "ai" : null;
  const kcal = `${formatKcal(item.caloriesKcal)} kcal`;

  const header = renaming ? (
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
  );

  return (
    <View style={styles.card}>
      <Animated.View style={[styles.swipeRow, { transform: [{ translateX: translate }] }]}>
        <View style={[styles.face, expanded ? styles.faceExpanded : null]}>
          <View onLayout={onHeaderLayout} style={[styles.headerBand, expanded ? styles.headerBandExpanded : styles.headerBandCollapsed]}>
            {header}
          </View>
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
        <View style={[styles.actionSlot, headerHeight > 0 ? { height: headerHeight } : null]}>
          <View
            style={styles.actions}
            pointerEvents={open ? "auto" : "none"}
            accessibilityElementsHidden={!open}
            importantForAccessibility={open ? "auto" : "no-hide-descendants"}
          >
            <Pressable style={styles.rename} onPress={startRename} accessibilityRole="button" accessibilityLabel="Rename">
              <ActionIcon name="pencil" color={colors.text} />
            </Pressable>
            <Pressable style={styles.remove} onPress={onDelete} accessibilityRole="button" accessibilityLabel="Delete">
              <ActionIcon name="trash" color={colors.white} />
            </Pressable>
          </View>
        </View>
      </Animated.View>
    </View>
  );
}

function ActionIcon({ name, color }: { name: "pencil" | "trash"; color: string }) {
  return (
    <View style={styles.glyphBox} pointerEvents="none">
      <Ionicons name={name} size={20} color={color} style={styles.glyph} />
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
  face: { width: "100%", backgroundColor: "#17191B", paddingHorizontal: 16 },
  faceExpanded: { paddingBottom: 14 },
  headerBand: { paddingTop: 14 },
  headerBandCollapsed: { paddingBottom: 14 },
  headerBandExpanded: { paddingTop: 0, minHeight: 58, justifyContent: "center" },
  header: { flexDirection: "row", alignItems: "center", gap: 10 },
  nameColumn: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", gap: 8 },
  nameInput: { flex: 1, color: colors.text, fontSize: 17, fontWeight: "700", padding: 0, margin: 0 },
  foodName: { flexShrink: 1, color: colors.text, fontSize: 17, fontWeight: "700" },
  kcalColumn: { alignItems: "flex-end", gap: 6 },
  kcal: { color: colors.text, fontSize: 16, fontWeight: "800" },
  miniTrack: { width: 68, height: 5, borderRadius: 3, overflow: "hidden", flexDirection: "row", backgroundColor: "#2A2D31" },
  actionSlot: { width: ACTION_WIDTH },
  actions: {
    position: "absolute",
    top: 0,
    bottom: 0,
    right: 0,
    width: ACTION_WIDTH,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingRight: 10,
    gap: 8,
  },
  rename: { width: ACTION, height: ACTION, borderRadius: 14, backgroundColor: "#2A2D31", alignItems: "center", justifyContent: "center" },
  remove: { width: ACTION, height: ACTION, borderRadius: 14, backgroundColor: colors.fat, alignItems: "center", justifyContent: "center" },
  glyphBox: { width: 22, height: 22, alignItems: "center", justifyContent: "center" },
  glyph: { width: 20, height: 20, lineHeight: 20, textAlign: "center", textAlignVertical: "center", includeFontPadding: false },
  pill: { borderRadius: 999, paddingHorizontal: 8, paddingVertical: 3, flexShrink: 0 },
  pillAi: { backgroundColor: "#143226" },
  pillEdited: { backgroundColor: "#2A2D31" },
  pillText: { fontSize: 12, fontWeight: "700" },
  pillTextAi: { color: colors.green },
  pillTextEdited: { color: colors.muted },
});
