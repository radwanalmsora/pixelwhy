/**
 * Change units: the smallest edits PixelWhy can apply independently.
 *
 * Text is handled as latin1 strings so that every byte survives a round trip,
 * whatever the file encoding is. Line numbers follow `git diff -U0`.
 */
import { lstat, readFile } from 'node:fs/promises';
import path from 'node:path';
import { diffFile, type GitChange } from './git';
import type { ChangeKind } from './types';

export interface ChangeUnit {
  id: string;
  file: string;
  kind: ChangeKind;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  /** Lines added by this edit, with their line endings. */
  insert: string[];
  /** Lines removed by this edit, with their line endings. */
  remove: string[];
}

export interface FileChange {
  file: string;
  status: 'added' | 'modified' | 'deleted';
  base: Buffer | null;
  next: Buffer | null;
  units: ChangeUnit[];
}

export interface HunkHeader {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
}

const MAX_TEXT_BYTES = 2 * 1024 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;
/** Edits longer than this are not split into single lines. */
const MAX_REFINE_LINES = 80;
const PREVIEW_LINES = 12;

export function splitLines(text: string): string[] {
  return text === '' ? [] : text.split(/(?<=\n)/);
}

export function joinLines(lines: readonly string[], eol = '\n'): string {
  return lines.map((line, i) => (i < lines.length - 1 && !line.endsWith('\n') ? line + eol : line)).join('');
}

export function detectEol(text: string): '\r\n' | '\n' {
  return text.includes('\r\n') ? '\r\n' : '\n';
}

export function parseHunkHeaders(diff: string): HunkHeader[] {
  const pattern = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/gm;
  return [...diff.matchAll(pattern)].map((match) => ({
    oldStart: Number(match[1]),
    oldLines: match[2] === undefined ? 1 : Number(match[2]),
    newStart: Number(match[3]),
    newLines: match[4] === undefined ? 1 : Number(match[4]),
  }));
}

export function hunkUnits(
  file: string,
  base: string,
  next: string,
  headers: readonly HunkHeader[],
  nextId: () => string,
): ChangeUnit[] {
  const baseLines = splitLines(base);
  const nextLines = splitLines(next);
  return headers.map((header) => ({
    ...header,
    id: nextId(),
    file,
    kind: 'edit',
    insert: header.newLines ? nextLines.slice(header.newStart - 1, header.newStart - 1 + header.newLines) : [],
    remove: header.oldLines ? baseLines.slice(header.oldStart - 1, header.oldStart - 1 + header.oldLines) : [],
  }));
}

/** Rebuilds a file from its base version plus only the selected edits. */
export function applyUnits(base: string, units: readonly ChangeUnit[]): string {
  const baseLines = splitLines(base);
  const insertions = new Map<number, ChangeUnit[]>();
  const replacements = new Map<number, ChangeUnit>();
  for (const unit of units) {
    if (unit.oldLines === 0) {
      insertions.set(unit.oldStart, [...(insertions.get(unit.oldStart) ?? []), unit]);
    } else {
      replacements.set(unit.oldStart - 1, unit);
    }
  }

  const out: string[] = [];
  let i = 0;
  while (i <= baseLines.length) {
    const inserted = (insertions.get(i) ?? []).sort((a, b) => a.newStart - b.newStart);
    for (const unit of inserted) out.push(...unit.insert);
    if (i === baseLines.length) break;
    const replacement = replacements.get(i);
    if (replacement) {
      out.push(...replacement.insert);
      i += replacement.oldLines;
    } else {
      out.push(baseLines[i]!);
      i += 1;
    }
  }
  return joinLines(out, detectEol(base || (units[0]?.insert[0] ?? '')));
}

/** Takes the working copy and undoes only the selected edits. */
export function revertUnits(next: string, units: readonly ChangeUnit[]): string {
  const lines = splitLines(next);
  const eol = detectEol(next);
  const anchor = (unit: ChangeUnit) => (unit.newLines === 0 ? unit.newStart : unit.newStart - 1);
  // Bottom-up, so earlier line numbers stay valid.
  for (const unit of [...units].sort((a, b) => anchor(b) - anchor(a))) {
    const restored = unit.remove.map((line) => line.replace(/\r?\n$/, eol));
    lines.splice(anchor(unit), unit.newLines, ...restored);
  }
  return joinLines(lines, eol);
}

/** Content of one file when only `selected` edits are applied. `null` means the file is absent. */
export function composeContent(change: FileChange, selected: readonly ChangeUnit[]): Buffer | null {
  if (selected.length === 0) return change.base;
  const ids = new Set(selected.map((unit) => unit.id));
  if (change.units.every((unit) => ids.has(unit.id))) return change.next;
  if (change.units[0]?.kind !== 'edit' || !change.base) return change.next;
  return Buffer.from(applyUnits(change.base.toString('latin1'), selected), 'latin1');
}

