import { expect, test } from '@playwright/test';

/** #21: the production build ships a CSP, and no screen violates it. */
test('CSP is present and every screen loads without a violation', async ({ page }) => {
  test.setTimeout(120_000);
  await page.addInitScript(() => {
    localStorage.setItem('ascend:mode', 'demo');
    const v: string[] = [];
    (window as unknown as { __cspViolations: string[] }).__cspViolations = v;
    document.addEventListener('securitypolicyviolation', (e) => v.push(`${e.violatedDirective} ${e.blockedURI}`));
  });
  await page.goto('/');
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain("default-src 'self'");
  expect(csp).toContain("object-src 'none'");
  for (const path of ['/', '/today', '/campaigns', '/campaigns/new', '/board', '/timeline', '/calendar', '/skills', '/focus', '/achievements', '/analytics', '/reviews', '/archive', '/settings']) {
    await page.goto(`/#${path}`);
    await expect(page.locator('main')).toBeVisible();
    await page.waitForLoadState('networkidle');
  }
  expect(await page.evaluate(() => (window as unknown as { __cspViolations: string[] }).__cspViolations)).toEqual([]);
});
