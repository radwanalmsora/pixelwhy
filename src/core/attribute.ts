import { refineUnit, type ChangeUnit } from './changes';
import { BudgetExceededError, ddmin } from './ddmin';
import type { Confidence, CulpritLocation } from './types';

export interface Isolation {
  confidence: Confidence;
  units: ChangeUnit[];
  runs: number;
  note?: string;
}

export interface IsolationOptions {
  maxRuns: number;
  onRun?: (run: number, edits: number) => void;
}

function groupByFile(units: readonly ChangeUnit[]): ChangeUnit[][] {
  const groups = new Map<string, ChangeUnit[]>();
  for (const unit of units) groups.set(unit.file, [...(groups.get(unit.file) ?? []), unit]);
  return [...groups.values()];
}

/**
 * Finds the edits that cause a visual change. `reproduces` renders the app with
 * only the given edits and reports whether the change appears.
 *
 * Search order: whole files, then individual edits, then single lines. Finally,
 * the result is checked both ways: the lines alone reproduce the change, and
 * everything except them does not.
 */
export async function isolateCause(
  units: readonly ChangeUnit[],
  reproduces: (subset: ChangeUnit[]) => Promise<boolean>,
  options: IsolationOptions,
): Promise<Isolation> {
  const cache = new Map<string, boolean>();
  let runs = 0;
  const test = async (subset: ChangeUnit[]): Promise<boolean> => {
    const key = subset.map((unit) => unit.id).sort().join(',');
    const known = cache.get(key);
    if (known !== undefined) return known;
    if (runs >= options.maxRuns) throw new BudgetExceededError();
    runs++;
    options.onRun?.(runs, subset.length);
    const result = await reproduces(subset);
    cache.set(key, result);
    return result;
  };

  if (await test([])) {
    return {
      confidence: 'unstable',
      units: [],
      runs,
      note: 'This area looks different even without your edits, so it probably changes on every load. Add a selector for it to pixelwhy.maskSelectors.',
    };
  }
  if (!(await test([...units]))) {
    return {
      confidence: 'unstable',
      units: [],
      runs,
      note: 'The change could not be reproduced reliably. Try a larger pixelwhy.settleDelayMs.',
    };
  }

  let candidates = [...units];
  let complete = true;
  const files = groupByFile(candidates);
  if (files.length > 1) {
    const search = await ddmin(files, (groups) => test(groups.flat()));
    candidates = search.result.flat();
    complete = search.complete;
  }
  if (complete) {
    const search = await ddmin(candidates, test);
    candidates = search.result;
    complete = search.complete;
  }

  let universe = [...units];
  if (complete) {
    const refined = candidates.flatMap(refineUnit);
    if (refined.length > candidates.length) {
      const parents = new Set(candidates.map((unit) => unit.id));
      universe = units.flatMap((unit) => (parents.has(unit.id) ? refineUnit(unit) : [unit]));
      const search = await ddmin(refined, test);
      candidates = search.result;
      complete = search.complete;
    }
  }

  if (!complete) {
    return {
      confidence: 'incomplete',
      units: candidates,
      runs,
      note: 'The search stopped at the test limit. The cause is somewhere in these lines.',
    };
  }

  const found = new Set(candidates.map((unit) => unit.id));
  try {
    const necessary = !(await test(universe.filter((unit) => !found.has(unit.id))));
    return {
      confidence: necessary ? 'confirmed' : 'sufficient',
      units: candidates,
      runs,
      note: necessary ? undefined : 'These lines cause the change on their own, but other edits can cause it too.',
    };
  } catch (error) {
    if (!(error instanceof BudgetExceededError)) throw error;
    return { confidence: 'sufficient', units: candidates, runs };
  }
}

const decodeLines = (lines: readonly string[]) =>
  lines.map((line) => Buffer.from(line, 'latin1').toString('utf8').replace(/\r?\n$/, ''));

/** Readable file and line locations, with neighbouring lines merged. */
export function toLocations(units: readonly ChangeUnit[]): CulpritLocation[] {
  const sorted = [...units].sort((a, b) => a.file.localeCompare(b.file) || a.newStart - b.newStart);
  const locations: CulpritLocation[] = [];
  for (const unit of sorted) {
    const line = unit.newLines === 0 ? Math.max(1, unit.newStart) : unit.newStart;
    const endLine = line + Math.max(0, unit.newLines - 1);
    const previous = locations.at(-1);
    if (
      previous &&
      previous.file === unit.file &&
      previous.kind === 'edit' &&
      unit.kind === 'edit' &&
      line <= previous.endLine + 1
    ) {
      previous.endLine = Math.max(previous.endLine, endLine);
      previous.removed.push(...decodeLines(unit.remove));
      previous.added.push(...decodeLines(unit.insert));
      continue;
    }
    locations.push({
      file: unit.file,
      line,
      endLine,
      kind: unit.kind,
      removed: decodeLines(unit.remove).slice(0, 40),
      added: decodeLines(unit.insert).slice(0, 40),
    });
  }
  return locations;
}
