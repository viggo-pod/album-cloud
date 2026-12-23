import { describe, expect, it } from 'vitest';

import {
  isUniqueConstraintError,
  normalizePhone,
  organizationRoles,
  permissionMatrix,
  requireTrustedAppOrigin,
  roleCan,
} from './auth.js';

describe('admin auth helper contracts', () => {
  it('normalizes international phone numbers for login', () => {
    expect(normalizePhone(' 614 0000 0000 ')).toBe('+61400000000');
    expect(normalizePhone('001234')).toBe('');
  });

  it('recognizes nested PostgreSQL unique constraint errors', () => {
    const error = Object.assign(new Error('duplicate'), {
      cause: { code: '23505' },
    });

    expect(isUniqueConstraintError(error)).toBe(true);
    expect(isUniqueConstraintError(new Error('other'))).toBe(false);
  });

  it('requires explicit trusted app origin instead of falling back to localhost', () => {
    const previous = process.env.APP_ORIGIN;
    delete process.env.APP_ORIGIN;
    try {
      expect(() => requireTrustedAppOrigin()).toThrow(
        'APP_ORIGIN must be explicitly provided',
      );
      expect(requireTrustedAppOrigin('https://album.example.com')).toBe(
        'https://album.example.com',
      );
    } finally {
      if (previous !== undefined) {
        process.env.APP_ORIGIN = previous;
      } else {
        delete process.env.APP_ORIGIN;
      }
    }
  });
});

describe('organization permission contracts', () => {
  it('keeps future domain writes denied unless a role explicitly grants them', () => {
    const matrix = permissionMatrix();

    expect(matrix.owner).toContain('finance.write');
    expect(matrix.viewer).not.toContain('finance.write');
    expect(roleCan('viewer', 'customer.read')).toBe(true);
    expect(roleCan('viewer', 'customer.write')).toBe(false);
    expect(roleCan('editor', 'product.write')).toBe(true);
    expect(roleCan('editor', 'order.write')).toBe(false);
    expect(roleCan('warehouse', 'inventory.write')).toBe(true);
    expect(roleCan('finance', 'export.write')).toBe(true);
  });

  it('keeps the complete role write matrix explicit', () => {
    const matrix = permissionMatrix();
    const expectedWrites: Record<
      (typeof organizationRoles)[number],
      readonly string[]
    > = {
      owner: [
        'approval.create',
        'approval.review',
        'album.write',
        'customer.write',
        'export.write',
        'finance.write',
        'inventory.write',
        'media.write',
        'order.write',
        'organization.manage',
        'product.write',
        'settings.write',
      ],
      admin: [
        'approval.create',
        'approval.review',
        'album.write',
        'customer.write',
        'export.write',
        'finance.write',
        'inventory.write',
        'media.write',
        'order.write',
        'organization.manage',
        'product.write',
        'settings.write',
      ],
      editor: [
        'album.write',
        'approval.create',
        'media.write',
        'product.write',
      ],
      sales: [
        'album.write',
        'approval.create',
        'customer.write',
        'order.write',
        'product.write',
      ],
      warehouse: ['approval.create', 'inventory.write', 'order.write'],
      finance: ['approval.create', 'export.write', 'finance.write'],
      viewer: [],
    } as const;

    for (const role of organizationRoles) {
      expect(
        matrix[role].filter(
          (permission) =>
            permission.endsWith('.write') ||
            permission.includes('.manage') ||
            permission.startsWith('approval.'),
        ),
      ).toEqual(expect.arrayContaining([...expectedWrites[role]]));
      expect(expectedWrites[role]).toHaveLength(
        matrix[role].filter(
          (permission) =>
            permission.endsWith('.write') ||
            permission.includes('.manage') ||
            permission.startsWith('approval.'),
        ).length,
      );
    }
  });
});
