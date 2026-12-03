export type ColorScheme = 'light' | 'dark';

export interface Viewport {
  name: string;
  width: number;
  height: number;
}

export interface PixelWhyConfig {
  baseRef: string;
  appDirectory: string;
  startCommand: string;
  routes: string[];
  discoverRoutes: boolean;
  maxRoutes: number;
  viewports: Viewport[];
  colorSchemes: ColorScheme[];
  fullPage: boolean;
  maxPageHeight: number;
  threshold: number;
  minRegionPixels: number;
  maskSelectors: string[];
  waitForSelector: string;
  freezeTime: boolean;
  storageState: string;
  settleDelayMs: number;
  serverTimeoutSeconds: number;
  browser: 'auto' | 'chrome' | 'msedge' | 'chromium';
  browserExecutablePath: string;
  copyFiles: string[];
  exclude: string[];
  maxAttributionRuns: number;
}

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

export type ProgressReporter = (message: string) => void;

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Region extends Rect {
  pixels: number;
}

export type ChangeKind = 'edit' | 'create' | 'delete' | 'replace';

export interface CulpritLocation {
  /** Repository-relative path using forward slashes. */
  file: string;
  /** 1-based line in the working copy. */
  line: number;
  endLine: number;
  kind: ChangeKind;
  removed: string[];
  added: string[];
}

/**
 * confirmed: the lines reproduce the change on their own, and without them it disappears.
 * sufficient: the lines reproduce the change on their own, but other edits can cause it too.
 * incomplete: the search stopped at the test limit.
 * unstable: the area changes by itself or could not be reproduced.
 */
export type Confidence = 'confirmed' | 'sufficient' | 'incomplete' | 'unstable';

export interface Attribution {
  confidence: Confidence;
  locations: CulpritLocation[];
  unitIds: string[];
  testRuns: number;
  durationMs: number;
  note?: string;
}

export interface RegionResult extends Region {
  id: string;
  /** Stable fingerprint used to remember areas marked as intended. */
  signature: string;
  accepted?: boolean;
  attribution?: Attribution;
}

export interface ViewResult {
  id: string;
  route: string;
  viewport: Viewport;
  colorScheme: ColorScheme;
  /** Size of the comparison canvas (the larger of both screenshots). */
  width: number;
  height: number;
  beforeSize: Size;
  afterSize: Size;
  changedPixels: number;
  regions: RegionResult[];
  images: { before: string; after: string; highlight: string };
  warnings: string[];
}

export interface ScanReport {
  id: string;
  createdAt: string;
  repoRoot: string;
  appDirectory: string;
  framework: string;
  baseRef: string;
  baseCommit: string;
  changedFiles: { file: string; status: string; edits: number }[];
  views: ViewResult[];
  warnings: string[];
  durationMs: number;
  outputDirectory: string;
}
