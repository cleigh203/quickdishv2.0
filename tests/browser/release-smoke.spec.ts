import { test, expect } from '@playwright/test';

// Never contact a real database, analytics service, API, or payment provider.
test.beforeEach(async ({ page }) => {
  await page.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === 'http://127.0.0.1:4173') return route.continue();
    if (url.hostname !== 'example.invalid') return route.abort();
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET, HEAD, OPTIONS' };
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (route.request().method() !== 'GET' && route.request().method() !== 'HEAD') return route.fulfill({ status: 403, headers, json: { message: 'Writes disabled in browser fixture' } });
    return route.fulfill({ status: 200, headers, json: [] });
  });
});

test('guest home search and clear work without runtime errors', async ({ page }) => {
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  const skip = page.getByRole('button', { name: 'Skip Tutorial', exact: true });
  await expect(skip).toBeVisible();
  await skip.click();
  await expect(skip).toBeHidden();
  const search = page.getByRole('searchbox', { name: 'Search by recipe name or ingredients' });
  await expect(search).toBeVisible();
  await search.fill('Chicken');
  await expect(page.getByText('Recipes with: Chicken')).toBeVisible();
  await page.getByRole('button', { name: 'Clear search', exact: true }).click();
  await expect(search).toHaveValue('');
  expect(errors).toEqual([]);
});

test('private recipes redirect guests to login', async ({ page }) => {
  await page.goto('/favorites');
  await expect(page).toHaveURL(/\/auth$/);
  await expect(page.getByRole('button', { name: 'Log In', exact: true })).toBeVisible();
});

test('old saved password is removed; remembered email is retained', async ({ page }) => {
  await page.addInitScript(() => { localStorage.setItem('quickdish_saved_password', 'synthetic-legacy-password'); localStorage.setItem('quickdish_saved_email', 'example@example.invalid'); });
  await page.goto('/auth');
  await page.getByRole('button', { name: 'Log In', exact: true }).click();
  await expect(page.locator('#signin-email')).toHaveValue('example@example.invalid');
  await expect(page.locator('#signin-password')).toHaveValue('');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('quickdish_saved_password'))).toBeNull();
});

test('invalid recovery link is scrubbed and cannot show password form', async ({ page }) => {
  let authWrites = 0;
  page.on('request', req => { if (req.url().includes('/auth/v1/') && req.method() !== 'GET' && req.method() !== 'OPTIONS') authWrites++; });
  await page.goto('/auth/reset-password?error=access_denied&error_code=otp_expired#error_description=synthetic');
  await expect(page.getByText(/invalid or expired/)).toBeVisible();
  await expect(page).toHaveURL(/\/auth\/reset-password$/);
  await expect(page.locator('input[type=password]')).toHaveCount(0);
  expect(authWrites).toBe(0);
});

test('direct reset URL without recovery session cannot change password', async ({ page }) => {
  await page.goto('/auth/reset-password');
  await expect(page.getByText(/invalid or expired/)).toBeVisible();
  await expect(page.locator('input[type=password]')).toHaveCount(0);
});
