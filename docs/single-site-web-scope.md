# Single-Site Web Scope (`v1.0.0`)

当前 `v1.0.0` 交付单站自部署纯云相册 Web 独立站，包含：

- 单一管理员身份（环境变量托管）与移动端/桌面端响应式管理后台（目录/文件夹、相册、全部照片、回收站、我的）
- 公开云相册目录浏览、相册/单图查看、原图下载、本地收藏与浏览历史、短链/海报分享、联系站长抽屉与上新订阅提醒
- 支持本地卷（`STORAGE_DRIVER=local`）以及 S3 / Cloudflare R2 + Worker（`STORAGE_DRIVER=s3`）双模式存储

以下能力明确不在 `v1.0.0` 范围内：多租户组织切换、访客登录/注册/关注体系、商品/购物车/订单/支付/库存电商链路及原生移动端套壳。

> 兼容性说明：数据库保留内部 `organizations` 表仅用于单站数据隔离；后端仍保留 `album_share_links` 表及 `/api/v1/admin/albums/:id/share-links*`、`/api/v1/public/share-link-access` 接口供兼容校验使用，但前台公开 SPA 已不挂载独立私密分享密码访问页。
