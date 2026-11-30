import { Directory, File, Paths } from "expo-file-system";

/** A small JPEG kept for meals. Rejected photos are never copied. */
export async function copyMealThumb(sourceUri: string, mealId: string, variant?: string): Promise<string | null> {
  try {
    const dir = new Directory(Paths.document, "meal-thumbs");
    if (!dir.exists) dir.create();
    const safeMeal = mealId.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80) || "meal";
    const safeVariant = variant?.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 48) ?? "";
    const dest = new File(dir, safeVariant ? `${safeMeal}-${safeVariant}.jpg` : `${safeMeal}.jpg`);
    if (dest.exists) return dest.uri;
    await new File(sourceUri).copy(dest);
    return dest.uri;
  } catch {
    return null;
  }
}
