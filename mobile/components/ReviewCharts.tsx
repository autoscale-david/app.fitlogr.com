import { useRef, useState, type ReactNode } from "react";
import { Pressable, StyleSheet, Text, useWindowDimensions, View } from "react-native";
import { GestureDetector, useExclusiveGestures, usePanGesture, useTapGesture, type NativeGesture } from "react-native-gesture-handler";
import Svg, { Circle, Line, Path, Rect, Text as SvgText } from "react-native-svg";
import {
  CHART_SCRUB_ACTIVATE_X,
  CHART_SCRUB_FAIL_Y,
  ENERGY_PLOT_GUTTER,
  formatBalanceStat,
  formatEnergyStat,
  formatFoodMacroGrams,
  formatFoodMacroLine,
  formatFoodStat,
  formatReviewKcal,
  formatWeightHeader,
  kgToLb,
  localPointerX,
  macroCalorieSegments,
  nearestReviewBucketIndex,
  placeReviewOverlay,
  reviewBucketAnchorX,
  reviewSelectionCopy,
  weightSegments,
  type BalanceSummary,
  type EnergySummary,
  type FoodMacroAverages,
  type FoodSummary,
  type ReviewBucket,
  type ReviewChartKind,
  type ReviewDay,
  type ReviewMetricTone,
  type UnitSystem,
} from "@fitlogr/shared";
import { colors } from "../theme";

const PLOT = 156;
const AXIS = 20;
const BURN = "#7C8692";
const MINT = "#3DDE86";
const YELLOW = "#F0C14A";
const RED = "#E5534B";
const WEIGHT = "#4F9CF9";
const GRID = "rgba(255,255,255,0.07)";
const MUTED = "#8B919A";

const TONE = { green: MINT, yellow: YELLOW, red: RED } as const;
const METRIC_COLOR: Record<ReviewMetricTone, string> = {
  green: MINT,
  yellow: YELLOW,
  red: RED,
  food: "#F4F6F7",
  energy: MINT,
  weight: WEIGHT,
  empty: MUTED,
};
const PILL = "#0C0D10";
const PILL_BORDER = "rgba(255,255,255,0.34)";

type HoverPoint = {
  locationX?: number;
  locationY?: number;
  offsetX?: number;
  offsetY?: number;
  pointerType?: string;
  buttons?: number;
};

function localPointerAxis(point: HoverPoint, axis: "x" | "y"): number | null {
  const primary = axis === "x" ? point.locationX : point.locationY;
  const fallback = axis === "x" ? point.offsetX : point.offsetY;
  if (typeof primary === "number" && Number.isFinite(primary)) return primary;
  if (typeof fallback === "number" && Number.isFinite(fallback)) return fallback;
  return null;
}

export type ReviewChartControls = {
  selectedIndex: number | null;
  scrollGesture: NativeGesture;
  onSelect: (index: number, committed: boolean) => void;
  onHoverEnd: () => void;
  onOpenLog: (date: string) => void;
};

export function CalorieBalanceCard({
  buckets,
  summary,
  selectedIndex,
  scrollGesture,
  onSelect,
  onHoverEnd,
  onOpenLog,
}: { buckets: ReviewBucket[]; summary: BalanceSummary } & ReviewChartControls) {
  return (
    <View style={styles.card} accessibilityLabel={`Calorie Balance, ${formatBalanceStat(summary.avgNetKcal)}`}>
      <CardHeader title="Calorie Balance" stat={formatBalanceStat(summary.avgNetKcal)} statColor={TONE[summary.tone]} />
      <ChartHost>
        {(width) => (
          <ChartScrub
            kind="balance"
            buckets={buckets}
            width={width}
            hitLeft={0}
            selectedIndex={selectedIndex}
            unit="imperial"
            scrollGesture={scrollGesture}
            onSelect={onSelect}
            onHoverEnd={onHoverEnd}
            onOpenLog={onOpenLog}
          >
            <BalanceChart buckets={buckets} width={width} />
          </ChartScrub>
        )}
      </ChartHost>
      <Legend
        items={[
          { swatch: "square", color: BURN, label: "Burn" },
          { swatch: "dash", color: "#FFFFFF", label: "Target" },
        ]}
      />
    </View>
  );
}

