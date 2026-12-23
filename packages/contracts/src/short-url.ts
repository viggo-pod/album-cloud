// 微信 H5 防风控短链与 Base62 编码工具

const BASE62_ALPHABET =
  '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

// 严格 6 位数字+大小写字母用户 ID 校验
export const SHORT_USER_ID_REGEX = /^[0-9a-zA-Z]{6}$/;

// 严格 1-12 位纯字母数字短码校验（禁止 base64、中文、下划线与特殊符号）
export const SHORT_CODE_REGEX = /^[0-9a-zA-Z]{1,12}$/;

// 生成指定长度的 Base62 短码（默认 6 位）
export function generateShortCode(length = 6): string {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  let out = '';
  for (let i = 0; i < length; i++) {
    out += BASE62_ALPHABET[bytes[i]! % BASE62_ALPHABET.length];
  }
  return out;
}

// 将任意字符串清洗为纯 Base62 短码（移除中文、符号与空白；为空时返回随机 6 位短码）
export function toSafeBase62Slug(raw: string, fallbackLength = 6): string {
  const cleaned = raw.replace(/[^0-9a-zA-Z]/g, '').slice(0, 12);
  return cleaned.length >= 1 ? cleaned : generateShortCode(fallbackLength);
}

// 校验 URL 是否符合微信 H5 防风控规范（无中文、无 base64、无特殊字符；支持语义化 kebab-case 路径与动态短码）
export function isSafeWechatH5Path(pathOrUrl: string): boolean {
  const raw = pathOrUrl.trim();
  if (!raw || raw.includes('#')) return false;
  // 禁止非 ASCII 字符、百分号编码及常见 base64/特殊字符
  if (/[^\x20-\x7E]/.test(raw) || /[%_+=$\\]/.test(raw)) return false;
  const pathname = raw.split('?')[0] ?? '';
  if (!pathname.startsWith('/')) return false;
  const segments = pathname.split('/').filter(Boolean);
  for (const seg of segments) {
    if (!/^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,30}[a-zA-Z0-9])?$/.test(seg) || seg.includes('--')) {
      return false;
    }
  }
  return true;
}

// 严格 6 位数字+大小写字母商家入口校验
export const ADMIN_ENTRY_CODE_REGEX = /^[0-9a-zA-Z]{6}$/;

export function normalizeAdminEntrySegment(raw?: string | null): string {
  const cleaned = raw?.trim().replace(/^\/+|\/+$/g, '');
  return cleaned && ADMIN_ENTRY_CODE_REGEX.test(cleaned) ? cleaned : 'admin';
}

export function resolveAdminEntrySegment(): string {
  const globalObj = globalThis as {
    __AC_ADMIN_ENTRY_CODE__?: string;
    process?: { env?: Record<string, string | undefined> };
  };
  const fromGlobal = globalObj.__AC_ADMIN_ENTRY_CODE__;
  const fromVite = (
    import.meta as { env?: Record<string, string | undefined> }
  ).env?.VITE_ADMIN_ENTRY_CODE;
  const fromProcess =
    globalObj.process?.env?.ADMIN_ENTRY_CODE ??
    globalObj.process?.env?.VITE_ADMIN_ENTRY_CODE;
  return normalizeAdminEntrySegment(fromGlobal ?? fromVite ?? fromProcess);
}

export const ADMIN_ENTRY_SEGMENT = resolveAdminEntrySegment();
export const ADMIN_BASE_PATH = `/${ADMIN_ENTRY_SEGMENT}`;

export function isAdminPathname(
  pathname: string,
  adminBase: string = APP_ROUTES.adminHome,
): boolean {
  return pathname === adminBase || pathname.startsWith(`${adminBase}/`);
}

// 全量前端路由表：固定功能页与内部详情页采用语义化规范 URL，对外分享统一收敛至固定短链 /to?code=<base62短码>
export const APP_ROUTES = {
  // 访客端公开入口（Album Cloud 极简云相册）
  home: '/',
  favorites: '/favorites',
  history: '/history',
  shortLinkPattern: '/to',
  folderPattern: '/folders/:slug',
  albumPattern: '/albums/:slug',
  photoPattern: '/albums/:slug/photo/:mediaId',
  sharePattern: '/shares/:id',
  settings: '/settings',
  privacy: '/privacy-policy',
  terms: '/terms-of-service',

  // 管理端入口（默认 /admin，部署时注入 6 位 Base62 随机入口 /<code6>）
  adminHome: ADMIN_BASE_PATH,
  adminMe: `${ADMIN_BASE_PATH}/me`,
  adminFolders: `${ADMIN_BASE_PATH}/folders`,
  adminFolderDetailPattern: `${ADMIN_BASE_PATH}/folders/:id`,
  adminLogin: `${ADMIN_BASE_PATH}/login`,
  adminMedia: `${ADMIN_BASE_PATH}/media`,
  adminRecycleBin: `${ADMIN_BASE_PATH}/recycle-bin`,
  adminAlbums: `${ADMIN_BASE_PATH}/albums`,
  adminAlbumEditPattern: `${ADMIN_BASE_PATH}/albums/:id`,
  adminSettings: `${ADMIN_BASE_PATH}/settings`,
} as const;

// 生成规范路径的辅助函数
export const appPaths = {
  home: () => APP_ROUTES.home,
  favorites: () => APP_ROUTES.favorites,
  history: () => APP_ROUTES.history,
  shortLink: (code: string) => `/to?code=${encodeURIComponent(code)}`,
  folder: (slug: string) => `/folders/${encodeURIComponent(slug)}`,
  album: (id: string) => `/albums/${encodeURIComponent(id)}`,
  photo: (albumSlug: string, mediaId: string) =>
    `/albums/${encodeURIComponent(albumSlug)}/photo/${encodeURIComponent(mediaId)}`,
  share: (id: string) => `/shares/${encodeURIComponent(id)}`,
  settings: () => APP_ROUTES.settings,
  privacy: () => APP_ROUTES.privacy,
  terms: () => APP_ROUTES.terms,
  adminHome: () => APP_ROUTES.adminHome,
  adminMe: () => APP_ROUTES.adminMe,
  adminFolder: (id: string) =>
    `${APP_ROUTES.adminFolders}/${encodeURIComponent(id)}`,
  adminLogin: () => APP_ROUTES.adminLogin,
  adminMedia: () => APP_ROUTES.adminMedia,
  adminRecycleBin: () => APP_ROUTES.adminRecycleBin,
  adminAlbums: () => APP_ROUTES.adminAlbums,
  adminAlbumEdit: (id: string) =>
    `${APP_ROUTES.adminAlbums}/${encodeURIComponent(id)}`,
  adminSettings: () => APP_ROUTES.adminSettings,
} as const;

export const SHARE_ENTRY_QUERY_KEY = 'entry';
export const SHARE_ENTRY_QUERY_VALUE = 'share';

export function withShareEntry(path: string): string {
  const [base = '', hash] = path.split('#');
  const [pathname = '', search = ''] = base.split('?');
  const params = new URLSearchParams(search);
  params.set(SHARE_ENTRY_QUERY_KEY, SHARE_ENTRY_QUERY_VALUE);
  const qs = params.toString();
  const next = qs ? `${pathname}?${qs}` : pathname;
  return hash ? `${next}#${hash}` : next;
}

export function hasShareEntry(search: string): boolean {
  return (
    new URLSearchParams(search).get(SHARE_ENTRY_QUERY_KEY) ===
    SHARE_ENTRY_QUERY_VALUE
  );
}
