import type { ShopDatabase } from './db.js';

export const FAULT_NAMES = ['slow-db', 'payment-failure', 'skip-email'] as const;

export type FaultName = (typeof FAULT_NAMES)[number];

export type FaultState = Readonly<Record<FaultName, boolean>>;

/** Read-only view handed to the code paths a fault breaks. */
export interface FaultReader {
  isOn(name: FaultName): boolean;
}

export interface FaultStore extends FaultReader {
  current(): FaultState;
  /** Writes the row first, so a failed write leaves the in-memory state unchanged. */
  set(name: FaultName, enabled: boolean): FaultState;
}

export function isFaultName(value: unknown): value is FaultName {
  return typeof value === 'string' && (FAULT_NAMES as readonly string[]).includes(value);
}

function loadState(db: ShopDatabase): FaultState {
  const state: Record<FaultName, boolean> = { 'slow-db': false, 'payment-failure': false, 'skip-email': false };
  const rows = db.prepare('SELECT name, enabled FROM fault_state').all() as { name: string; enabled: number }[];
  for (const row of rows) {
    if (isFaultName(row.name)) state[row.name] = row.enabled !== 0;
  }
  return Object.freeze(state);
}

/** Restores the Fault_State stored in the Shop_Database. */
export function openFaultStore(db: ShopDatabase): FaultStore {
  let state = loadState(db);
  // Upsert so a database missing a row still records the change.
  const write = db.prepare(
    'INSERT INTO fault_state (name, enabled) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET enabled = excluded.enabled',
  );
  return {
    isOn: (name) => state[name],
    current: () => state,
    set(name, enabled) {
      if (!isFaultName(name)) throw new Error(`unknown fault switch: ${String(name)}`);
      write.run(name, enabled ? 1 : 0);
      state = Object.freeze({ ...state, [name]: enabled });
      return state;
    },
  };
}
