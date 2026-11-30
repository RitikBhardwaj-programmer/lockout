/** The statements the app ran, newest last, for the inspect drawer (FR9). Kept in memory only. */
import type { EngineCall } from '../engine/client';

export interface LogEntry extends EngineCall {
  seq: number;
  at: Date;
}

export const LOG_LIMIT = 3000;

export class CallLog {
  private entries: LogEntry[] = [];
  private listeners = new Set<(entry: LogEntry) => void>();
  private next = 1;
  private readonly limit: number;

  constructor(limit = LOG_LIMIT) {
    this.limit = limit;
  }

  add(call: EngineCall): LogEntry {
    const entry = { ...call, seq: this.next++, at: new Date() };
    this.entries.push(entry);
    if (this.entries.length > this.limit) this.entries.shift();
    for (const listener of this.listeners) listener(entry);
    return entry;
  }

  /** All statements since the page loaded, including those no longer kept. */
  get total(): number {
    return this.next - 1;
  }

  list(): readonly LogEntry[] {
    return this.entries;
  }

  subscribe(listener: (entry: LogEntry) => void): void {
    this.listeners.add(listener);
  }
}

/** Sum of the engine's own times; undefined for a failed call, which has none. */
export function elapsedMs(call: EngineCall): number | undefined {
  if (!call.envelopes) return undefined;
  return call.envelopes.reduce((sum, e) => sum + (e.elapsed_ms ?? 0), 0);
}
