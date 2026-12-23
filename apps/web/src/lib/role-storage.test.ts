import { afterEach, describe, expect, it, vi } from 'vitest';
import { APP_ROUTES } from '@album-cloud/contracts';

import {
  clearRoleStorage,
  readRoleItem,
  removeRoleItem,
  resolveStorageRole,
  roleStorageKey,
  subscribeRoleItem,
  writeRoleItem,
} from './role-storage.js';

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (key: string) => map.get(key) ?? null,
    key: (index: number) => [...map.keys()][index] ?? null,
    removeItem: (key: string) => {
      map.delete(key);
    },
    setItem: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

describe('role-storage (user vs admin localStorage/sessionStorage isolation)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('resolves role from pathname using admin entry prefix', () => {
    expect(resolveStorageRole('/')).toBe('user');
    expect(resolveStorageRole('/feed')).toBe('user');
    expect(resolveStorageRole(APP_ROUTES.adminHome)).toBe('admin');
    expect(resolveStorageRole(APP_ROUTES.adminLogin)).toBe('admin');
    expect(resolveStorageRole(`${APP_ROUTES.adminHome}/settings`)).toBe('admin');
  });

  it('isolates user and admin keys and clears only user namespace on delete', () => {
    const localStorage = createMemoryStorage();
    const sessionStorage = createMemoryStorage();
    vi.stubGlobal('window', {
      location: { pathname: '/' },
      localStorage,
      sessionStorage,
    });

    writeRoleItem('share-template-prefs', '{"sharePosterTemplate":"poster_classic_card"}', {
      role: 'user',
    });
    writeRoleItem('share-template-prefs', '{"sharePosterTemplate":"poster_dark_luxury"}', {
      role: 'admin',
    });
    writeRoleItem('device-id', 'dev-uuid-123', { role: 'admin' });
    writeRoleItem('seller-profile', '{"id":"seller-1"}', {
      role: 'admin',
      area: 'session',
    });
    writeRoleItem('temp', '1', { role: 'user', area: 'session' });

    expect(readRoleItem('share-template-prefs', { role: 'user' })).toContain(
      'poster_classic_card',
    );
    expect(readRoleItem('share-template-prefs', { role: 'admin' })).toContain(
      'poster_dark_luxury',
    );

    // 删除用户身份时只清理 ac:user:*，商家端 localStorage 与 sessionStorage 必须完好无损
    clearRoleStorage('user');

    expect(readRoleItem('share-template-prefs', { role: 'user' })).toBeNull();
    expect(readRoleItem('temp', { role: 'user', area: 'session' })).toBeNull();
    expect(readRoleItem('share-template-prefs', { role: 'admin' })).toContain(
      'poster_dark_luxury',
    );
    expect(readRoleItem('device-id', { role: 'admin' })).toBe('dev-uuid-123');
    expect(
      readRoleItem('seller-profile', { role: 'admin', area: 'session' }),
    ).toBe('{"id":"seller-1"}');

    removeRoleItem('device-id', { role: 'admin' });
    expect(readRoleItem('device-id', { role: 'admin' })).toBeNull();
  });

  it('subscribes only to storage events for the matching role key', () => {
    const listeners = new Map<string, Set<(event: StorageEvent) => void>>();
    vi.stubGlobal('window', {
      location: { pathname: '/' },
      addEventListener: (type: string, fn: (event: StorageEvent) => void) => {
        if (!listeners.has(type)) listeners.set(type, new Set());
        listeners.get(type)!.add(fn);
      },
      removeEventListener: (type: string, fn: (event: StorageEvent) => void) => {
        listeners.get(type)?.delete(fn);
      },
    });

    const onUserUpdate = vi.fn();
    const unsubscribe = subscribeRoleItem('theme-colors', onUserUpdate, 'user');
    const dispatchStorage = (key: string | null) => {
      for (const fn of listeners.get('storage') ?? []) {
        fn({ key } as StorageEvent);
      }
    };

    dispatchStorage(roleStorageKey('theme-colors', 'admin'));
    expect(onUserUpdate).not.toHaveBeenCalled();

    dispatchStorage(roleStorageKey('theme-colors', 'user'));
    expect(onUserUpdate).toHaveBeenCalledTimes(1);

    dispatchStorage(null);
    expect(onUserUpdate).toHaveBeenCalledTimes(2);

    unsubscribe();
    dispatchStorage(roleStorageKey('theme-colors', 'user'));
    expect(onUserUpdate).toHaveBeenCalledTimes(2);
  });
});
