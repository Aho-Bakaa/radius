/**
 * Wrecking ball: a new sidebar folder appears instantly with a generated
 * two-word name ("starling-murmuration") that the user may rename later.
 */
const FIRST = [
  'amber', 'birch', 'cedar', 'cobalt', 'coral', 'dusk', 'ember', 'fern', 'flint', 'frost',
  'harbor', 'heron', 'indigo', 'juniper', 'kestrel', 'lark', 'linen', 'lunar', 'maple', 'marsh',
  'moss', 'onyx', 'otter', 'pine', 'plover', 'quartz', 'raven', 'reed', 'sable', 'slate',
  'sparrow', 'starling', 'tern', 'thistle', 'umber', 'willow', 'wren', 'zephyr',
] as const

const SECOND = [
  'arcade', 'atlas', 'beacon', 'bloom', 'canyon', 'cascade', 'chorus', 'circuit', 'compass', 'current',
  'drift', 'echo', 'estuary', 'field', 'garden', 'glade', 'grove', 'harvest', 'hollow', 'lantern',
  'ledger', 'meadow', 'mosaic', 'murmuration', 'orbit', 'passage', 'prairie', 'quarry', 'ridge', 'signal',
  'summit', 'thicket', 'tide', 'trellis', 'valley', 'voyage', 'workshop', 'zenith',
] as const

export function generateFolderName(
  existingNames: readonly string[] = [],
  random: () => number = Math.random,
): string {
  const taken = new Set(existingNames.map((name) => name.trim().toLowerCase()))
  const pick = <T,>(values: readonly T[]): T =>
    values[Math.min(values.length - 1, Math.floor(random() * values.length))] as T
  for (let attempt = 0; attempt < 32; attempt += 1) {
    const candidate = `${pick(FIRST)}-${pick(SECOND)}`
    if (!taken.has(candidate)) return candidate
  }
  // Every sampled pair was taken: disambiguate rather than loop forever.
  const base = `${pick(FIRST)}-${pick(SECOND)}`
  let suffix = 2
  while (taken.has(`${base}-${suffix}`)) suffix += 1
  return `${base}-${suffix}`
}
