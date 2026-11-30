import { useEffect, useId, useRef, useState } from "react";
import { InputAccessoryView, Keyboard, PanResponder, Platform, Pressable, StyleSheet, Text, TextInput, View, type LayoutChangeEvent, type PanResponderInstance } from "react-native";
import {
  CALORIE_MULTIPLIER_TICKS,
  clamp01,
  formatKcal,
  macroPercents,
  moveMacroThumb,
  multiplierForCalories,
  multiplierTickLabel,
  multiplierToPosition,
  positionToMultiplier,
  snapMultiplier,
  thumbsFromFractions,
  type MacroFractions,
} from "@fitlogr/shared";
import { colors } from "../theme";

const THUMB = 26;
const HIT = 48;

interface DragHandlers {
  onBegin: () => void;
  onMove: (position: number) => void;
  onEnd: () => void;
}

function useTrackPan(
  jumpToTrack: boolean,
  widthRef: { current: number },
  originRef: { current: number },
  handlersRef: { current: DragHandlers },
) {
  const pan = useRef<PanResponderInstance | null>(null);
  const grant = useRef({ pageX: 0, position: 0 });
  if (pan.current == null) {
    pan.current = PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onStartShouldSetPanResponderCapture: () => true,
      onMoveShouldSetPanResponder: () => true,
      onMoveShouldSetPanResponderCapture: () => true,
      onPanResponderTerminationRequest: () => false,
      onShouldBlockNativeResponder: () => true,
      onPanResponderGrant: (event) => {
        const width = Math.max(widthRef.current, 1);
        const pageX = event.nativeEvent.pageX;
        const current = originRef.current;
        let position = current;
        let emit = false;
        if (jumpToTrack) {
          const location = clamp01(event.nativeEvent.locationX / width);
          // Grabbing the thumb itself should not jump the value; tapping the track should.
          if (Math.abs(location - current) * width > HIT / 2) {
            position = location;
            emit = true;
          }
        }
        grant.current = { pageX, position };
        handlersRef.current.onBegin();
        if (emit) handlersRef.current.onMove(position);
      },
      onPanResponderMove: (event) => {
        const width = Math.max(widthRef.current, 1);
        const next = clamp01(grant.current.position + (event.nativeEvent.pageX - grant.current.pageX) / width);
        handlersRef.current.onMove(next);
      },
      onPanResponderRelease: () => handlersRef.current.onEnd(),
      onPanResponderTerminate: () => handlersRef.current.onEnd(),
    });
  }
  return pan.current.panHandlers;
}

function useDragLifecycle(onDragChange: (dragging: boolean) => void) {
  const onDragChangeRef = useRef(onDragChange);
  onDragChangeRef.current = onDragChange;
  const draggingRef = useRef(false);
  useEffect(
    () => () => {
      if (draggingRef.current) onDragChangeRef.current(false);
    },
    [],
  );
  return {
    begin() {
      if (draggingRef.current) return;
      draggingRef.current = true;
      onDragChangeRef.current(true);
    },
    end() {
      if (!draggingRef.current) return;
      draggingRef.current = false;
      onDragChangeRef.current(false);
    },
  };
}

function formatGrams(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
}

