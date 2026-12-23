import { appPaths } from '@album-cloud/contracts';
import { publicApiGateway } from './public-api-gateway.js';

export type ShareShortTargetType = 'album' | 'folder';

/**
 * 调用后端分享短链服务签发统一 /to?code=<code> 链接。
 */
export async function createPublicShortLink(
  targetType: ShareShortTargetType,
  targetKey: string,
  fallbackPath: string,
): Promise<{ path: string; url: string }> {
  const origin = typeof window !== 'undefined' ? window.location.origin : '';
  try {
    const res = await publicApiGateway.createShortLink({
      targetType,
      targetKey,
    });
    const shortPath = res.shortPath || appPaths.shortLink(res.code);
    return {
      path: shortPath,
      url: `${origin}${shortPath}`,
    };
  } catch {
    return {
      path: fallbackPath,
      url: `${origin}${fallbackPath}`,
    };
  }
}
