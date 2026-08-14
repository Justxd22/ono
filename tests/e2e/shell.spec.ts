import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.beforeEach(async ({ page }) => {
  await page.route('**/ono-runtime.json', async (route) => {
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({
        network: 'signet',
        mainnetCreatorEnabled: false,
        telemetry: false,
        build: 'e2e',
        sources: [
          { id: 'test-a', kind: 'esplora', url: '/test/a' },
          { id: 'test-b', kind: 'esplora', url: '/test/b' },
        ],
        contentStores: [],
      }),
    });
  });
  await page.route('**/test/**', async (route) =>
    route.fulfill({ status: 503, body: 'offline fixture' }),
  );
});

test('shell is keyboard reachable and advertiser Studio opens', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Onion Network Observatory/);
  await page.keyboard.press('Tab');
  await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main')).toBeFocused();
  await page.getByRole('button', { name: 'ADVERTISE' }).click();
  await expect(page.getByRole('heading', { name: 'Publish a signal.' })).toBeVisible();
  await expect(page.getByText('SIGNET', { exact: true }).first()).toBeVisible();
  await expect(
    page.getByText(/Burn construction is locked until Bitcoin source quorum/),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'BUILD THREE PSBTs →' })).toBeDisabled();
  await expect(
    page.getByPlaceholder('Required only for bridge or browser-wallet signing'),
  ).not.toHaveAttribute('required');
  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);
});

test('PWA metadata and reduced-motion behavior are present', async ({ page, context }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  const manifest = await page.request.get('/manifest.webmanifest');
  expect(manifest.ok()).toBeTruthy();
  expect((await manifest.json()).name).toContain('Onion Network Observatory');
  await expect
    .poll(() => page.evaluate(() => navigator.serviceWorker?.getRegistration().then(Boolean)))
    .toBeTruthy();
  expect(
    await page
      .locator('.pulse')
      .first()
      .evaluate((node) => getComputedStyle(node).animationName),
  ).toBe('none');
  expect((await context.cookies()).length).toBe(0);
});

test('privacy consent persists and local data can be fully reset', async ({ page }) => {
  await page.goto('/');
  const mode = page.getByRole('button', { name: 'PRIVACY MODE' });
  await expect(mode).toBeVisible();
  await mode.click();
  await expect(page.getByRole('button', { name: 'VISUAL MODE' })).toBeVisible();

  await page.reload();
  await expect(page.getByRole('button', { name: 'VISUAL MODE' })).toBeVisible();

  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'CLEAR LOCAL DATA' }).click();
  await expect(page.getByRole('button', { name: 'PRIVACY MODE' })).toBeVisible();
});

test('packaged WASM matches the shared native protocol vectors', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'RUN PROTOCOL SELF-TEST' }).click();
  const dialog = page.getByRole('dialog', { name: 'Native/WASM parity' });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText('PASSED', { exact: true })).toBeVisible();
  await expect(
    dialog.getByText(/4 timing vectors and 1 signed block\/ranking vector/),
  ).toBeVisible();
  const sanitized = dialog.getByRole('img', { name: 'Creative isolation test pixel' });
  await expect(sanitized).toBeVisible();
  await expect(sanitized).toHaveAttribute('src', /^blob:/);
});

test('locale preference applies an accessible RTL document shell', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('LANGUAGE').selectOption('ar');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'عمليات الحرق المرصودة' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'استكشف' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'تخطَّ إلى المحتوى الرئيسي' })).toBeAttached();

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const accessibility = await new AxeBuilder({ page }).analyze();
  expect(accessibility.violations).toEqual([]);
});
