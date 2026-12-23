import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

import cookie from '@fastify/cookie';
import { and, eq, gt, isNull } from 'drizzle-orm';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';

import {
  auditLogs,
  organizations,
  sessions,
} from '../db/schema.js';
import type { Database } from '../infra/database.js';
import { enforceRequestRate, resetRequestRate } from '../infra/request-rate-limit.js';
import { sendLocalizedError, type ApiMessageKey } from '../i18n/index.js';
import { isDatabaseErrorCode } from './validation-helpers.js';

export const ENV_ADMIN_ID = '00000000-0000-4000-8000-000000000001';
const SESSION_COOKIE_NAME = 'album_session';
const SESSION_DURATION_MS = 7 * 24 * 60 * 60 * 1000;

/** 解析受信任前端 Origin：禁止静默回退到 localhost 示例地址，未显式传入或配置 APP_ORIGIN 时立即快速失败。 */
export function requireTrustedAppOrigin(appOrigin?: string): string {
  const candidate = appOrigin?.trim() || process.env.APP_ORIGIN?.trim();
  if (!candidate) {
    throw new Error(
      'APP_ORIGIN must be explicitly provided when registering API routes',
    );
  }
  return candidate;
}

function resolveEnvAdminCredentials(options?: {
  adminEmail?: string;
  adminPassword?: string;
}) {
  const email = normalizeEmail(
    options?.adminEmail ?? process.env.ADMIN_EMAIL ?? '',
  );
  const password = options?.adminPassword ?? process.env.ADMIN_PASSWORD ?? '';
  const displayName = process.env.SITE_NAME?.trim() || 'Admin';
  return { email, password, displayName };
}

function verifyEnvSecret(input: string, expected: string): boolean {
  if (!expected) return false;
  const a = createHash('sha256').update(input).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}
const passwordSchema = z.string().min(12).max(200);
const phoneSchema = z.string().trim().min(7).max(32);
const loginSchema = z
  .object({
    email: z.email().optional(),
    phone: phoneSchema.optional(),
    password: passwordSchema,
    deviceId: z.uuid().optional(),
    deviceName: z.string().trim().min(1).max(80).optional(),
    platform: z.enum(['browser', 'electron', 'ios', 'unknown']).optional(),
  })
  .refine((value) => value.email !== undefined || value.phone !== undefined);
export const organizationRoles = [
  'owner',
  'admin',
  'editor',
  'sales',
  'warehouse',
  'finance',
  'viewer',
] as const;
export const approvalOperationSchema = z
  .object({
    approvalId: z.uuid().optional(),
  })
  .strict();

export type OrganizationRole = (typeof organizationRoles)[number];
export const permissions = [
  'organization.read',
  'organization.manage',
  'approval.create',
  'approval.review',
  'product.read',
  'product.write',
  'media.read',
  'media.write',
  'album.read',
  'album.write',
  'customer.read',
  'customer.write',
  'order.read',
  'order.write',
  'inventory.read',
  'inventory.write',
  'finance.read',
  'finance.write',
  'export.read',
  'export.write',
  'settings.write',
  'storage.read',
  'storage.restore',
  'storage.purge',
] as const;
export type Permission = (typeof permissions)[number];

const allPermissions = new Set<Permission>(permissions);
const rolePermissionSets: Record<OrganizationRole, ReadonlySet<Permission>> = {
  owner: allPermissions,
  admin: allPermissions,
  editor: new Set([
    'organization.read',
    'approval.create',
    'product.read',
    'product.write',
    'media.read',
    'media.write',
    'album.read',
    'album.write',
    'storage.read',
  ]),
  sales: new Set([
    'organization.read',
    'approval.create',
    'product.read',
    'product.write',
    'media.read',
    'album.read',
    'album.write',
    'customer.read',
    'customer.write',
    'storage.read',
    'order.read',
    'order.write',
    'export.read',
  ]),
  warehouse: new Set([
    'organization.read',
    'approval.create',
    'product.read',
    'media.read',
    'album.read',
    'order.read',
    'order.write',
    'inventory.read',
    'inventory.write',
    'storage.read',
  ]),
  finance: new Set([
    'organization.read',
    'approval.create',
    'product.read',
    'media.read',
    'album.read',
    'order.read',
    'finance.read',
    'finance.write',
    'export.read',
    'export.write',
    'storage.read',
  ]),
  viewer: new Set([
    'organization.read',
    'product.read',
    'media.read',
    'album.read',
    'customer.read',
    'order.read',
    'inventory.read',
    'finance.read',
    'export.read',
    'storage.read',
  ]),
};

