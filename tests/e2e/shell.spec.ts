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
