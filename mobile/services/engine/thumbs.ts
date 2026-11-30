import { Directory, File, Paths } from "expo-file-system";
import { toStoredPhotoUri } from "../photos/displayUri";

/** A small JPEG kept for meals. Rejected photos are never copied. */
export async function copyMealThumb(sourceUri: string, mealId: string, variant?: string): Promise<string | null> {
  try {
    const dir = new Directory(Paths.document, "meal-thumbs");
    if (!dir.exists) dir.create();
    const safeMeal = mealId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80) || "meal";
    const safeVariant = variant?.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) ?? "";
    const dest = new File(dir, safeVariant ? `${safeMeal}-${safeVariant}.jpg` : `${safeMeal}.jpg`);
    if (dest.exists) return dest.uri;
    const source = new File(sourceUri);
    if (source.uri === dest.uri) return dest.uri;
    await source.copy(dest);
    return dest.uri;
  } catch {
    return null;
  }
}

function thumbVariant(assetId?: string | null): string | undefined {
  if (!assetId) return undefined;
  const safe = assetId.replace(/^ph:\/\//, "").replace(/[^A-Za-z0-9_-]/g, "").slice(-40);
  return safe || undefined;
}

/**
 * Copies a meal photo into Documents and returns `meal-thumbs/...` when it can.
 * Relative paths stay valid after iOS gives the app a new sandbox container.
 */
export async function persistDisplayUri(sourceUri: string, mealId: string, assetId?: string | null): Promise<string> {
  const copied = await copyMealThumb(sourceUri, mealId, thumbVariant(assetId));
  if (!copied) return sourceUri;
  try {
    const directory = Paths.document.uri;
    return toStoredPhotoUri(copied, typeof directory === "string" ? directory : null);
  } catch {
    return copied;
  }
}
