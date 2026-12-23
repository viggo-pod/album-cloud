import { describe, expect, it } from 'vitest';

import { getApplicationName } from './application.js';

describe('getApplicationName', () => {
  it('returns the product name', () => {
    expect(getApplicationName()).toBe('Album Cloud');
  });
});
