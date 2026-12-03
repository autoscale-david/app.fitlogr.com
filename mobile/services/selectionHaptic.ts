import { Platform } from "react-native";
import { shouldPlaySelectionHaptic } from "@fitlogr/shared";

/**
 * Selection tick while scrubbing a Review chart.
 *
 * expo-haptics is not a dependency (see mobile/package.json). Nothing else installed
 * can play a subtle selection haptic, and Vibration would buzz on every day.
 * This stays a no-op on iOS, Android, and web so the change can ship as a JS-only OTA.
 */
export function selectionHaptic(): void {
  if (!shouldPlaySelectionHaptic(Platform.OS)) return;
}