/** Content of one working-copy file after undoing `selected` edits. */
export function revertContent(change: FileChange, selected: readonly ChangeUnit[]): Buffer | null {
  if (selected.length === 0) return change.next;
  if (change.units[0]?.kind !== 'edit' || !change.next) return change.base;
  return Buffer.from(revertUnits(change.next.toString('latin1'), selected), 'latin1');
}

/** Splits a multi-line edit into single-line edits when that is safe. */
export function refineUnit(unit: ChangeUnit): ChangeUnit[] {
  if (unit.kind !== 'edit' || unit.newLines < 2 || unit.newLines > MAX_REFINE_LINES) return [unit];
  if (unit.oldLines === 0) {
    return unit.insert.map((line, i) => ({
      ...unit,
      id: `${unit.id}.${i + 1}`,
      newStart: unit.newStart + i,
      newLines: 1,
      insert: [line],
    }));
  }
  if (unit.oldLines === unit.newLines) {
    return unit.insert.map((line, i) => ({
      ...unit,
      id: `${unit.id}.${i + 1}`,
      oldStart: unit.oldStart + i,
      oldLines: 1,
      newStart: unit.newStart + i,
      newLines: 1,
      insert: [line],
      remove: [unit.remove[i]!],
    }));
  }
  return [unit];
}

export function isBinary(content: Uint8Array): boolean {
  return content.subarray(0, 8000).includes(0);
}

const normalizeEol = (text: string) => text.replace(/\r\n/g, '\n');

async function readRegularFile(file: string): Promise<Buffer | null> {
  try {
    const info = await lstat(file);
    return info.isFile() ? await readFile(file) : null;
  } catch {
    return null;
  }
}

function preview(content: Buffer | null): string[] {
  if (!content || isBinary(content)) return [];
  return splitLines(content.subarray(0, 20_000).toString('latin1')).slice(0, PREVIEW_LINES);
}

/**
 * Builds change units for every changed file. Base content is read from the
 * shadow copy (so line endings match a real checkout), new content from the
 * working tree.
 */
export async function collectChanges(
  repoRoot: string,
  shadowRoot: string,
  commit: string,
  gitChanges: readonly GitChange[],
): Promise<{ changes: FileChange[]; warnings: string[] }> {
  const changes: FileChange[] = [];
  const warnings: string[] = [];
  let counter = 0;
  const nextId = () => `u${++counter}`;

  for (const { file, status: gitStatus } of gitChanges) {
    const base = gitStatus === 'added' ? null : await readRegularFile(path.join(shadowRoot, file));
    const next = gitStatus === 'deleted' ? null : await readRegularFile(path.join(repoRoot, file));
    if (gitStatus !== 'deleted' && next === null) {
      warnings.push(`Skipped ${file}: it is not a regular file.`);
      continue;
    }
    if (gitStatus !== 'added' && base === null) {
      warnings.push(`Skipped ${file}: its previous version could not be read.`);
      continue;
    }
    if (next && next.length > MAX_FILE_BYTES) {
      warnings.push(`Skipped ${file}: larger than 25 MB.`);
      continue;
    }
    if (base && next && base.equals(next)) continue;

    const status = base === null ? 'added' : next === null ? 'deleted' : 'modified';
    const whole = (kind: ChangeKind): ChangeUnit => {
      const added = preview(next);
      const removed = preview(base);
      return {
        id: nextId(),
        file,
        kind,
        oldStart: 1,
        oldLines: removed.length,
        newStart: 1,
        newLines: added.length,
        insert: added,
        remove: removed,
      };
    };

    let units: ChangeUnit[];
    if (status === 'added') {
      units = [whole('create')];
    } else if (status === 'deleted') {
      units = [whole('delete')];
    } else if (isBinary(base!) || isBinary(next!) || base!.length > MAX_TEXT_BYTES || next!.length > MAX_TEXT_BYTES) {
      units = [whole('replace')];
    } else {
      const headers = parseHunkHeaders(await diffFile(repoRoot, commit, file));
      const baseText = base!.toString('latin1');
      const nextText = next!.toString('latin1');
      const unchanged = normalizeEol(baseText) === normalizeEol(nextText);
      if (unchanged) continue;
      units = headers.length ? hunkUnits(file, baseText, nextText, headers, nextId) : [whole('replace')];
      // Safety net: if applying every edit does not rebuild the file, treat it as one unit.
      if (units[0]!.kind === 'edit' && normalizeEol(applyUnits(baseText, units)) !== normalizeEol(nextText)) {
        units = [whole('replace')];
      }
    }
    changes.push({ file, status, base, next, units });
  }
  return { changes, warnings };
}