export function FoodConsumptionCard({
  buckets,
  summary,
  macros,
  selectedIndex,
  scrollGesture,
  onSelect,
  onHoverEnd,
  onOpenLog,
}: {
  buckets: ReviewBucket[];
  summary: FoodSummary;
  macros: FoodMacroAverages;
} & ReviewChartControls) {
  const protein = formatFoodMacroGrams(macros.avgProteinG);
  const carbs = formatFoodMacroGrams(macros.avgCarbsG);
  const fat = formatFoodMacroGrams(macros.avgFatG);
  return (
    <View style={styles.card} accessibilityLabel={`Food Consumption, ${formatFoodStat(summary.avgKcal)}, ${formatFoodMacroLine(macros)}`}>
      <CardHeader title="Food Consumption" stat={formatFoodStat(summary.avgKcal)} statColor="#F4F6F7" />
      <ChartHost>
        {(width) => (
          <ChartScrub
            kind="food"
            buckets={buckets}
            width={width}
            hitLeft={0}
            selectedIndex={selectedIndex}
            unit="imperial"
            scrollGesture={scrollGesture}
            onSelect={onSelect}
            onHoverEnd={onHoverEnd}
            onOpenLog={onOpenLog}
          >
            <FoodChart buckets={buckets} width={width} />
          </ChartScrub>
        )}
      </ChartHost>
      <Text style={styles.footer}>
        Avg <Text style={[styles.footerMark, { color: colors.protein }]}>P</Text> {protein}
        {" · "}
        <Text style={[styles.footerMark, { color: colors.carbs }]}>C</Text> {carbs}
        {" · "}
        <Text style={[styles.footerMark, { color: colors.fat }]}>F</Text> {fat}
      </Text>
    </View>
  );
}

export function EnergyBurnCard({
  buckets,
  summary,
  selectedIndex,
  scrollGesture,
  onSelect,
  onHoverEnd,
  onOpenLog,
}: { buckets: ReviewBucket[]; summary: EnergySummary } & ReviewChartControls) {
  return (
    <View style={styles.card} accessibilityLabel={`Energy Burn, ${formatEnergyStat(summary.avgKcal)}`}>
      <CardHeader title="Energy Burn" stat={formatEnergyStat(summary.avgKcal)} statColor={MINT} />
      <ChartHost>
        {(width) => (
          <ChartScrub
            kind="energy"
            buckets={buckets}
            width={width}
            hitLeft={ENERGY_PLOT_GUTTER}
            selectedIndex={selectedIndex}
            unit="imperial"
            scrollGesture={scrollGesture}
            onSelect={onSelect}
            onHoverEnd={onHoverEnd}
            onOpenLog={onOpenLog}
          >
            <EnergyChart buckets={buckets} width={width} />
          </ChartScrub>
        )}
      </ChartHost>
      <Legend
        items={[
          { swatch: "square", color: BURN, label: "Baseline" },
          { swatch: "square", color: MINT, label: "Active burn" },
        ]}
      />
    </View>
  );
}

export function WeightCard({
  days,
  buckets,
  unit,
  selectedIndex,
  scrollGesture,
  onSelect,
  onHoverEnd,
  onOpenLog,
}: { days: ReviewDay[]; buckets: ReviewBucket[]; unit: UnitSystem } & ReviewChartControls) {
  const stat = formatWeightHeader(days);
  return (
    <View style={styles.card} accessibilityLabel={`Weight, ${stat}`}>
      <CardHeader title="Weight" stat={stat} statColor="#C9DCFB" />
      <ChartHost>
        {(width) => (
          <ChartScrub
            kind="weight"
            buckets={buckets}
            width={width}
            hitLeft={0}
            selectedIndex={selectedIndex}
            unit={unit}
            scrollGesture={scrollGesture}
            onSelect={onSelect}
            onHoverEnd={onHoverEnd}
            onOpenLog={onOpenLog}
          >
            <WeightChart buckets={buckets} width={width} selectedIndex={selectedIndex} />
          </ChartScrub>
        )}
      </ChartHost>
    </View>
  );
}

function CardHeader({ title, stat, statColor }: { title: string; stat: string; statColor: string }) {
  return (
    <View style={styles.header}>
      <Text style={styles.cardTitle}>{title}</Text>
      <Text style={[styles.cardStat, { color: statColor }]} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.7}>
        {stat}
      </Text>
    </View>
  );
}

