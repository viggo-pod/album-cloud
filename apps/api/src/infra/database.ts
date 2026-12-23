import { drizzle, type PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import postgres, { type Sql } from 'postgres';

import * as schema from '../db/schema.js';

export type Database = PostgresJsDatabase<typeof schema>;

export interface DatabaseConnection {
  close: () => Promise<void>;
  db: Database;
  isReady: () => Promise<boolean>;
}

export function createDatabaseConnection(
  databaseUrl: string,
): DatabaseConnection {
  const sql: Sql = postgres(databaseUrl, {
    connect_timeout: 2,
    idle_timeout: 10,
    max: 10,
  });

  return {
    close: async () => sql.end(),
    db: drizzle(sql, { schema }),
    isReady: async () => {
      await sql`select 1`;
      return true;
    },
  };
}
