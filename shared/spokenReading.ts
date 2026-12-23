export function joinSpokenReadings(...values: Array<string | null | undefined>): string {
  return values.map((value) => value?.trim()).filter((value) => value && value !== "-").join("、");
}
