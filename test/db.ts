import { openDb, type Db } from '../server/db/db.ts';
import { migrate } from '../server/db/migrations.ts';

/** A migrated in-memory database for tests. */
export function openTestDb(): Db {
  const db = openDb(':memory:');
  migrate(db, null);
  return db;
}
