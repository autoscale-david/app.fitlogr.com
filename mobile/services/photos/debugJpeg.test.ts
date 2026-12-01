import { describe, expect, it } from "vitest";
import { storedPhotoReadAttempts } from "./displayUri";

describe("debug jpeg paths", () => {
  it("resolves a relative meal thumb before it is handed to the image reader", () => {
    const attempts = storedPhotoReadAttempts(
      ["meal-thumbs/dinner-kiwi.jpg", "file:///var/mobile/Containers/Data/Application/old/Documents/meal-thumbs/dinner-kiwi.jpg"],
      "file:///var/mobile/Containers/Data/Application/new/Documents/",
    );
    expect(attempts[0]).toBe("file:///var/mobile/Containers/Data/Application/new/Documents/meal-thumbs/dinner-kiwi.jpg");
    expect(attempts.some((uri) => uri === "meal-thumbs/dinner-kiwi.jpg")).toBe(false);
    expect(attempts.some((uri) => uri.startsWith("file:///private/var/"))).toBe(true);
  });
});
