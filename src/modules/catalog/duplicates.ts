/**
 * Splits off repeated photos of the same garment. They are not shown, but their ids
 * still lead to the garment they repeat, so looks saved with them keep opening.
 */
export function splitDuplicates<T extends { id: string; duplicate_of?: string | null }>(items: T[]) {
  const shown: T[] = []
  const repeats = new Map<string, string>()
  for (const item of items) {
    if (item.duplicate_of) repeats.set(item.id, item.duplicate_of)
    else shown.push(item)
  }
  return { shown, repeats }
}
