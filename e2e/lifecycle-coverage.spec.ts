import { expect, test, type Page } from '@playwright/test';
import {
  e2eAdminEmail,
  e2eAdminPassword,
  expectNoHorizontalOverflow,
} from './fixtures.js';

const adminEntryCode = process.env.ADMIN_ENTRY_CODE ?? 'e2eAdm';
const adminBase = `/${adminEntryCode}`;

async function dismissCookieBannerIfPresent(page: Page) {
  const rejectCookies = page.getByRole('button', {
    name: /Essential cookies only|Reject Non-Essential|仅使用必要 Cookie|拒绝非必要/i,
  });
  if (await rejectCookies.isVisible({ timeout: 2000 }).catch(() => false)) {
    await rejectCookies.click();
  }
}

async function loginAsAdmin(page: Page) {
  await page.goto(`${adminBase}/login`, { waitUntil: 'networkidle' });
  await page.locator('input[autocomplete="username"]').fill(e2eAdminEmail);
  await page.locator('input[autocomplete="current-password"]').fill(e2eAdminPassword);
  await page.locator('button[type="submit"]').click();
  await expect(page.getByTestId('admin-root-directory-page')).toBeVisible();
}

test.describe('Album Cloud lifecycle.md contract coverage (LC-FOLDER-01..LC-LEGAL-01)', () => {
  test.use({ serviceWorkers: 'block' });

  test('LC-AUTH & LC-FOLDER-01: wrong password feedback, 3-state view persistence, and nested tree navigation', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 错误密码应被拦截且不进入后台
    await page.goto(`${adminBase}/login`, { waitUntil: 'networkidle' });
    await page.locator('input[autocomplete="username"]').fill(e2eAdminEmail);
    await page.locator('input[autocomplete="current-password"]').fill('WrongPassword!2026');
    await page.locator('button[type="submit"]').click();
    await expect(page).toHaveURL(new RegExp(`${adminBase}/login`));
    await expect(page.getByTestId('admin-root-directory-page')).toHaveCount(0);

    // 正确密码登录
    await page.locator('input[autocomplete="current-password"]').fill(e2eAdminPassword);
    await page.locator('button[type="submit"]').click();
    await expect(page.getByTestId('admin-root-directory-page')).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // 3 态目录视图切换 + 刷新持久化
    await expect(page.getByTestId('admin-directory-view-switcher')).toBeVisible();
    await page.getByTestId('admin-view-mode-tree').click();
    await expect(page.getByTestId('admin-directory-tree')).toBeVisible();
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByTestId('admin-directory-tree')).toBeVisible();

    // 树视图中应可见已灌入的 mock 文件夹层级（2026 春夏画册）与左侧 2 态收缩/展开按钮
    const adminTree = page.getByTestId('admin-directory-tree');
    await expect(adminTree).toContainText('2026 春夏画册');
    const adminToggleBtn = adminTree.locator('[data-slot="cloud-tree-toggle"]').first();
    await expect(adminToggleBtn).toBeVisible();
    await expect(adminToggleBtn).toHaveAttribute('aria-expanded', 'true');
    await adminToggleBtn.click();
    await expect(adminToggleBtn).toHaveAttribute('aria-expanded', 'false');
    await adminToggleBtn.click();
    await expect(adminToggleBtn).toHaveAttribute('aria-expanded', 'true');

    // 点击具体目录应直接切换到该目录的中图视图，且底栏提供返回主页按钮回到根目录
    await adminTree.locator('[data-testid^="admin-tree-folder-"]', { hasText: '2026 春夏画册' }).click();
    await expect(page.getByTestId('admin-folder-page')).toBeVisible();
    await expect(page.getByTestId('admin-view-mode-medium')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByTestId('folder-action-home')).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.getByTestId('folder-action-home').click();
    await expect(page.getByTestId('admin-root-directory-page')).toBeVisible();

    // 切回大图模式并验证持久化
    await page.getByTestId('admin-view-mode-large').click();
    await page.reload({ waitUntil: 'networkidle' });
    await expect(page.getByTestId('admin-view-mode-large')).toHaveAttribute('aria-pressed', 'true');
    await expectNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
  });

  test('LC-ALLPHOTOS-01, LC-RECYCLE-01, LC-NOTIF-01, LC-BACKUP-01 & LC-LEGAL-01 (admin drawers)', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await loginAsAdmin(page);

    // Admin Me 页面：飞书 Webhook 抽屉 / 云端备份抽屉 / 法律合规抽屉 / 店铺二维码抽屉
    await page.goto(`${adminBase}/me`, { waitUntil: 'networkidle' });
    await expect(page.getByTestId('admin-me-page')).toBeVisible();
    await expectNoHorizontalOverflow(page);

    // 飞书抽屉（LC-NOTIF-01）
    await page.getByTestId('admin-me-row-feishu').click();
    await expect(page.getByTestId('admin-me-feishu-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('admin-me-feishu-drawer')).toBeHidden();

    // Google Drive 备份抽屉（LC-BACKUP-01）
    await page.getByTestId('admin-me-row-backup').click();
    await expect(page.getByTestId('admin-me-backup-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('admin-me-backup-drawer')).toBeHidden();

    // 店铺二维码抽屉
    await page.getByTestId('admin-me-row-store-qr').click();
    await expect(page.getByTestId('admin-me-store-qr-drawer')).toBeVisible();
    await expect(page.getByTestId('admin-store-link-copy-btn')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('admin-me-store-qr-drawer')).toBeHidden();

    // 法律合规与备案抽屉
    await page.getByTestId('admin-me-row-legal').click();
    await expect(page.getByTestId('admin-me-legal-drawer')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('admin-me-legal-drawer')).toBeHidden();

    // 下拉列表回归验证：channels 抽屉内 20 项社交平台 Select（已移除 KakaoTalk）必须可点击、可滚轮滚动、滚动条可见、Escape 仅关下拉框
    await page.getByTestId('admin-me-row-channels').click();
    const channelsSelect = page.getByTestId('social-platform-select');
    await expect(channelsSelect).toBeVisible();
    await channelsSelect.click();
    const listbox = page.locator('[data-slot="select-content"]');
    await expect(listbox).not.toContainText('KakaoTalk');
    await expect(listbox).toBeVisible();
    const pointerEvents = await listbox.evaluate(
      (el) => getComputedStyle(el).pointerEvents,
    );
    expect(pointerEvents).toBe('auto');

    // 验证滚轮滚动与可滚动高度（21 项必溢出 240px）
    const viewport = listbox.locator('[data-radix-select-viewport]');
    const metricsBefore = await viewport.evaluate((el) => ({
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      scrollTop: el.scrollTop,
      scrollbarWidth: getComputedStyle(el).scrollbarWidth,
    }));
    expect(metricsBefore.scrollHeight).toBeGreaterThan(metricsBefore.clientHeight);
    expect(metricsBefore.scrollbarWidth).not.toBe('none');

    const box = await viewport.boundingBox();
    expect(box).not.toBeNull();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.mouse.wheel(0, 260);
    await expect
      .poll(() => viewport.evaluate((el) => el.scrollTop))
      .toBeGreaterThan(0);

    // 验证 Escape 只关闭下拉菜单、不关闭外层抽屉
    await page.keyboard.press('Escape');
    await expect(listbox).toBeHidden();
    await expect(channelsSelect).toBeVisible();

    // 重新打开、滚动到底部并点击选中最后一项（不关闭抽屉）
    await channelsSelect.click();
    await expect(listbox).toBeVisible();
    await viewport.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
    });
    const websiteOption = page
      .locator('[data-slot="select-item"]')
      .filter({ hasText: /Website|官网/i })
      .first();
    await websiteOption.click();
    await expect(listbox).toBeHidden();
    await expect(channelsSelect).toBeVisible();
    await expect(channelsSelect).toContainText(/Website|官网/i);
    await page.keyboard.press('Escape');
    await expect(channelsSelect).toBeHidden();

    // 全部照片素材库：筛选页签与批量栏（LC-ALLPHOTOS-01）
    await page.getByTestId('admin-me-quick-all-photos').click();
    await expect(page.getByTestId('admin-all-photos-page')).toBeVisible();
    await expect(page.getByTestId('all-photos-filter-tabs')).toBeVisible();
    await page.getByTestId('all-photos-filter-unassigned').click();
    await page.getByTestId('all-photos-filter-video').click();
    await page.getByTestId('all-photos-filter-all').click();
    await expect(
      page.locator('[data-testid^="cloud-photo-tile-"]').first(),
    ).toBeVisible();
    await page.getByTestId('admin-all-photos-batch-btn').click();
    await expect(page.getByTestId('cloud-batch-bar')).toBeVisible();
    await page.getByTestId('cloud-batch-done').click();
    await expect(page.getByTestId('cloud-batch-bar')).toBeHidden();
    await expectNoHorizontalOverflow(page);

    // 回收站页面（LC-RECYCLE-01）：验证演示软删条目与批量模式按钮可见
    await page.goto(`${adminBase}/recycle-bin`, { waitUntil: 'networkidle' });
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expect(page.getByTestId('admin-recycle-batch-btn')).toBeVisible();
    await expect(page.getByTestId('admin-recycle-empty-btn')).toBeVisible();
    const recycleBody = await page.locator('body').innerText();
    if (!recycleBody.includes('已移入回收站演示相册')) {
      const nextBtn = page.getByRole('button', { name: /Next|下一页/i });
      if ((await nextBtn.isVisible()) && (await nextBtn.isEnabled())) {
        await nextBtn.scrollIntoViewIfNeeded();
        await nextBtn.click();
      }
    }
    await expect(page.locator('body')).toContainText('已移入回收站演示相册');
    await expectNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
  });

  test('LC-SHARE-01, LC-VISITOR-01, LC-STORAGE-LOCAL-01, LC-PHOTO-DETAIL-01 & LC-LEGAL-01 (visitor routes)', async ({
    page,
    request,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    // 1. 访客首页目录搜索完整交互路径验证（LC-VISITOR-01）
    await page.goto('/', { waitUntil: 'networkidle' });
    await dismissCookieBannerIfPresent(page);
    await expect(page.getByTestId('public-directory-page')).toBeVisible();
    await expect(page.locator('body')).toContainText('2026 春夏画册');

    // a. 初始状态：搜索框收拢折叠，无输入框，右上角展示搜索 Logo 开关
    const searchToggle = page.getByTestId('public-directory-search-toggle');
    await expect(searchToggle).toBeVisible();
    await expect(page.getByTestId('public-directory-search-input')).toHaveCount(0);

    // b. 点击搜索 Logo 展开搜索框并获得焦点
    await searchToggle.click();
    const searchInput = page.getByTestId('public-directory-search-input');
    await expect(searchInput).toBeVisible();
    await expect(searchInput).toBeFocused();

    // c. 输入关键词过滤相册/目录，验证匹配项保留、非匹配项过滤
    await searchInput.fill('限时预览');
    await expect(page.locator('body')).toContainText('限时预览（禁下载）');
    await expect(page.locator('body')).not.toContainText('2026 春夏画册');

    // d. 点击清除按钮清空搜索词，验证列表恢复完整
    const clearBtn = page.getByTestId('public-directory-search-clear');
    await expect(clearBtn).toBeVisible();
    await clearBtn.click();
    await expect(searchInput).toHaveValue('');
    await expect(page.locator('body')).toContainText('2026 春夏画册');

    // e. 输入无匹配项，验证空态展示
    await searchInput.fill('不存在的目录关键词xyz');
    await expect(page.locator('body')).toContainText(/没有找到匹配|No matching/i);

    // f. 点击搜索框内部左侧搜索 Logo 开关，验证平滑收拢并恢复完整列表
    const innerLogoToggle = page.getByTestId('public-directory-search-logo-toggle');
    await expect(innerLogoToggle).toBeVisible();
    await innerLogoToggle.click();
    await expect(page.getByTestId('public-directory-search-input')).toHaveCount(0);
    await expect(page.locator('body')).toContainText('2026 春夏画册');

    // g. 再次展开搜索框并输入关键词过滤出文件夹，验证直接点击下钻进入子页面时，搜索状态被彻底重置，不残留到下一个页面
    await searchToggle.click();
    await expect(page.getByTestId('public-directory-search-input')).toBeVisible();
    await page.getByTestId('public-directory-search-input').fill('限时预览');
    await expect(page.locator('body')).toContainText('限时预览（禁下载）');
    await expect(page.locator('body')).not.toContainText('2026 春夏画册');

    // 此时搜索框保持展开且包含关键词，直接点击下钻进入该文件夹
    await page.getByText('限时预览（禁下载）').first().click();
    await expect(page.getByTestId('public-directory-page')).toBeVisible();

    // 验证关键断言：下一个页面的搜索框已自动收拢重置，输入框不存在，新目录内容完整显示，无残留搜索词过滤
    await expect(page.getByTestId('public-directory-search-input')).toHaveCount(0);
    await expect(page.getByText('品牌联名私享看图').first()).toBeVisible();

    await expectNoHorizontalOverflow(page);

    // 2. 禁下载相册验证：按钮禁用且直接请求下载接口返回 403（LC-PHOTO-DETAIL-01）
    await page.getByText('品牌联名私享看图').first().click();
    await expect(page.getByTestId('public-album-cloud-page')).toBeVisible();
    await page.locator('[data-testid^="cloud-photo-tile-"]').first().click();
    await expect(
      page.locator('[data-testid~="public-photo-viewer"], [data-testid~="public-photo-detail-page"]'),
    ).toBeVisible();

    const lockedDownloadBtn = page.getByTestId('photo-action-download');
    await expect(lockedDownloadBtn).toBeDisabled();

    // 从 URL / 页面上下文提取 mediaId 调用真实下载 API 断言 403
    const currentUrl = page.url();
    const mediaIdMatch =
      currentUrl.match(/photo=([0-9a-f-]{36})/i) ??
      currentUrl.match(/\/([0-9a-f-]{36})/i);
    if (mediaIdMatch) {
      const apiRes = await request.get(`/api/v1/public/media/${mediaIdMatch[1]}/download`);
      expect(apiRes.status()).toBe(403);
    }

    // 3. 正常公开相册：上一张/下一张、查看原图开关、收藏与历史闭环（LC-STORAGE-LOCAL-01）
    await page.goto('/', { waitUntil: 'networkidle' });
    await page.getByText('2026 春夏画册').first().click();
    await page.getByText('针织与配饰').first().click();
    await page.getByText('针织上衣精选').first().click();
    await expect(page.getByTestId('public-album-cloud-page')).toBeVisible();
    await page.locator('[data-testid^="cloud-photo-tile-"]').first().click();
    await expect(
      page.locator('[data-testid~="public-photo-viewer"], [data-testid~="public-photo-detail-page"]'),
    ).toBeVisible();

    // 切图按钮与原图切换
    const nextBtn = page.getByTestId('public-photo-next');
    if (await nextBtn.isVisible().catch(() => false)) {
      const beforeIndex = await page.getByTestId('public-photo-index').textContent();
      await nextBtn.click();
      await expect(page.getByTestId('public-photo-index')).not.toHaveText(beforeIndex ?? '');
      await page.getByTestId('public-photo-prev').click();
    }
    const origToggle = page.getByTestId('public-photo-original-toggle');
    if (await origToggle.isVisible().catch(() => false)) {
      await origToggle.click();
    }

    // 收藏 + 联系商家抽屉（LC-VISITOR-01）
    await page.getByTestId('photo-action-more').click();
    await page.getByTestId('photo-more-favorite').click();
    await page.getByTestId('photo-action-contact').click();
    await expect(page.getByTestId('contact-merchant-drawer')).toBeVisible();
    await expect(page.getByTestId('contact-merchant-drawer')).toContainText(
      /WhatsApp|WeChat|Phone|Email/i,
    );
    await page.keyboard.press('Escape');
    await expect(page.getByTestId('contact-merchant-drawer')).toBeHidden();

    // 验证访客端右上角常驻 3 态切换（中图 | 大图 | 目录树）与浅色模式无阴影污染
    await page.goto('/', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('public-view-switcher')).toBeVisible();
    const inactiveShadow = await page
      .getByTestId('public-view-mode-large')
      .evaluate((el) => getComputedStyle(el).boxShadow);
    expect(inactiveShadow).toBe('none');
    await page.getByTestId('public-view-mode-tree').click();
    const publicTree = page.getByTestId('public-directory-tree');
    await expect(publicTree).toBeVisible();
    const publicToggleBtn = publicTree.locator('[data-slot="cloud-tree-toggle"]').first();
    await expect(publicToggleBtn).toBeVisible();
    await publicToggleBtn.click();
    await expect(publicToggleBtn).toHaveAttribute('aria-expanded', 'false');
    await expect(publicTree).not.toContainText('针织与配饰');
    await publicToggleBtn.click();
    await expect(publicToggleBtn).toHaveAttribute('aria-expanded', 'true');
    await expect(publicTree).toContainText('针织与配饰');
    // 点击具体目录应直接切到该目录的中图视图
    await publicTree
      .locator('[data-testid^="public-tree-folder-"]', { hasText: '2026 春夏画册' })
      .click();
    await expect(page.getByTestId('public-directory-page')).toBeVisible();
    await expect(page.getByTestId('public-view-mode-medium')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('public-directory-tree')).toHaveCount(0);

    // 收藏页密度切换 & 编辑/清空交互 + 顶栏二级返回与锚定文本
    await page.goto('/favorites', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('public-favorites-page')).toBeVisible();
    await expect(page.getByTestId('mobile-shell-back')).toBeVisible();
    await expect(page.getByTestId('mobile-shell-breadcrumb')).toBeVisible();
    await expect(page.locator('[data-testid^="cloud-photo-tile-"]').first()).toBeVisible();
    await page.getByTestId('public-favorites-density-toggle').click();
    await page.getByTestId('public-favorites-edit-btn').click();
    await expect(page.getByTestId('public-favorites-edit-bar')).toBeVisible();
    await page.getByTestId('public-favorites-clear-btn').click();
    await expectNoHorizontalOverflow(page);

    // 历史记录页时间戳与清空交互 + 顶栏二级返回与锚定文本
    await page.goto('/history', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('public-history-page')).toBeVisible();
    await expect(page.getByTestId('mobile-shell-back')).toBeVisible();
    await expect(page.getByTestId('mobile-shell-breadcrumb')).toBeVisible();
    await expect(page.locator('[data-testid^="cloud-photo-caption-"]').first()).toBeVisible();
    await page.getByTestId('public-history-edit-btn').click();
    await expect(page.getByTestId('public-history-edit-bar')).toBeVisible();
    await page.getByTestId('public-history-clear-btn').click();
    await expectNoHorizontalOverflow(page);

    // 4. 短链签发、解析跳转与无效短链兜底（LC-SHARE-01）
    const shortRes = await request.post('/api/v1/public/short-links', {
      data: { targetType: 'album', targetKey: 'cudBZm' },
    });
    if (shortRes.ok()) {
      const payload = (await shortRes.json()) as { data?: { shortPath?: string } };
      const shortPath = payload.data?.shortPath;
      if (shortPath) {
        await page.goto(shortPath, { waitUntil: 'networkidle' });
        await expect(page.getByTestId('public-album-cloud-page')).toBeVisible();
      }
    }
    await page.goto('/to?code=NONEXISTENT999', { waitUntil: 'networkidle' });
    await expect(page).toHaveURL(/\/unavailable/);

    // 5. 法律合规页面：/terms-of-service、/privacy-policy、双清单 Hash 页签与国内/国际版切换（LC-LEGAL-01）+ 顶栏二级锚定
    await page.goto('/terms-of-service', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('mobile-shell-back')).toBeVisible();
    await expect(page.getByTestId('mobile-shell-breadcrumb')).toBeVisible();
    await expect(page.getByRole('heading').first()).toBeVisible();
    await expectNoHorizontalOverflow(page);

    await page.goto('/privacy-policy#checklist', { waitUntil: 'networkidle' });
    await expect(page.getByTestId('mobile-shell-back')).toBeVisible();
    await expect(page.getByTestId('mobile-shell-breadcrumb')).toBeVisible();
    await expect(page.locator('#legal-tab-checklist')).toHaveAttribute('aria-selected', 'true');
    await page.locator('#legal-tab-sharing').click();
    await expect(page).toHaveURL(/#sharing/);
    await expect(page.locator('#legal-tab-sharing')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('body')).toContainText('Cloudflare');
    await expectNoHorizontalOverflow(page);

    expect(pageErrors).toEqual([]);
  });
});