export function roleCan(
  role: OrganizationRole | null | undefined,
  permission: Permission,
): boolean {
  return role ? rolePermissionSets[role].has(permission) : false;
}

export function permissionMatrix(): Record<OrganizationRole, Permission[]> {
  return Object.fromEntries(
    organizationRoles.map((role) => [
      role,
      [...rolePermissionSets[role]].sort(),
    ]),
  ) as Record<OrganizationRole, Permission[]>;
}

export interface AuthOptions {
  database: Database;
  cookieSecure: boolean;
  appOrigin: string;
}

export interface AuthenticatedAdmin {
  id: string;
  email: string;
  phone: string | null;
  displayName: string;
  sessionId: string;
  deviceId: string | null;
  organizationId: string | null;
  role: OrganizationRole | null;
}

interface SessionRecord {
  sessionId: string;
  email: string;
  phone: string | null;
  displayName: string;
  adminUserId: string;
  deviceId: string | null;
  organizationId: string | null;
  role: OrganizationRole | null;
}

function hashSessionToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function newSessionToken(): string {
  return randomBytes(32).toString('base64url');
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function normalizePhone(phone: string): string {
  const compact = phone.trim().replace(/[\s()-]/g, '');
  return /^\+?[1-9]\d{7,14}$/.test(compact)
    ? compact.startsWith('+')
      ? compact
      : `+${compact}`
    : '';
}

function sendError(
  reply: FastifyReply,
  code:
    | 'UNAUTHENTICATED'
    | 'FORBIDDEN'
    | 'VALIDATION_ERROR'
    | 'INTERNAL_ERROR'
    | 'NOT_FOUND'
    | 'CONFLICT'
    | 'ORGANIZATION_FROZEN',
  messageKey: ApiMessageKey,
  statusCode: number,
): void {
  sendLocalizedError(reply, { status: statusCode, code, messageKey });
}

function isUniqueConstraintError(error: unknown): boolean {
  return isDatabaseErrorCode(error, '23505');
}

function hasTrustedOrigin(request: FastifyRequest, appOrigin: string): boolean {
  const origin = request.headers.origin;
  if (origin === undefined) return true;
  const trusted = new Set(
    [appOrigin, ...(process.env.ALLOWED_ORIGINS ?? '').split(',')]
      .map((item) => item.trim())
      .filter(Boolean),
  );
  return trusted.has(origin);
}

export function assertTrustedOrigin(
  request: FastifyRequest,
  reply: FastifyReply,
  appOrigin: string,
): boolean {
  if (hasTrustedOrigin(request, appOrigin)) return true;
  sendError(reply, 'FORBIDDEN', 'api.auth.originNotAllowed', 403);
  return false;
}

async function findSession(
  request: FastifyRequest,
  database: Database,
): Promise<SessionRecord | null> {
  const token = request.cookies[SESSION_COOKIE_NAME];
  if (!token) return null;

  const envAdmin = resolveEnvAdminCredentials();
  const [record] = await database
    .select({
      sessionId: sessions.id,
      adminUserId: sessions.adminUserId,
      deviceId: sessions.id,
      organizationId: sessions.organizationId,
    })
    .from(sessions)
    .where(
      and(
        eq(sessions.tokenHash, hashSessionToken(token)),
        gt(sessions.expiresAt, new Date()),
        isNull(sessions.revokedAt),
      ),
    )
    .limit(1);

  if (!record) return null;

  const now = new Date();
  await database
    .update(sessions)
    .set({ lastSeenAt: now })
    .where(eq(sessions.id, record.sessionId));

  return {
    sessionId: record.sessionId,
    adminUserId: record.adminUserId,
    email: envAdmin.email,
    phone: null,
    displayName: envAdmin.displayName,
    deviceId: record.deviceId,
    organizationId: record.organizationId,
    role: 'owner',
  };
}

export async function requireAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database,
): Promise<AuthenticatedAdmin | null> {
  const admin = await findSession(request, database);
  if (!admin) {
    sendError(reply, 'UNAUTHENTICATED', 'api.auth.authenticationRequired', 401);
    return null;
  }
  return {
    id: admin.adminUserId,
    email: admin.email,
    phone: admin.phone,
    displayName: admin.displayName,
    sessionId: admin.sessionId,
    deviceId: admin.deviceId,
    organizationId: admin.organizationId,
    role: admin.role,
  };
}

