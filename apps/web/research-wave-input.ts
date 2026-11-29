export type WaveItemTypes = Record<
  string,
  Record<string, "rating" | "nps" | "number">
>;

// An HTML number input uses min as its step base. Round both bounds for an integer-only wave.
export function waveNumberInput(
  item: { code: string; min: number; max: number },
  wave: number,
  types: WaveItemTypes,
) {
  const type = types[wave]?.[item.code];
  if (type === "number") return { min: item.min, max: item.max, step: "any" };
  if (type === "rating" || type === "nps")
    return { min: Math.ceil(item.min), max: Math.floor(item.max), step: "1" };
  return { disabled: true };
}
