import { describe, expect, it } from 'vitest';

import { albumPatchSchema } from './albums.js';

describe('partial update schemas', () => {
  it('does not apply create defaults to album patches', () => {
    expect(albumPatchSchema.parse({ allowDownload: true })).toEqual({
      allowDownload: true,
    });
  });

  it('accepts v2 album visibility values and rejects retired password_later', () => {
    expect(albumPatchSchema.parse({ visibility: 'private' })).toEqual({
      visibility: 'private',
    });
    expect(albumPatchSchema.parse({ visibility: 'hidden' })).toEqual({
      visibility: 'hidden',
    });
    expect(
      albumPatchSchema.safeParse({ visibility: 'password_later' }).success,
    ).toBe(false);
    expect(
      albumPatchSchema.safeParse({ allowComments: true }).success,
    ).toBe(false);
  });
});
