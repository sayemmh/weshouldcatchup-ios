import { Query, Transaction, type Firestore } from "firebase-admin/firestore";

/**
 * Counts Firestore reads roughly the way they are billed: one per document, and one for a query
 * that finds nothing. It wraps the client for the whole test file.
 */
export class ReadCounter {
  total = 0;
  paused = false;

  constructor(db: Firestore) {
    const add = (reads: number) => {
      if (!this.paused) this.total += reads;
    };

    const getAll = db.getAll.bind(db);
    db.getAll = ((...refs: Parameters<typeof getAll>) => {
      add(refs.length);
      return getAll(...refs);
    }) as typeof db.getAll;

    const inTransaction = Transaction.prototype as unknown as {
      get(target: unknown): Promise<unknown>;
      getAll(...refs: unknown[]): Promise<unknown>;
    };
    const { get: txGet, getAll: txGetAll } = inTransaction;
    inTransaction.get = function (target) {
      if (!(target instanceof Query)) add(1); // queries are counted below
      return txGet.call(this, target);
    };
    inTransaction.getAll = function (...refs) {
      add(refs.length);
      return txGetAll.apply(this, refs);
    };

    const queries = Query.prototype as unknown as {
      _get(options: unknown): Promise<{ result: { size: number } }>;
    };
    const runQuery = queries._get;
    queries._get = async function (options) {
      const found = await runQuery.call(this, options);
      add(Math.max(1, found.result.size));
      return found;
    };
  }

  /** Reads made by the test itself do not count. */
  async uncounted<T>(work: () => Promise<T>): Promise<T> {
    this.paused = true;
    try {
      return await work();
    } finally {
      this.paused = false;
    }
  }
}
