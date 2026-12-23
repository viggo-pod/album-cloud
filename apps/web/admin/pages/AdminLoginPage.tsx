import { useEffect, useState } from "react";
import type { FormEvent } from "react";
import { Button } from "@/components/ui/button.js";
import { Card } from "@/components/ui/card.js";
import { Input } from "@/components/ui/input.js";
import { PasswordInput } from "@/components/password-input.js";
import { useNavigate } from "react-router-dom";
import { adminApiGateway } from "@/lib/admin-api-gateway.js";
import { SELLER_SESSION_REFRESH_NAME } from "@/lib/input-helpers.js";
import {
  readRoleItem,
  removeRoleItem,
  writeRoleItem,
} from "@/lib/role-storage.js";
import { APP_ROUTES } from "@album-cloud/contracts";
import { useI18n, useSellerSession } from "@/design-system.js";
import styles from "../features/admin.module.css";
import { DEVICE_ID_STORAGE_NAME, isDeviceId, getDeviceId, persistDeviceId } from "./shared.js";

const REMEMBER_DEVICE_NAME = "remember-device";
const REMEMBERED_IDENTIFIER_NAME = "remembered-identifier";

function readRememberDeviceFlag(): boolean {
  return readRoleItem(REMEMBER_DEVICE_NAME, { role: "admin" }) !== "0";
}

function readRememberedIdentifier(): string {
  if (readRoleItem(REMEMBER_DEVICE_NAME, { role: "admin" }) === "0") {
    return "";
  }
  return readRoleItem(REMEMBERED_IDENTIFIER_NAME, { role: "admin" }) ?? "";
}

function hasSavedDeviceCredentials(): boolean {
  return (
    readRoleItem(REMEMBER_DEVICE_NAME, { role: "admin" }) === "1" &&
    Boolean(
      readRoleItem(REMEMBERED_IDENTIFIER_NAME, { role: "admin" }) ||
        readRoleItem(DEVICE_ID_STORAGE_NAME, { role: "admin" }),
    )
  );
}

export function AdminLoginPage() {
  const { t } = useI18n();
  const { seller, refreshSeller } = useSellerSession();
  const navigate = useNavigate();
  const [identifier, setIdentifier] = useState(readRememberedIdentifier);
  const [password, setPassword] = useState("");
  const [rememberDevice, setRememberDevice] = useState(readRememberDeviceFlag);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // 已保存本设备登录凭证且本地缓存未被清除时，访问登录页自动校验会话并直达后台主页
  useEffect(() => {
    if (!hasSavedDeviceCredentials()) return;
    if (seller) {
      navigate(APP_ROUTES.adminHome, { replace: true });
      return;
    }
    let active = true;
    void refreshSeller().then((user) => {
      if (active && user) {
        navigate(APP_ROUTES.adminHome, { replace: true });
      }
    });
    return () => {
      active = false;
    };
  }, [navigate, refreshSeller, seller]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const trimmedIdentifier = identifier.trim();
      const credentials = trimmedIdentifier.includes("@")
        ? { email: trimmedIdentifier }
        : { phone: trimmedIdentifier };
      const loginData = await adminApiGateway.login<{ deviceId?: string }>({
        ...credentials,
        password,
        deviceId: await getDeviceId({ persist: rememberDevice }),
        platform: "browser",
        deviceName: "browser client",
      });
      const returnedDeviceId = loginData.deviceId ?? null;
      if (rememberDevice) {
        if (isDeviceId(returnedDeviceId)) {
          await persistDeviceId(returnedDeviceId);
        }
        writeRoleItem(REMEMBER_DEVICE_NAME, "1", { role: "admin" });
        writeRoleItem(REMEMBERED_IDENTIFIER_NAME, trimmedIdentifier, {
          role: "admin",
        });
      } else {
        writeRoleItem(REMEMBER_DEVICE_NAME, "0", { role: "admin" });
        removeRoleItem(REMEMBERED_IDENTIFIER_NAME, { role: "admin" });
        removeRoleItem(DEVICE_ID_STORAGE_NAME, { role: "admin" });
      }
      // 登录成功后同步写入最近续期时间戳并刷新全局商家会话，避免立即触发二次轮换
      writeRoleItem(SELLER_SESSION_REFRESH_NAME, String(Date.now()), {
        role: "admin",
      });
      await refreshSeller();
      navigate(APP_ROUTES.adminHome, { replace: true });
    } catch (loginError) {
      setError(
        loginError instanceof Error
          ? loginError.message
          : t("admin.login.failed"),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className={`${styles.mobilePage} ${styles.loginPage}`}>
      <Card className="mx-auto flex w-full max-w-[400px] flex-col gap-5 p-6 shadow-[var(--ac-card-shadow)]">
        <div className="flex flex-col items-center gap-2.5 text-center">
          <div aria-hidden="true" className="flex size-12 items-center justify-center rounded-[var(--ac-panel-radius)] border border-border bg-muted/60">
            <svg className="size-7" fill="none" viewBox="0 0 48 48">
              <path className="text-foreground" d="M10 35 19.5 17 29 35H10Z" fill="currentColor" />
              <path
                className="text-muted-foreground"
                d="M21 35 28.5 21 38 35H21Z"
                fill="currentColor"
                fillOpacity="0.9"
              />
            </svg>
          </div>
          <h1 className="text-base font-semibold tracking-tight text-foreground">
            {t("admin.login.signIn")}
          </h1>
        </div>

        <form className="flex flex-col gap-3.5" onSubmit={submit}>
          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("admin.login.identifierLabel")}</span>
            <Input
              autoComplete="username"
              placeholder={t("admin.login.identifierPlaceholder")}
              required
              type="text"
              value={identifier}
              onChange={(event) => setIdentifier(event.target.value)}
            />
          </label>
          <label className="flex flex-col gap-1.5 text-xs font-medium text-muted-foreground">
            <span>{t("admin.login.passwordLabel")}</span>
            <PasswordInput
              autoComplete="current-password"
              hideLabel={t("admin.login.hidePassword")}
              minLength={12}
              placeholder={t("admin.login.passwordPlaceholder")}
              required
              showLabel={t("admin.login.showPassword")}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          </label>
          <label className="flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
            <input
              checked={rememberDevice}
              className="size-4 rounded border border-input accent-primary"
              type="checkbox"
              onChange={(event) => setRememberDevice(event.target.checked)}
            />
            <span>{t("admin.login.rememberDevice")}</span>
          </label>
          {error ? (
            <p className="rounded-[var(--ac-panel-radius)] border border-destructive/30 bg-destructive/5 px-3 py-2 text-xs font-medium text-destructive" role="alert">
              {error}
            </p>
          ) : null}
          <Button
            className="mt-1 w-full"
            disabled={submitting}
            size="lg"
            type="submit"
          >
            {submitting ? t("admin.login.working") : t("admin.login.signIn")}
          </Button>
        </form>

      </Card>
    </main>
  );
}
export default AdminLoginPage;