function ChartHost({ children }: { children: (width: number) => ReactNode }) {
  const guessed = Math.max(240, useWindowDimensions().width - 64);
  const [width, setWidth] = useState(guessed);
  return (
    <View
      style={styles.plot}
      onLayout={(event) => {
        const next = Math.round(event.nativeEvent.layout.width);
        if (next > 0 && next !== width) setWidth(next);
      }}
    >
      {width > 0 ? children(width) : null}
    </View>
  );
}

function ChartScrub({
  kind,
  buckets,
  width,
  hitLeft,
  selectedIndex,
  unit,
  scrollGesture,
  onSelect,
  onHoverEnd,
  onOpenLog,
  children,
}: {
  kind: ReviewChartKind;
  buckets: ReviewBucket[];
  width: number;
  hitLeft: number;
  selectedIndex: number | null;
  unit: UnitSystem;
  scrollGesture: NativeGesture;
  onSelect: (index: number, committed: boolean) => void;
  onHoverEnd: () => void;
  onOpenLog: (date: string) => void;
  children: ReactNode;
}) {
  const selected = selectedIndex != null && selectedIndex >= 0 && selectedIndex < buckets.length ? selectedIndex : null;
  const selectedBucket = selected != null ? buckets[selected] : undefined;
  const copy = selectedBucket ? reviewSelectionCopy(kind, selectedBucket, unit) : null;
  const anchor = selected != null ? reviewBucketAnchorX(selected, buckets.length, width, hitLeft) : null;
  const [measured, setMeasured] = useState<{ line: string; width: number } | null>(null);
  const estimated = copy ? Math.round(copy.line.length * 7.15 + 22) : 0;
  const pillWidth = measured && copy && measured.line === copy.line && measured.width > 0 ? measured.width : estimated;
  const placement = anchor != null && copy ? placeReviewOverlay(anchor, pillWidth, width) : null;
  const selectAtRef = useRef<(x: number, committed: boolean) => void>(() => undefined);
  selectAtRef.current = (x, committed) => {
    const index = nearestReviewBucketIndex(x, buckets.length, width, hitLeft);
    if (index == null) return;
    onSelect(index, committed);
  };
  const onHoverEndRef = useRef(onHoverEnd);
  onHoverEndRef.current = onHoverEnd;
  const touching = useRef(false);
  const pointerDown = useRef<{ x: number; y: number } | null>(null);

  const pan = usePanGesture({
    disableReanimated: true,
    activeOffsetX: [-CHART_SCRUB_ACTIVATE_X, CHART_SCRUB_ACTIVATE_X],
    failOffsetY: [-CHART_SCRUB_FAIL_Y, CHART_SCRUB_FAIL_Y],
    block: scrollGesture,
    activeCursor: "crosshair",
    onActivate: (event) => selectAtRef.current(event.x, true),
    onUpdate: (event) => selectAtRef.current(event.x, true),
  });
  const tap = useTapGesture({
    disableReanimated: true,
    maxDistance: 14,
    onDeactivate: (event) => {
      if (!event.canceled) selectAtRef.current(event.x, true);
    },
  });
  const gesture = useExclusiveGestures(pan, tap);

  function hoverAt(point: HoverPoint) {
    if (touching.current) return;
    if (point.pointerType && point.pointerType !== "mouse") return;
    if (point.buttons) return;
    const x = localPointerX(point);
    if (x == null) return;
    selectAtRef.current(x, false);
  }

  function endHover() {
    if (!touching.current) onHoverEndRef.current();
  }

  return (
    <View
      style={styles.scrub}
      onMouseLeave={endHover}
      onTouchStart={() => {
        touching.current = true;
      }}
      onTouchEnd={() => {
        requestAnimationFrame(() => {
          touching.current = false;
        });
      }}
      onTouchCancel={() => {
        touching.current = false;
      }}
    >
      <GestureDetector gesture={gesture} touchAction="pan-y" userSelect="none">
        <View
          style={StyleSheet.absoluteFill}
          collapsable={false}
          onPointerDown={(event) => {
            const x = localPointerX(event.nativeEvent);
            const y = localPointerAxis(event.nativeEvent, "y");
            pointerDown.current = x == null || y == null ? null : { x, y };
          }}
          onPointerMove={(event) => hoverAt(event.nativeEvent)}
          {...{ onMouseMove: (event: { nativeEvent: HoverPoint }) => hoverAt(event.nativeEvent) }}
          onClick={(event) => {
            const point = event.nativeEvent as HoverPoint;
            if (point.pointerType && point.pointerType !== "mouse") return;
            const x = localPointerX(point);
            if (x == null) return;
            selectAtRef.current(x, true);
          }}
          onPointerUp={(event) => {
            if (event.nativeEvent.pointerType && event.nativeEvent.pointerType !== "mouse") return;
            const x = localPointerX(event.nativeEvent);
            const y = localPointerAxis(event.nativeEvent, "y");
            const start = pointerDown.current;
            pointerDown.current = null;
            if (x == null) return;
            if (start && y != null && Math.hypot(x - start.x, y - start.y) > 14) return;
            selectAtRef.current(x, true);
          }}
        >
          {children}
          {anchor != null ? <View pointerEvents="none" style={[styles.crosshair, { left: anchor - 0.75 }]} /> : null}
        </View>
      </GestureDetector>
      {copy && placement && copy.logDate ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`${copy.dateLabel}, ${copy.metricLabel}. Open this day`}
          onPress={() => onOpenLog(copy.logDate)}
          onLayout={(event) => {
            const next = Math.round(event.nativeEvent.layout.width);
            if (next > 0 && (measured?.line !== copy.line || measured.width !== next)) setMeasured({ line: copy.line, width: next });
          }}
          style={[styles.pill, { left: placement.left, maxWidth: width }]}
        >
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75} style={styles.pillText}>
            {copy.dateLabel}
            <Text style={styles.pillDot}> · </Text>
            <Text style={{ color: METRIC_COLOR[copy.tone] }}>{copy.metricLabel}</Text>
            <Text> ›</Text>
          </Text>
          <View pointerEvents="none" style={[styles.caretSlot, { left: placement.pointer - 7 }]}>
            <View style={styles.caret} />
          </View>
        </Pressable>
      ) : null}
    </View>
  );
}