export async function requirePermission(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database,
  permission: Permission,
): Promise<AuthenticatedAdmin | null> {
  const admin = await requireAdmin(request, reply, database);
  if (!admin) return null;
  if (!roleCan(admin.role, permission)) {
    sendError(reply, 'FORBIDDEN', 'api.auth.permissionDenied', 403);
    return null;
  }
  if (!admin.organizationId) {
    sendError(reply, 'FORBIDDEN', 'api.auth.organizationRequired', 403);
    return null;
  }
  return admin;
}

/** 校验当前登录者具备指定权限且为店铺管理员（owner / admin）。 */
export async function requireAlbumAdmin(
  request: FastifyRequest,
  reply: FastifyReply,
  database: Database,
  permission: Permission,
  deniedMessageKey: ApiMessageKey,
): Promise<AuthenticatedAdmin | null> {
  const admin = await requirePermission(request, reply, database, permission);
  if (!admin) return null;
  if (admin.role !== 'owner' && admin.role !== 'admin') {
    sendError(reply, 'FORBIDDEN', deniedMessageKey, 403);
    return null;
  }
  return admin;
}

const approvalTargetTypes = {
  'album.publish': 'album',
  'album.archive': 'album',
  'album.draft': 'album',
  'album.restore': 'album',
  'album.delete': 'album',
  'media.delete': 'media',
} as const;

export async function requireApprovedOperation(
  reply: FastifyReply,
  _database: Database,
  admin: AuthenticatedAdmin,
  action: keyof typeof approvalTargetTypes,
  targetType: (typeof approvalTargetTypes)[keyof typeof approvalTargetTypes],
  _targetId: string,
  _approvalId: string | undefined,
): Promise<boolean> {
  if (approvalTargetTypes[action] !== targetType) {
    sendError(
      reply,
      'VALIDATION_ERROR',
      'api.auth.approvalTargetMismatch',
      400,
    );
    return false;
  }
  if (admin.role === 'owner' || admin.role === 'admin') {
    void _targetId;
    void _approvalId;
    return true;
  }
  sendError(reply, 'FORBIDDEN', 'api.auth.ownerOrAdminRequired', 403);
  return false;
}

function setSessionCookie(
  reply: FastifyReply,
  token: string,
  cookieSecure: boolean,
): void {
  reply.setCookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: 'lax',
    path: '/',
    maxAge: SESSION_DURATION_MS / 1000,
  });
}

function parseLoginDevice(
  request: FastifyRequest,
  parsed: z.infer<typeof loginSchema>,
): {
  id: string | undefined;
  name: string;
  platform: 'browser' | 'unknown';
  userAgentHint: string | undefined;
} {
  return {
    id: parsed.deviceId,
    name: parsed.deviceName ?? 'Current device',
    platform: parsed.platform === 'browser' ? 'browser' : 'unknown',
    userAgentHint: request.headers['user-agent']?.slice(0, 120),
  };
}

