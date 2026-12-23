import 'dotenv/config';

import { migrate } from 'drizzle-orm/postgres-js/migrator';

import { createDatabaseConnection } from '../infra/database.js';

const databaseUrl = process.env.DATABASE_URL;
if (!databaseUrl) {
  throw new Error('DATABASE_URL is required');
}

const database = createDatabaseConnection(databaseUrl);

try {
  await migrate(database.db, {
    migrationsFolder: new URL('./migrations', import.meta.url).pathname,
  });
  console.log('Database migrations applied');
} finally {
  await database.close();
}