function BalanceChart({ buckets, width }: { buckets: ReviewBucket[]; width: number }) {
  const n = buckets.length;
  if (n === 0) return <Svg width={width} height={PLOT + AXIS} />;
  const max = chartMax(buckets.flatMap((bucket) => [bucket.expenditureKcal, bucket.eatenKcal, bucket.consumptionTargetKcal]));
  const y = scaleY(max, PLOT, 8);
  const slot = width / n;
  const { outer, inner } = barWidths(slot);
  const radius = n > 20 ? 2 : 4;
  return (
    <Svg width={width} height={PLOT + AXIS} pointerEvents="none">
      <Grid width={width} />
      {buckets.map((bucket, index) => {
        const outerX = index * slot + (slot - outer) / 2;
        const innerX = index * slot + (slot - inner) / 2;
        return (
          <Path
            key={`${bucket.start}-burn`}
            d={topRoundedBar(outerX, y(bucket.expenditureKcal), outer, PLOT - y(bucket.expenditureKcal), radius)}
            fill={BURN}
          />
        );
      })}
      {buckets.map((bucket, index) => {
        const innerX = index * slot + (slot - inner) / 2;
        const height = PLOT - y(bucket.eatenKcal);
        if (height < 1) return null;
        return (
          <Path
            key={`${bucket.start}-eaten`}
            d={topRoundedBar(innerX, y(bucket.eatenKcal), inner, height, Math.min(radius, inner / 2))}
            fill={TONE[bucket.tone]}
          />
        );
      })}
      <Path
        d={steppedPath(buckets.map((bucket) => bucket.consumptionTargetKcal), slot, y)}
        stroke="#FFFFFF"
        strokeWidth={1.75}
        strokeDasharray="1.4 5"
        strokeLinecap="round"
        fill="none"
      />
      <Axis buckets={buckets} slot={slot} />
    </Svg>
  );
}

function FoodChart({ buckets, width }: { buckets: ReviewBucket[]; width: number }) {
  const n = buckets.length;
  if (n === 0) return <Svg width={width} height={PLOT + AXIS} />;
  const max = chartMax(buckets.map((bucket) => bucket.eatenKcal));
  const y = scaleY(max, PLOT, 8);
  const slot = width / n;
  const bar = stackWidth(slot);
  const radius = n > 20 ? 2 : 4;
  return (
    <Svg width={width} height={PLOT + AXIS} pointerEvents="none">
      <Grid width={width} />
      {buckets.map((bucket, index) => {
        const segments = macroCalorieSegments(bucket.proteinG, bucket.carbsG, bucket.fatG, bucket.eatenKcal);
        const parts = [
          { value: segments.proteinKcal, color: colors.protein },
          { value: segments.carbsKcal, color: colors.carbs },
          { value: segments.fatKcal, color: colors.fat },
        ];
        if (parts.every((part) => part.value <= 0) && bucket.eatenKcal > 0) parts.push({ value: bucket.eatenKcal, color: BURN });
        return (
          <Stack
            key={bucket.start}
            x={index * slot + (slot - bar) / 2}
            width={bar}
            parts={parts}
            y={y}
            plotBottom={PLOT}
            radius={radius}
          />
        );
      })}
      <Axis buckets={buckets} slot={slot} />
    </Svg>
  );
}