export function registerAuthRoutes(
  app: FastifyInstance,
  options: AuthOptions,
): void {
  app.register(cookie);

  app.post('/api/v1/admin/auth/login', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(reply, 'VALIDATION_ERROR', 'api.auth.invalidLoginRequest', 400);
      return;
    }
    if (parsed.data.platform === 'electron' || parsed.data.platform === 'ios') {
      sendError(
        reply,
        'FORBIDDEN',
        'api.auth.singleStoreBrowserOnly',
        403,
      );
      return;
    }

    const email = parsed.data.email
      ? normalizeEmail(parsed.data.email)
      : undefined;
    const phone = parsed.data.phone
      ? normalizePhone(parsed.data.phone)
      : undefined;
    if (!email && !phone) {
      sendError(
        reply,
        'VALIDATION_ERROR',
        'api.auth.validEmailOrPhoneRequired',
        400,
      );
      return;
    }
    const loginIdentity = email ?? phone;
    if (
      !enforceRequestRate(
        request,
        reply,
        'admin-login',
        5,
        60_000,
        loginIdentity,
      )
    ) {
      return;
    }

    const envAdmin = resolveEnvAdminCredentials();
    if (!envAdmin.email || !envAdmin.password) {
      sendError(
        reply,
        'INTERNAL_ERROR',
        'api.auth.credentialsNotConfigured',
        503,
      );
      return;
    }

    const passwordMatches =
      email === envAdmin.email &&
      verifyEnvSecret(parsed.data.password, envAdmin.password);
    if (!passwordMatches) {
      sendError(reply, 'UNAUTHENTICATED', 'api.auth.invalidCredentials', 401);
      return;
    }

    const now = new Date();
    const deviceInput = parseLoginDevice(request, parsed.data);
    const token = newSessionToken();
    const sessionData = await options.database.transaction(
      async (transaction) => {
        const [existingOrg] = await transaction
          .select({ id: organizations.id })
          .from(organizations)
          .limit(1);
        let organizationId = existingOrg?.id;
        const role = 'owner' as const;
        if (!organizationId) {
          const [organization] = await transaction
            .insert(organizations)
            .values({ name: envAdmin.displayName })
            .returning({ id: organizations.id });
          if (!organization) throw new Error('Organization creation failed');
          organizationId = organization.id;
        }

        const [session] = await transaction
          .insert(sessions)
          .values({
            tokenHash: hashSessionToken(token),
            adminUserId: ENV_ADMIN_ID,
            organizationId,
            deviceName: deviceInput.name,
            platform: deviceInput.platform,
            expiresAt: new Date(now.getTime() + SESSION_DURATION_MS),
            userAgentHint: deviceInput.userAgentHint,
          })
          .returning({ id: sessions.id });
        if (!session) throw new Error('Session creation failed');

        await transaction.insert(auditLogs).values({
          organizationId,
          adminUserId: ENV_ADMIN_ID,
          action: 'admin.login',
          targetType: 'admin_user',
          targetId: ENV_ADMIN_ID,
          summary: { deviceId: session.id, organizationId },
        });
        return { deviceId: session.id, organizationId, role };
      },
    );

    resetRequestRate(request, 'admin-login', loginIdentity);
    setSessionCookie(reply, token, options.cookieSecure);
    reply.send({
      data: {
        id: ENV_ADMIN_ID,
        email: envAdmin.email,
        phone: null,
        displayName: envAdmin.displayName,
        deviceId: sessionData.deviceId,
        organizationId: sessionData.organizationId,
        role: sessionData.role,
      },
    });
  });

  app.post('/api/v1/admin/auth/refresh', async (request, reply) => {
    if (!assertTrustedOrigin(request, reply, options.appOrigin)) return;
    const admin = await requireAdmin(request, reply, options.database);
    if (!admin) return;
    const token = request.cookies[SESSION_COOKIE_NAME];
    if (!token) {
      sendError(reply, 'UNAUTHENTICATED', 'api.auth.authenticationRequired', 401);
      return;
    }
    const nextToken = newSessionToken();
    const [updated] = await options.database
      .update(sessions)
      .set({
        tokenHash: hashSessionToken(nextToken),
        expiresAt: new Date(Date.now() + SESSION_DURATION_MS),
        lastSeenAt: new Date(),
      })
      .where(
        and(
          eq(sessions.id, admin.sessionId),
          eq(sessions.tokenHash, hashSessionToken(token)),
        ),
      )
      .returning({ id: sessions.id });
    if (!updated) {
      sendError(reply, 'UNAUTHENTICATED', 'api.auth.sessionInvalid', 401);
      return;
    }
    setSessionCookie(reply, nextToken, options.cookieSecure);
    reply.send({ data: { ok: true, sessionId: admin.sessionId } });
  });

  app.get('/api/v1/admin/auth/me', async (request, reply) => {
    const admin = await requireAdmin(request, reply, options.database);
    if (!admin) return;
    reply.send({
      data: {
        id: admin.id,
        email: admin.email,
        phone: admin.phone,
        displayName: admin.displayName,
        deviceId: admin.deviceId,
        organizationId: admin.organizationId,
        role: admin.role,
      },
    });
  });
}

export {
  hashSessionToken,
  isUniqueConstraintError,
  normalizeEmail,
  normalizePhone,
  passwordSchema,
};
