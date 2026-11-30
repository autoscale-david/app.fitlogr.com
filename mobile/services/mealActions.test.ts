import { describe, expect, it } from "vitest";
import { mealRemoveAction } from "./mealActions";

describe("mealRemoveAction", () => {
  it("returns Exclude for photo-backed meals", () => {
    const action = mealRemoveAction({ photoId: "photo-123" });
    expect(action.kind).toBe("exclude");
    expect(action.buttonLabel).toBe("Exclude");
    expect(action.confirmTitle).toBe("Exclude meal");
    expect(action.confirmButtonLabel).toBe("Exclude");
    expect(action.confirmMessage).toBe("Remove this meal and exclude its photo so scanning won't re-add it?");
  });

  it("mentions every photo when the meal has more than one", () => {
    const action = mealRemoveAction({ photoId: "photo-123", photoCount: 2 });
    expect(action.kind).toBe("exclude");
    expect(action.confirmMessage).toBe("Remove this meal and exclude its photos so scanning won't re-add them?");
  });

  it("returns Delete for manually added meals without a photoId", () => {
    for (const input of [{ photoId: null }, { photoId: undefined }, { photoId: "" }, {}]) {
      const action = mealRemoveAction(input);
      expect(action.kind).toBe("delete");
      expect(action.buttonLabel).toBe("Delete");
      expect(action.confirmTitle).toBe("Delete meal");
      expect(action.confirmButtonLabel).toBe("Delete");
    }
  });
});