function EnergyChart({ buckets, width }: { buckets: ReviewBucket[]; width: number }) {
  const n = buckets.length;
  if (n === 0) return <Svg width={width} height={PLOT + AXIS} />;
  const gutter = ENERGY_PLOT_GUTTER;
  const plotW = Math.max(1, width - gutter);
  const labeled = buckets.some((bucket) => bucket.activeLabel);
  const max = chartMax(buckets.map((bucket) => bucket.expenditureKcal));
  const y = scaleY(max, PLOT, labeled ? 16 : 8);
  const slot = plotW / n;
  const bar = stackWidth(slot);
  const radius = n > 20 ? 2 : 3.5;
  const baselineLabel = formatReviewKcal(buckets[0]?.baselineKcal ?? 0);
  return (
    <Svg width={width} height={PLOT + AXIS} pointerEvents="none">
      <Grid width={width} left={gutter} />
      {buckets.map((bucket, index) => {
        const x = gutter + index * slot + (slot - bar) / 2;
        return (
          <Stack
            key={bucket.start}
            x={x}
            width={bar}
            parts={[
              { value: bucket.baselineKcal, color: BURN },
              { value: bucket.activeBurnKcal, color: MINT },
            ]}
            y={y}
            plotBottom={PLOT}
            radius={radius}
          />
        );
      })}
      <Path
        d={steppedPath(
          buckets.map((bucket) => bucket.baselineKcal),
          slot,
          y,
          gutter,
        )}
        stroke="rgba(255,255,255,0.55)"
        strokeWidth={1.25}
        strokeDasharray="3.5 4"
        fill="none"
      />
      <SvgText x={0} y={Math.max(12, y(buckets[0]?.baselineKcal ?? 0) - 5)} fill={MUTED} fontSize={11}>
        {baselineLabel}
      </SvgText>
      {buckets.map((bucket, index) => {
        if (!bucket.activeLabel) return null;
        const top = y(bucket.expenditureKcal);
        const base = y(bucket.baselineKcal);
        const green = base - top;
        if (green >= 14) {
          return (
            <SvgText
              key={`${bucket.start}-label`}
              x={gutter + index * slot + slot / 2}
              y={(top + base) / 2 + 3.5}
              fill="#062214"
              fontSize={10}
              fontWeight="700"
              textAnchor="middle"
            >
              {bucket.activeLabel}
            </SvgText>
          );
        }
        if (top < 12) return null;
        return (
          <SvgText
            key={`${bucket.start}-label`}
            x={gutter + index * slot + slot / 2}
            y={top - 3}
            fill="#F4FFF9"
            fontSize={10}
            fontWeight="700"
            textAnchor="middle"
          >
            {bucket.activeLabel}
          </SvgText>
        );
      })}
      <Axis buckets={buckets} slot={slot} left={gutter} />
    </Svg>
  );
}

