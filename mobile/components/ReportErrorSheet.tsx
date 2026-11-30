import { useEffect, useState } from "react";
import { ActivityIndicator, Modal, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from "react-native";
import type { ExpectedErrorCategory } from "@fitlogr/shared";
import { parseOptionalNumber } from "../services/debugCopy";
import type { PhotoErrorReportInput } from "../services/photos/errorReports";
import { colors } from "../theme";
import { ui } from "./settingsUi";

const CATEGORIES: { value: ExpectedErrorCategory; label: string }[] = [
  { value: "meal", label: "Meal" },
  { value: "workout", label: "Workout" },
  { value: "none", label: "None" },
];

type Draft = Pick<
  PhotoErrorReportInput,
  "expectedCategory" | "expectedLabel" | "expectedCaloriesKcal" | "expectedProteinG" | "expectedCarbsG" | "expectedFatG"
>;

export function ReportErrorSheet({
  visible,
  onClose,
  onSubmit,
}: {
  visible: boolean;
  onClose: () => void;
  onSubmit: (draft: Draft) => Promise<void>;
}) {
  const [category, setCategory] = useState<ExpectedErrorCategory | null>(null);
  const [label, setLabel] = useState("");
  const [calories, setCalories] = useState("");
  const [protein, setProtein] = useState("");
  const [carbs, setCarbs] = useState("");
  const [fat, setFat] = useState("");
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!visible) return;
    setCategory(null);
    setLabel("");
    setCalories("");
    setProtein("");
    setCarbs("");
    setFat("");
    setFormError(null);
    setSaving(false);
  }, [visible]);

  async function submit() {
    if (saving) return;
    if (!category) {
      setFormError("Choose Meal, Workout, or None.");
      return;
    }
    const kcal = parseOptionalNumber(calories, 20000);
    const proteinG = parseOptionalNumber(protein, 2000);
    const carbsG = parseOptionalNumber(carbs, 2000);
    const fatG = parseOptionalNumber(fat, 2000);
    if (kcal === "invalid" || proteinG === "invalid" || carbsG === "invalid" || fatG === "invalid") {
      setFormError("Use a number, or leave a field blank.");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      await onSubmit({
        expectedCategory: category,
        expectedLabel: label,
        expectedCaloriesKcal: kcal,
        expectedProteinG: proteinG,
        expectedCarbsG: carbsG,
        expectedFatG: fatG,
      });
    } catch (error) {
      setFormError(error instanceof Error ? error.message : "Could not save the report.");
      setSaving(false);
    }
  }

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <ScrollView contentContainerStyle={styles.scroll} keyboardShouldPersistTaps="handled">
          <View style={styles.card}>
            <Text style={ui.cardTitle}>Report Error</Text>
            <Text style={ui.body}>What should this photo have been?</Text>
            <Text style={styles.fieldLabel}>Expected Category</Text>
            <View style={styles.pills}>
              {CATEGORIES.map((option) => {
                const selected = category === option.value;
                return (
                  <Pressable
                    key={option.value}
                    style={[styles.pill, selected && styles.pillOn]}
                    onPress={() => setCategory(option.value)}
                    accessibilityRole="button"
                    accessibilityState={{ selected }}
                  >
                    <Text style={[styles.pillText, selected && styles.pillTextOn]}>{option.label}</Text>
                  </Pressable>
                );
              })}
            </View>
            <Text style={styles.fieldLabel}>Expected Label</Text>
            <TextInput
              value={label}
              onChangeText={setLabel}
              placeholder="Label"
              placeholderTextColor={colors.faint}
              style={ui.input}
              autoCorrect
              maxLength={120}
            />
            <Text style={styles.fieldLabel}>Expected Calories</Text>
            <View style={styles.kcalRow}>
              <TextInput
                value={calories}
                onChangeText={setCalories}
                placeholder=""
                keyboardType="decimal-pad"
                style={[ui.input, styles.kcalInput]}
                accessibilityLabel="Expected Calories"
              />
              <Text style={styles.suffix}>kcal</Text>
            </View>
            <Text style={styles.fieldLabel}>Expected Macros</Text>
            <View style={styles.macroRow}>
              <MacroField label="P" value={protein} onChange={setProtein} />
              <Text style={styles.bar}>|</Text>
              <MacroField label="C" value={carbs} onChange={setCarbs} />
              <Text style={styles.bar}>|</Text>
              <MacroField label="F" value={fat} onChange={setFat} />
            </View>
            {formError ? <Text style={ui.error}>{formError}</Text> : null}
            <Pressable style={ui.primary} disabled={saving} onPress={() => void submit()} accessibilityRole="button">
              {saving ? <ActivityIndicator color="#062214" /> : <Text style={ui.primaryText}>Submit Report</Text>}
            </Pressable>
            <Pressable style={ui.secondary} disabled={saving} onPress={onClose} accessibilityRole="button">
              <Text style={ui.secondaryText}>Cancel</Text>
            </Pressable>
          </View>
        </ScrollView>
      </View>
    </Modal>
  );
}

function MacroField({ label, value, onChange }: { label: string; value: string; onChange: (value: string) => void }) {
  return (
    <View style={styles.macroField}>
      <TextInput
        value={value}
        onChangeText={onChange}
        keyboardType="decimal-pad"
        style={[ui.input, styles.macroInput]}
        accessibilityLabel={`Expected ${label}`}
      />
      <Text style={styles.suffix}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: { flex: 1, backgroundColor: "rgba(0,0,0,0.72)" },
  scroll: { flexGrow: 1, justifyContent: "center", padding: 24 },
  card: { backgroundColor: colors.card, borderRadius: 14, padding: 14 },
  fieldLabel: { color: colors.muted, fontSize: 13, fontWeight: "700", marginTop: 12 },
  pills: { flexDirection: "row", gap: 8, marginTop: 8 },
  pill: { flex: 1, borderRadius: 999, backgroundColor: "#222428", paddingVertical: 8, alignItems: "center" },
  pillOn: { backgroundColor: colors.green },
  pillText: { color: colors.text, fontWeight: "700", fontSize: 14 },
  pillTextOn: { color: "#062214" },
  kcalRow: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 8 },
  kcalInput: { flex: 1, marginTop: 0 },
  macroRow: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 8 },
  macroField: { flex: 1, flexDirection: "row", alignItems: "center", gap: 4 },
  macroInput: { flex: 1, marginTop: 0, textAlign: "center" },
  suffix: { color: colors.muted, fontWeight: "700" },
  bar: { color: colors.faint, fontWeight: "700" },
});
