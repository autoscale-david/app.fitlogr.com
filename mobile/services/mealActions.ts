export interface MealRemoveAction {
  kind: "exclude" | "delete";
  buttonLabel: "Exclude" | "Delete";
  confirmTitle: string;
  confirmMessage: string;
  confirmButtonLabel: "Exclude" | "Delete";
}

/** Photo-backed meals are excluded so scanning does not re-add them; manually added meals are deleted. */
export function mealRemoveAction(input: { photoId?: string | null; photoCount?: number }): MealRemoveAction {
  if (input.photoId) {
    const several = (input.photoCount ?? 1) > 1;
    return {
      kind: "exclude",
      buttonLabel: "Exclude",
      confirmTitle: "Exclude meal",
      confirmMessage: several
        ? "Remove this meal and exclude its photos so scanning won't re-add them?"
        : "Remove this meal and exclude its photo so scanning won't re-add it?",
      confirmButtonLabel: "Exclude",
    };
  }
  return {
    kind: "delete",
    buttonLabel: "Delete",
    confirmTitle: "Delete meal",
    confirmMessage: "Remove this meal from the day?",
    confirmButtonLabel: "Delete",
  };
}
