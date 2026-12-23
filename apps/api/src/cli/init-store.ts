import 'dotenv/config';

import { count } from 'drizzle-orm';

import { organizations } from '../db/schema.js';
import { createDatabaseConnection } from '../infra/database.js';

// 单站初始化脚本：仅在 organizations 表为空时创建默认站点记录；管理员账号密码由环境变量托管
const databaseUrl = process.env.DATABASE_URL;
const siteName = process.env.SITE_NAME?.trim();

if (!databaseUrl) {
  throw new Error(
    'DATABASE_URL is required. Fill in DATABASE_URL in .env (see .env.example / README.md).',
  );
}
if (!siteName) {
  throw new Error(
    'SITE_NAME is required. Fill in SITE_NAME in .env (see .env.example / README.md).',
  );
}

const database = createDatabaseConnection(databaseUrl);

try {
  const [countRow] = await database.db
    .select({ total: count() })
    .from(organizations);
  if ((countRow?.total ?? 0) === 0) {
    await database.db.insert(organizations).values({ name: siteName });
  }
  console.log('Site initialized');
} finally {
  await database.close();
}