export function CalorieMultiplierSlider({
  baselineKcal,
  caloriesKcal,
  onChange,
  onExactCalories,
  onDragChange,
}: {
  baselineKcal: number;
  caloriesKcal: number;
  onChange: (multiplier: number) => void;
  onExactCalories: (caloriesKcal: number) => void;
  onDragChange: (dragging: boolean) => void;
}) {
  const accessoryId = useId().replace(/:/g, "");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const draftRef = useRef("");
  const originKcal = useRef(caloriesKcal);
  const [dragPosition, setDragPosition] = useState<number | null>(null);
  const widthRef = useRef(1);
  const resting = multiplierToPosition(multiplierForCalories(baselineKcal, caloriesKcal));
  const position = dragPosition ?? resting;
  const originRef = useRef(position);
  originRef.current = position;
  const drag = useDragLifecycle(onDragChange);
  const handlersRef = useRef<DragHandlers>({ onBegin: () => {}, onMove: () => {}, onEnd: () => {} });
  handlersRef.current = {
    onBegin: () => drag.begin(),
    onMove: (next) => {
      setDragPosition(next);
      onChange(snapMultiplier(positionToMultiplier(next)));
    },
    onEnd: () => {
      setDragPosition(null);
      drag.end();
    },
  };
  const panHandlers = useTrackPan(true, widthRef, originRef, handlersRef);

  function onLayout(event: LayoutChangeEvent) {
    widthRef.current = Math.max(event.nativeEvent.layout.width, 1);
  }

  function step(direction: number) {
    const current = dragPosition ?? resting;
    onChange(snapMultiplier(positionToMultiplier(clamp01(current + direction * 0.05))));
  }

  function beginTyping() {
    originKcal.current = caloriesKcal;
    const shown = formatKcal(caloriesKcal);
    draftRef.current = shown;
    setDraft(shown);
    setEditing(true);
  }

  function applyDigits(value: string) {
    const cleaned = value.replace(/\D/g, "").slice(0, 5);
    const shown = cleaned !== "" && Number(cleaned) > 20000 ? "20000" : cleaned;
    draftRef.current = shown;
    setDraft(shown);
    onExactCalories(shown === "" ? originKcal.current : Number(shown));
  }

  function finishTyping() {
    const shown = draftRef.current;
    onExactCalories(shown === "" ? originKcal.current : Number(shown));
    setEditing(false);
  }

  return (
    <View style={styles.block}>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>Calories</Text>
        {editing ? (
          <View style={styles.kcalEdit}>
            <TextInput
              value={draft}
              onChangeText={applyDigits}
              onBlur={finishTyping}
              onSubmitEditing={() => Keyboard.dismiss()}
              keyboardType="number-pad"
              inputMode="numeric"
              autoFocus
              selectTextOnFocus
              blurOnSubmit
              maxLength={5}
              inputAccessoryViewID={Platform.OS === "ios" ? accessoryId : undefined}
              style={styles.kcalInput}
              accessibilityLabel="Calories"
            />
            <Text style={styles.kcalSuffix}>kcal</Text>
          </View>
        ) : (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${formatKcal(caloriesKcal)} calories, edit number`}
            hitSlop={8}
            onPress={beginTyping}
          >
            <Text style={styles.rowValue}>{formatKcal(caloriesKcal)} kcal</Text>
          </Pressable>
        )}
      </View>
      {editing && Platform.OS === "ios" ? (
        <InputAccessoryView nativeID={accessoryId}>
          <View style={styles.accessory}>
            <Pressable accessibilityRole="button" accessibilityLabel="Done" onPress={() => Keyboard.dismiss()}>
              <Text style={styles.accessoryDone}>Done</Text>
            </Pressable>
          </View>
        </InputAccessoryView>
      ) : null}
      <View
        style={styles.trackTouch}
        onLayout={onLayout}
        collapsable={false}
        accessible
        accessibilityRole="adjustable"
        accessibilityLabel={`Calorie multiplier, ${formatKcal(caloriesKcal)} kcal`}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(event) => {
          if (event.nativeEvent.actionName === "increment") step(1);
          if (event.nativeEvent.actionName === "decrement") step(-1);
        }}
        hitSlop={{ top: 8, bottom: 10, left: 4, right: 4 }}
        {...panHandlers}
      >
        <View pointerEvents="none" style={styles.track}>
          <View style={[styles.trackActive, { width: `${position * 100}%` }]} />
        </View>
        <View pointerEvents="none" style={[styles.thumbDock, { left: `${position * 100}%` }]}>
          <View style={styles.thumb} />
        </View>
      </View>
      <View style={styles.ticks} pointerEvents="none">
        {CALORIE_MULTIPLIER_TICKS.map((tick) => {
          const wide = tick.multiplier === 1;
          const width = wide ? 108 : 52;
          const frame =
            tick.position <= 0
              ? { left: 0, width, alignItems: "flex-start" as const }
              : tick.position >= 1
                ? { right: 0, width, alignItems: "flex-end" as const }
                : { left: `${tick.position * 100}%` as `${number}%`, width, marginLeft: -width / 2, alignItems: "center" as const };
          return (
            <View key={tick.multiplier} style={[styles.tick, frame]}>
              <View style={styles.tickMark} />
              <Text style={styles.tickLabel} numberOfLines={1}>
                {multiplierTickLabel(tick.multiplier, baselineKcal)}
              </Text>
            </View>
          );
        })}
      </View>
    </View>
  );
}

export function MacroSplitSlider({
  caloriesKcal,
  fractions,
  proteinG,
  carbsG,
  fatG,
  onChange,
  onDragChange,
}: {
  caloriesKcal: number;
  fractions: MacroFractions;
  proteinG: number;
  carbsG: number;
  fatG: number;
  onChange: (left: number, right: number) => void;
  onDragChange: (dragging: boolean) => void;
}) {
  const thumbs = thumbsFromFractions(fractions);
  const percents = macroPercents(fractions);
  const widthRef = useRef(1);
  const leftRef = useRef(thumbs.left);
  const rightRef = useRef(thumbs.right);
  leftRef.current = thumbs.left;
  rightRef.current = thumbs.right;
  const [active, setActive] = useState<"protein" | "fat" | null>(null);
  const drag = useDragLifecycle(onDragChange);
  const leftHandlers = useRef<DragHandlers>({ onBegin: () => {}, onMove: () => {}, onEnd: () => {} });
  const rightHandlers = useRef<DragHandlers>({ onBegin: () => {}, onMove: () => {}, onEnd: () => {} });
  leftHandlers.current = {
    onBegin: () => {
      setActive("protein");
      drag.begin();
    },
    onMove: (next) => {
      const moved = moveMacroThumb(leftRef.current, rightRef.current, "protein", next);
      onChange(moved.left, moved.right);
    },
    onEnd: () => {
      setActive(null);
      drag.end();
    },
  };
  rightHandlers.current = {
    onBegin: () => {
      setActive("fat");
      drag.begin();
    },
    onMove: (next) => {
      const moved = moveMacroThumb(leftRef.current, rightRef.current, "fat", next);
      onChange(moved.left, moved.right);
    },
    onEnd: () => {
      setActive(null);
      drag.end();
    },
  };
  const leftPan = useTrackPan(false, widthRef, leftRef, leftHandlers);
  const rightPan = useTrackPan(false, widthRef, rightRef, rightHandlers);

  function onLayout(event: LayoutChangeEvent) {
    widthRef.current = Math.max(event.nativeEvent.layout.width, 1);
  }

  function nudge(thumb: "protein" | "fat", direction: number) {
    const moved = moveMacroThumb(thumbs.left, thumbs.right, thumb, (thumb === "protein" ? thumbs.left : thumbs.right) + direction * 0.05);
    onChange(moved.left, moved.right);
  }

  return (
    <View style={styles.macroBlock}>
      <View style={styles.row}>
        <Text style={styles.rowLabel}>Macro split</Text>
        <Text style={styles.locks}>Locks {formatKcal(caloriesKcal)} kcal</Text>
      </View>
      <View style={styles.macroTouch} onLayout={onLayout} collapsable={false} pointerEvents="box-none">
        <View pointerEvents="none" style={styles.macroBar}>
          <View style={[styles.segment, { flex: Math.max(fractions.protein, 0), backgroundColor: colors.protein }]} />
          <View style={[styles.segment, { flex: Math.max(fractions.carbs, 0), backgroundColor: colors.carbs }]} />
          <View style={[styles.segment, { flex: Math.max(fractions.fat, 0), backgroundColor: colors.fat }]} />
        </View>
        <SplitThumb
          position={thumbs.left}
          active={active === "protein"}
          label="Protein and carbs boundary"
          panHandlers={leftPan}
          onNudge={(direction) => nudge("protein", direction)}
        />
        <SplitThumb
          position={thumbs.right}
          active={active === "fat"}
          label="Carbs and fat boundary"
          panHandlers={rightPan}
          onNudge={(direction) => nudge("fat", direction)}
        />
      </View>
      <View style={styles.legend}>
        <LegendItem color={colors.protein} name="Protein" grams={proteinG} percent={percents.protein} />
        <LegendItem color={colors.carbs} name="Carbs" grams={carbsG} percent={percents.carbs} />
        <LegendItem color={colors.fat} name="Fat" grams={fatG} percent={percents.fat} />
      </View>
    </View>
  );
}

function SplitThumb({
  position,
  active,
  label,
  panHandlers,
  onNudge,
}: {
  position: number;
  active: boolean;
  label: string;
  panHandlers: PanResponderInstance["panHandlers"];
  onNudge: (direction: number) => void;
}) {
  return (
    <View
      style={[styles.thumbDock, styles.splitThumb, { left: `${position * 100}%`, zIndex: active ? 3 : 2 }]}
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
      onAccessibilityAction={(event) => {
        if (event.nativeEvent.actionName === "increment") onNudge(1);
        if (event.nativeEvent.actionName === "decrement") onNudge(-1);
      }}
      hitSlop={{ top: 10, bottom: 10, left: 12, right: 12 }}
      {...panHandlers}
    >
      <View style={styles.thumb} />
    </View>
  );
}

function LegendItem({ color, name, grams, percent }: { color: string; name: string; grams: number; percent: number }) {
  return (
    <View style={styles.legendItem}>
      <View style={styles.legendNameRow}>
        <View style={[styles.dot, { backgroundColor: color }]} />
        <Text style={styles.legendName}>{name}</Text>
      </View>
      <Text style={styles.legendDetail}>
        {formatGrams(grams)}g ({percent}%)
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  block: { marginTop: 16 },
  macroBlock: { marginTop: 18 },
  row: { flexDirection: "row", alignItems: "baseline", justifyContent: "space-between", gap: 12 },
  rowLabel: { color: colors.text, fontSize: 16, fontWeight: "500" },
  rowValue: { color: colors.text, fontSize: 20, fontWeight: "800" },
  kcalEdit: { flexDirection: "row", alignItems: "baseline", gap: 4 },
  kcalInput: {
    minWidth: 48,
    padding: 0,
    color: colors.text,
    fontSize: 20,
    fontWeight: "800",
    textAlign: "right",
  },
  kcalSuffix: { color: colors.text, fontSize: 20, fontWeight: "800" },
  accessory: { alignItems: "flex-end", backgroundColor: colors.card, borderTopColor: colors.cardBorder, borderTopWidth: 1, paddingHorizontal: 16, paddingVertical: 10 },
  accessoryDone: { color: colors.green, fontSize: 17, fontWeight: "700" },
  locks: { color: colors.muted, fontSize: 14, fontWeight: "500" },
  trackTouch: { height: 44, marginTop: 6, justifyContent: "center" },
  track: { height: 8, borderRadius: 4, backgroundColor: "#2C3138", overflow: "hidden" },
  trackActive: { height: 8, borderRadius: 4, backgroundColor: colors.green },
  thumbDock: {
    position: "absolute",
    top: 0,
    width: HIT,
    height: 44,
    marginLeft: -HIT / 2,
    alignItems: "center",
    justifyContent: "center",
  },
  splitThumb: { height: 48 },
  thumb: {
    width: THUMB,
    height: THUMB,
    borderRadius: THUMB / 2,
    backgroundColor: colors.white,
    shadowColor: "#000",
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.35,
    shadowRadius: 2,
    elevation: 3,
  },
  ticks: { height: 36, marginTop: 2 },
  tick: { position: "absolute", top: 0 },
  tickMark: { width: 1, height: 6, backgroundColor: "#5E656C", marginBottom: 4 },
  tickLabel: { color: "#8B9198", fontSize: 11, fontWeight: "500" },
  macroTouch: { height: 48, marginTop: 8, justifyContent: "center" },
  macroBar: { height: 12, borderRadius: 6, overflow: "hidden", flexDirection: "row", backgroundColor: "#2C3138" },
  segment: { height: 12 },
  legend: { flexDirection: "row", gap: 8, marginTop: 12 },
  legendItem: { flex: 1 },
  legendNameRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  legendName: { color: colors.text, fontSize: 14, fontWeight: "700" },
  legendDetail: { color: colors.muted, fontSize: 13, marginTop: 3, marginLeft: 14 },
});
