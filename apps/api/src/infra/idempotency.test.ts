import { beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import {
  clearMemoryIdempotencyStoreForTests,
  executeIdempotentMutation,
} from './idempotency.js';

describe('idempotency helper', () => {
  beforeEach(() => {
    clearMemoryIdempotencyStoreForTests();
  });

  it('replays identical payload and rejects conflicting payload with 409', async () => {
    const app = buildApp();
    let count = 0;

    app.post('/__test/idempotent', async (request, reply) => {
      await executeIdempotentMutation({
        request,
        reply,
        scope: 'test.create',
        payload: request.body,
        run: async () => {
          count += 1;
          return {
            statusCode: 201,
            body: { data: { seq: count, payload: request.body } },
          };
        },
      });
    });

    const first = await app.inject({
      method: 'POST',
      url: '/__test/idempotent',
      headers: { 'x-idempotency-key': 'idem-key-123456' },
      payload: { a: 1, b: 2 },
    });
    expect(first.statusCode).toBe(201);
    expect(first.headers['x-idempotent-replay']).toBeUndefined();
    expect(count).toBe(1);

    const replay = await app.inject({
      method: 'POST',
      url: '/__test/idempotent',
      headers: { 'x-idempotency-key': 'idem-key-123456' },
      payload: { b: 2, a: 1 },
    });
    expect(replay.statusCode).toBe(201);
    expect(replay.headers['x-idempotent-replay']).toBe('true');
    expect(replay.json()).toEqual(first.json());
    expect(count).toBe(1);

    const conflict = await app.inject({
      method: 'POST',
      url: '/__test/idempotent',
      headers: { 'x-idempotency-key': 'idem-key-123456' },
      payload: { a: 99 },
    });
    expect(conflict.statusCode).toBe(409);

    await app.close();
  });
});
