// Tables are created on first use, so a deploy needs no separate migration step.
const ready = new WeakMap<object, Promise<unknown>>();

export function ensureSchema(db: D1Database, statements: string[]): Promise<unknown> {
  let p = ready.get(db);
  if (!p) {
    p = db.batch(statements.map((s) => db.prepare(s))).catch((err) => {
      ready.delete(db);
      throw err;
    });
    ready.set(db, p);
  }
  return p;
}
