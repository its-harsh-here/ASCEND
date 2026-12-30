import type { Page } from '@playwright/test';

/**
 * Reload after writing a session into storage. If the app is still starting up, it can read that session
 * itself and reload into the account's journal — which aborts our own reload (net::ERR_ABORTED). That is
 * the app doing the right thing, so treat it as success and wait for whichever load wins.
 */
export async function reloadAfterSessionChange(page: Page): Promise<void> {
  try {
    await page.reload();
  } catch (e) {
    if (!/ERR_ABORTED|frame was detached|interrupted by another navigation/i.test(String(e))) throw e;
    await page.waitForLoadState('load');
  }
}