function WeightChart({ buckets, width, selectedIndex }: { buckets: ReviewBucket[]; width: number; selectedIndex: number | null }) {
  const n = buckets.length;
  if (n === 0) return <Svg width={width} height={PLOT + AXIS} />;
  const slot = width / n;
  const pounds = buckets.map((bucket) => (bucket.weightKg == null ? null : kgToLb(bucket.weightKg)));
  const present = pounds.filter((value): value is number => value != null);
  const bounds = present.length > 0 ? weightBounds(present) : { min: 0, max: 1 };
  const y = (value: number) => {
    const pad = 10;
    const span = Math.max(bounds.max - bounds.min, 0.1);
    return pad + (1 - (value - bounds.min) / span) * (PLOT - pad * 2);
  };
  const point = (index: number) => ({ x: index * slot + slot / 2, y: y(pounds[index] ?? 0) });
  const solid: string[] = [];
  const dashed: string[] = [];
  for (const segment of weightSegments(pounds)) {
    const from = point(segment.fromIndex);
    const to = point(segment.toIndex);
    const path = `M ${from.x.toFixed(2)} ${from.y.toFixed(2)} L ${to.x.toFixed(2)} ${to.y.toFixed(2)}`;
    (segment.dashed ? dashed : solid).push(path);
  }
  const dot = n > 24 ? 2.6 : n > 12 ? 3.4 : 4.4;
  return (
    <Svg width={width} height={PLOT + AXIS} pointerEvents="none">
      <Grid width={width} />
      {dashed.length > 0 ? (
        <Path d={dashed.join(" ")} stroke={WEIGHT} strokeWidth={2.25} strokeDasharray="5 4" fill="none" />
      ) : null}
      {solid.length > 0 ? <Path d={solid.join(" ")} stroke={WEIGHT} strokeWidth={2.5} fill="none" /> : null}
      {pounds.map((value, index) =>
        value == null ? null : <Circle key={buckets[index]?.start ?? index} cx={point(index).x} cy={point(index).y} r={dot} fill={WEIGHT} />,
      )}
      {selectedIndex != null && pounds[selectedIndex] != null ? (
        <Circle
          cx={point(selectedIndex).x}
          cy={point(selectedIndex).y}
          r={dot + 3.5}
          fill="none"
          stroke="#FFFFFF"
          strokeWidth={1.75}
        />
      ) : null}
      <Axis buckets={buckets} slot={slot} />
    </Svg>
  );
}

function Stack({
  x,
  width,
  parts,
  y,
  plotBottom,
  radius,
}: {
  x: number;
  width: number;
  parts: { value: number; color: string }[];
  y: (value: number) => number;
  plotBottom: number;
  radius: number;
}) {
  const visible = parts.filter((part) => part.value > 0);
  let floor = 0;
  return (
    <>
      {visible.map((part, index) => {
        const start = floor;
        floor += part.value;
        const top = y(floor);
        const bottom = index === 0 ? plotBottom : y(start);
        const height = Math.max(0, bottom - top);
        if (height < 0.5) return null;
        const last = index === visible.length - 1;
        return last ? (
          <Path key={part.color} d={topRoundedBar(x, top, width, height, Math.min(radius, width / 2))} fill={part.color} />
        ) : (
          <Rect key={part.color} x={x} y={top} width={width} height={height + 0.6} fill={part.color} />
        );
      })}
    </>
  );
}

function Grid({ width, left = 0 }: { width: number; left?: number }) {
  return (
    <>
      {[0, 1, 2, 3].map((row) => {
        const y = (PLOT / 4) * row + 8;
        if (y >= PLOT - 2) return null;
        return <Line key={row} x1={left} y1={y} x2={width} y2={y} stroke={GRID} strokeWidth={1} />;
      })}
    </>
  );
}

function Axis({ buckets, slot, left = 0 }: { buckets: ReviewBucket[]; slot: number; left?: number }) {
  return (
    <>
      {buckets.map((bucket, index) => {
        if (!bucket.showLabel || !bucket.label) return null;
        const wide = bucket.label.length > 2;
        const anchor = wide && index === 0 ? "start" : wide && index === buckets.length - 1 ? "end" : "middle";
        const x = anchor === "start" ? left + index * slot + 1 : anchor === "end" ? left + (index + 1) * slot - 1 : left + index * slot + slot / 2;
        return (
          <SvgText key={`${bucket.start}-axis`} x={x} y={PLOT + 14} fill={MUTED} fontSize={11} textAnchor={anchor}>
            {bucket.label}
          </SvgText>
        );
      })}
    </>
  );
}

function Legend({ items }: { items: { swatch: "square" | "dash"; color: string; label: string }[] }) {
  return (
    <View style={styles.legend}>
      {items.map((item) => (
        <View key={item.label} style={styles.legendItem}>
          {item.swatch === "dash" ? (
            <View style={styles.dash}>
              <View style={[styles.dashDot, { backgroundColor: item.color }]} />
              <View style={[styles.dashDot, { backgroundColor: item.color }]} />
              <View style={[styles.dashDot, { backgroundColor: item.color }]} />
            </View>
          ) : (
            <View style={[styles.swatch, { backgroundColor: item.color }]} />
          )}
          <Text style={styles.legendText}>{item.label}</Text>
        </View>
      ))}
    </View>
  );
}

