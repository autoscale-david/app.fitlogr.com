import { Redirect } from "expo-router";

/** Daily Log and Debug Log are one screen. Older links land on Debug Log. */
export default function PhotoLogScreen() {
  return <Redirect href="/settings/debug" />;
}
