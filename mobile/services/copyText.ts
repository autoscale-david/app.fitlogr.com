import { Clipboard, Share } from "react-native";

/** Copies text. Returns true when the clipboard took it, otherwise opens the share sheet. */
export function copyText(text: string): boolean {
  try {
    if (Clipboard && typeof Clipboard.setString === "function") {
      Clipboard.setString(text);
      return true;
    }
  } catch {
    // The share sheet is the fallback when the clipboard call is unavailable.
  }
  void Share.share({ message: text });
  return false;
}