function chartMax(values: number[]): number {
  const peak = Math.max(1, ...values, 0);
  return peak * 1.08;
}

function scaleY(max: number, plotH: number, topPad: number): (value: number) => number {
  const usable = Math.max(1, plotH - topPad);
  return (value) => topPad + (1 - Math.max(0, value) / max) * usable;
}

function barWidths(slot: number): { outer: number; inner: number } {
  const outer = Math.max(3, slot * 0.62);
  const inner = Math.max(2, outer * 0.58);
  return { outer, inner };
}

function stackWidth(slot: number): number {
  return Math.max(3, slot * 0.46);
}

function topRoundedBar(x: number, y: number, width: number, height: number, radius: number): string {
  if (width <= 0 || height <= 0) return "";
  const r = Math.min(radius, width / 2, height);
  const right = x + width;
  const bottom = y + height;
  return `M ${x} ${bottom} L ${x} ${y + r} Q ${x} ${y} ${x + r} ${y} L ${right - r} ${y} Q ${right} ${y} ${right} ${y + r} L ${right} ${bottom} Z`;
}

function steppedPath(values: number[], slot: number, y: (value: number) => number, left = 0): string {
  return values
    .map((value, index) => {
      const x0 = left + index * slot;
      const x1 = x0 + slot;
      const py = y(value);
      return `${index === 0 ? "M" : "L"} ${x0.toFixed(2)} ${py.toFixed(2)} L ${x1.toFixed(2)} ${py.toFixed(2)}`;
    })
    .join(" ");
}

function weightBounds(values: number[]): { min: number; max: number } {
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const pad = span < 0.5 ? 1 : span * 0.28;
  return { min: min - pad, max: max + pad };
}

const styles = StyleSheet.create({
  card: {
    backgroundColor: "#141416",
    borderColor: "#2A2B31",
    borderRadius: 18,
    borderWidth: 1,
    marginTop: 12,
    paddingBottom: 12,
    paddingHorizontal: 14,
    paddingTop: 14,
  },
  header: { alignItems: "center", flexDirection: "row", gap: 8, justifyContent: "space-between" },
  cardTitle: { color: "#FFFFFF", flexShrink: 1, fontSize: 17, fontWeight: "700" },
  cardStat: { flexShrink: 1, fontSize: 14, fontVariant: ["tabular-nums"], fontWeight: "600", textAlign: "right" },
  plot: { height: PLOT + AXIS, marginTop: 8 },
  scrub: { flex: 1 },
  crosshair: {
    backgroundColor: "#FF4D4F",
    borderRadius: 1,
    height: PLOT,
    position: "absolute",
    top: 0,
    width: 1.5,
  },
  pill: {
    alignItems: "center",
    backgroundColor: PILL,
    borderColor: PILL_BORDER,
    borderRadius: 999,
    borderWidth: 1,
    justifyContent: "center",
    left: 0,
    maxWidth: "100%",
    paddingLeft: 12,
    paddingRight: 11,
    paddingVertical: 5,
    position: "absolute",
    top: 0,
    zIndex: 4,
  },
  pillText: { color: "#FFFFFF", fontSize: 13, fontVariant: ["tabular-nums"], fontWeight: "600" },
  pillDot: { color: "rgba(255,255,255,0.72)" },
  caretSlot: { bottom: -6, height: 7, overflow: "hidden", position: "absolute", width: 14 },
  caret: {
    backgroundColor: PILL,
    borderBottomWidth: 1,
    borderColor: PILL_BORDER,
    borderRightWidth: 1,
    height: 12,
    left: 1,
    position: "absolute",
    top: -8,
    transform: [{ rotate: "45deg" }],
    width: 12,
  },
  footer: { color: MUTED, fontSize: 13, fontWeight: "600", marginTop: 6, textAlign: "center" },
  footerMark: { fontWeight: "800" },
  legend: { alignItems: "center", flexDirection: "row", gap: 16, justifyContent: "center", marginTop: 4 },
  legendItem: { alignItems: "center", flexDirection: "row", gap: 6 },
  swatch: { borderRadius: 2, height: 9, width: 9 },
  dash: { alignItems: "center", flexDirection: "row", gap: 2, height: 9 },
  dashDot: { borderRadius: 1, height: 2, width: 4 },
  legendText: { color: MUTED, fontSize: 12, fontWeight: "600" },
});
