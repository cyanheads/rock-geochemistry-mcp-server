/**
 * @fileoverview Counts the canvases this process holds and the rows staged on them, and picks the
 * ones to drop when a new build needs the room.
 * @module services/canvas/canvas-budget
 */

/** What all canvases together may hold. */
export interface CanvasLimits {
  /** A canvas used within this time is never dropped for another. */
  readonly keptMs: number;
  readonly mostCanvases: number;
  /** Rows in all staged tables. */
  readonly mostRows: number;
}

/**
 * The largest build, 20,000 analyses with 40 variables, stages about 820,000 rows. An empty canvas
 * takes about 5 MB of memory, and 1,000,000 rows about 400 MB.
 */
export const CANVAS_LIMITS: CanvasLimits = {
  keptMs: 10 * 60_000,
  mostCanvases: 100,
  mostRows: 1_000_000,
};

/** A canvas as the budget knows it. */
interface HeldCanvas {
  readonly canvasId: string;
  readonly tables: readonly string[];
  readonly tenantId: string | undefined;
}

/** Room for one build. The caller drops `dropped` before it stages, and then settles the claim. */
interface Claim {
  /** Gives the room back: nothing was staged. */
  cancel(): void;
  /** Canvases that made room. The budget has forgotten them already. */
  readonly dropped: readonly HeldCanvas[];
  /** Counts what was staged in place of what was claimed. */
  keep(staged: {
    readonly canvasId: string;
    readonly rowsByTable: ReadonlyMap<string, number>;
    readonly tenantId: string | undefined;
  }): void;
}

/** Counts canvases and rows. */
export interface CanvasBudget {
  /**
   * Claims room for a build. It decides at once, so two builds can't both take the same room.
   *
   * @param canvasId - The canvas to stage on. Unset, a new one.
   * @returns `undefined` when the canvases in use leave no room.
   */
  claim(rows: number, canvasId?: string): Claim | undefined;
  /** Forgets a canvas that isn't there any more. */
  forget(canvasId: string): void;
  forgetTable(canvasId: string, table: string): void;
  /** Notes that a canvas is used. */
  touch(canvasId: string): void;
}

interface Entry {
  /** Rows claimed by builds that are writing to it. It isn't dropped while there is one. */
  readonly claims: Map<symbol, number>;
  lastUsed: number;
  readonly rowsByTable: Map<string, number>;
  tenantId?: string | undefined;
}

const sumOf = (counts: Iterable<number>) => [...counts].reduce((sum, count) => sum + count, 0);

const rowsOn = ({ claims, rowsByTable }: Entry) =>
  sumOf(claims.values()) + sumOf(rowsByTable.values());

/** Creates the count. */
export function createCanvasBudget(limits: CanvasLimits = CANVAS_LIMITS): CanvasBudget {
  // A canvas that is still being made goes by its claim.
  const entries = new Map<string | symbol, Entry>();

  /** Takes out the least recently used canvases until `rows` more fit. */
  function makeRoom(rows: number, canvasId: string | undefined): HeldCanvas[] | undefined {
    const isNew = canvasId === undefined || !entries.has(canvasId);
    let canvases = entries.size + (isNew ? 1 : 0);
    let total = rows + sumOf([...entries.values()].map(rowsOn));
    const isOver = () => canvases > limits.mostCanvases || total > limits.mostRows;

    const idleSince = Date.now() - limits.keptMs;
    const idle = [...entries]
      .flatMap(([id, entry]) => (typeof id === 'string' ? [{ canvasId: id, entry }] : []))
      .filter(({ canvasId: id, entry }) => id !== canvasId && entry.claims.size === 0)
      .filter(({ entry }) => entry.lastUsed <= idleSince)
      .sort((a, b) => a.entry.lastUsed - b.entry.lastUsed);
    const dropped: HeldCanvas[] = [];
    for (const { canvasId: id, entry } of idle) {
      if (!isOver()) break;
      canvases -= 1;
      total -= rowsOn(entry);
      const { rowsByTable, tenantId } = entry;
      dropped.push({ canvasId: id, tables: [...rowsByTable.keys()], tenantId });
    }
    // A build that has the server to itself fits, whatever its size.
    if (isOver() && (canvases > 1 || total > rows)) return;
    for (const { canvasId: id } of dropped) entries.delete(id);
    return dropped;
  }

  return {
    claim(rows, canvasId) {
      const dropped = makeRoom(rows, canvasId);
      if (!dropped) return;
      const claim = Symbol('claim');
      const id = canvasId ?? claim;
      const entry: Entry = entries.get(id) ?? {
        claims: new Map(),
        lastUsed: Date.now(),
        rowsByTable: new Map(),
      };
      entry.claims.set(claim, rows);
      entries.set(id, entry);
      return {
        dropped,
        cancel() {
          entry.claims.delete(claim);
          if (rowsOn(entry) === 0 && entry.claims.size === 0) entries.delete(id);
        },
        keep({ canvasId: stagedOn, rowsByTable, tenantId }) {
          entry.claims.delete(claim);
          entries.delete(id);
          entries.set(stagedOn, entry);
          for (const [table, count] of rowsByTable) entry.rowsByTable.set(table, count);
          entry.tenantId = tenantId;
          entry.lastUsed = Date.now();
        },
      };
    },

    forget(canvasId) {
      entries.delete(canvasId);
    },

    forgetTable(canvasId, table) {
      entries.get(canvasId)?.rowsByTable.delete(table);
    },

    touch(canvasId) {
      const entry = entries.get(canvasId);
      if (entry) entry.lastUsed = Date.now();
    },
  };
}
