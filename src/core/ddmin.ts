/**
 * Delta debugging (Zeller and Hildebrandt, "Simplifying and Isolating
 * Failure-Inducing Input", 2002): finds a small subset of `items` for which
 * `test` is still true.
 */
export class BudgetExceededError extends Error {
  constructor() {
    super('The test limit was reached.');
    this.name = 'BudgetExceededError';
  }
}

export function split<T>(items: readonly T[], parts: number): T[][] {
  const chunks: T[][] = [];
  let start = 0;
  for (let i = 0; i < parts; i++) {
    const size = Math.floor((items.length - start) / (parts - i));
    chunks.push(items.slice(start, start + size));
    start += size;
  }
  return chunks.filter((chunk) => chunk.length > 0);
}

/** `test(items)` must be true. `complete` is false when the test budget ran out. */
export async function ddmin<T>(
  items: readonly T[],
  test: (subset: T[]) => Promise<boolean>,
): Promise<{ result: T[]; complete: boolean }> {
  let current = [...items];
  let granularity = 2;
  try {
    while (current.length >= 2) {
      const chunks = split(current, granularity);
      let reduced = false;
      for (const chunk of chunks) {
        if (await test(chunk)) {
          current = chunk;
          granularity = 2;
          reduced = true;
          break;
        }
      }
      // With two chunks, each complement is the other chunk, which was just tested.
      if (!reduced && granularity > 2) {
        for (const chunk of chunks) {
          const excluded = new Set(chunk);
          const complement = current.filter((item) => !excluded.has(item));
          if (await test(complement)) {
            current = complement;
            granularity = Math.max(granularity - 1, 2);
            reduced = true;
            break;
          }
        }
      }
      if (!reduced) {
        if (granularity >= current.length) break;
        granularity = Math.min(current.length, granularity * 2);
      }
    }
  } catch (error) {
    if (error instanceof BudgetExceededError) return { result: current, complete: false };
    throw error;
  }
  return { result: current, complete: true };
}
