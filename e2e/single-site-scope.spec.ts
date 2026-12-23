import { expect, test } from '@playwright/test';

import { e2eAdminEmail, e2eAdminPassword } from './fixtures.js';

test.describe('single-store Web scope', () => {
  test('rejects native platform login requests', async ({ request, baseURL }) => {
    const response = await request.post('/api/v1/admin/auth/login', {
      data: {
        email: e2eAdminEmail,
        password: e2eAdminPassword,
        platform: 'ios',
      },
      headers: { origin: baseURL ?? 'http://127.0.0.1:18085' },
    });
    expect(response.status()).toBe(403);
  });
});
