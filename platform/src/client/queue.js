/**
 * Device-side offline queue for the POS and captain apps (runs in the browser or a service worker).
 * Storage and transport are injected so it works with IndexedDB/localStorage and any fetch wrapper.
 *
 * Guarantees: operations are persisted before they are acknowledged to the user, sent strictly in order, and
 * retried with the same `opId` until the server answers, so the server can de-duplicate.
 */
export class OfflineQueue {
  /**
   * @param {{ storage: { load(): Promise<any[]>, save(ops: any[]): Promise<void> },
   *   transport: (ops: any[]) => Promise<{ opId: string, status: string, error?: string }[]>,
   *   uuid?: () => string, now?: () => number, maxBatch?: number }} o
   */
  constructor(o) {
    this.o = o;
    this.uuid = o.uuid ?? (() => crypto.randomUUID());
    this.now = o.now ?? Date.now;
    this.maxBatch = o.maxBatch ?? 20;
    this.attempts = 0;
    this.nextTryAt = 0;
    /** Results the server returned that need human attention (conflicts, rejections). */
    this.attention = [];
  }

  async enqueue(type, payload) {
    const ops = await this.o.storage.load();
    const op = { opId: this.uuid(), type, payload, clientTs: this.now() };
    ops.push(op);
    await this.o.storage.save(ops);
    return op.opId;
  }

  async pending() {
    return (await this.o.storage.load()).length;
  }

  /** Send queued operations. Returns once everything is acknowledged or the network is unavailable. */
  async flush() {
    if (this.now() < this.nextTryAt) return { sent: 0, waiting: true };
    let sent = 0;
    for (;;) {
      const ops = await this.o.storage.load();
      if (!ops.length) break;
      const batch = ops.slice(0, this.maxBatch);
      let results;
      try {
        results = await this.o.transport(batch);
      } catch {
        // offline or timeout: keep everything, back off 2s, 4s, ... up to 5 minutes
        this.attempts++;
        this.nextTryAt = this.now() + Math.min(2000 * 2 ** (this.attempts - 1), 300_000);
        return { sent, waiting: true };
      }
      const done = new Set();
      for (const r of results) {
        if (r.status === 'error') continue; // transient server fault: retry the same opId
        done.add(r.opId);
        if (r.status === 'conflict' || r.status === 'rejected') this.attention.push(r);
      }
      const remaining = ops.filter((x) => !done.has(x.opId));
      await this.o.storage.save(remaining);
      sent += done.size;
      if (!done.size) {
        this.attempts++;
        this.nextTryAt = this.now() + Math.min(2000 * 2 ** (this.attempts - 1), 300_000);
        return { sent, waiting: true };
      }
    }
    this.attempts = 0;
    return { sent, waiting: false };
  }
}

/** Minimal in-memory storage, handy for tests and as a reference implementation. */
export class MemoryStorage {
  constructor() {
    this.ops = [];
  }

  async load() {
    return structuredClone(this.ops);
  }

  async save(ops) {
    this.ops = structuredClone(ops);
  }
}
