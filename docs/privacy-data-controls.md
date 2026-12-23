# 单站隐私与数据控制（v1.0.0）

当前实现覆盖 `album-cloud` 单站纯云相册 Web 应用，不建立客户档案、访客账号体系或员工 CRM。

## 数据导出

管理员登录后可访问 `GET /api/v1/admin/privacy/export`（导出格式 `schemaVersion: 1`），导出当前单站配置、素材元数据、相册与文件夹结构、回收站摘要及脱敏后的审计事件。导出结果不包含密码哈希、会话令牌、Cookie、原始 IP 或 User-Agent；审计摘要中的同类字段统一替换为 `[REDACTED]`。

## 安全与回收边界

- 管理员认证由环境变量 `ADMIN_EMAIL` / `ADMIN_PASSWORD` 与 `ADMIN_ENTRY_CODE` 托管，使用 HttpOnly 会话 Cookie、可信 Origin 校验（`APP_ORIGIN` / `ALLOWED_ORIGINS`）和脱敏日志。
- 媒体与相册删除统一经由回收站（`recycle_bin_items`）与保留期保护，永久清理需二次确认并记录审计事件。
- 浏览器端仅请求用户主动选择文件所需的文件选择器权限，不请求相机、麦克风或定位权限；生产部署必须通过 TLS 暴露 API。
