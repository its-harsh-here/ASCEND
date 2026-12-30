import AxeBuilder from '@axe-core/playwright';
import { createClient, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { expect, test, type Page } from '@playwright/test';

/** Phase 4 — profiles and privacy, against the LOCAL Supabase stack (playwright.accounts.config.ts). */
const API = 'http://127.0.0.1:54321';
const ANON = process.env.SB_ANON_KEY ?? '';
const SERVICE = process.env.SB_SERVICE_ROLE_KEY ?? '';
const run = Date.now().toString(36);
test.skip(!ANON || !SERVICE, 'Needs the local Supabase stack: set SB_ANON_KEY and SB_SERVICE_ROLE_KEY from `supabase status -o env`.');

const admin = () => createClient(API, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

async function account(name: string, username: string): Promise<{ id: string; session: Session; anon: SupabaseClient }> {
  const email = `${username}@example.test`;
  const password = `pw-${run}-Aa1!`;
  const { data, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } });
  if (error) throw error;
  const anon = createClient(API, ANON, { auth: { persistSession: false, autoRefreshToken: false, storageKey: `p-${Math.random()}` } });
  const s = await anon.auth.signInWithPassword({ email, password });
  if (s.error || !s.data.session) throw s.error ?? new Error('no session');
  const claimed = await anon.rpc('claim_username', { name: username }); // the same path the app uses
  if (claimed.error) throw claimed.error;
  return { id: data.user.id, session: s.data.session, anon };
}

async function signedInApp(page: Page, session: Session) {
  await page.goto('/');
  await page.evaluate((s) => localStorage.setItem('ascend.auth', JSON.stringify(s)), session);
  await page.reload();
  try {
    await expect(page.getByLabel('Your name')).toBeVisible({ timeout: 20_000 });
  } catch (e) {
    console.log('STUCK ON:', (await page.locator('body').innerText()).slice(0, 300).replace(/\n/g, ' | '));
    throw e;
  }
  for (let i = 0; i < 4; i++) await page.getByTestId('onboarding-next').click();
  await page.getByTestId('onboarding-empty').click();
  await expect(page.locator('main#main')).toBeVisible();
}

test('privacy settings: private by default, changes save, and other players see exactly what was shared', async ({ page }) => {
  const owner = await account('Privacy Owner', `priv_${run}`.slice(0, 20));
  const viewer = await account('Viewer', `view_${run}`.slice(0, 20));
  await signedInApp(page, owner.session);

  await page.goto('/#/settings');
  const preview = page.getByTestId('privacy-preview');
  await expect(preview).toHaveText('Only you can see your profile.');
  expect((await viewer.anon.rpc('get_profile', { username: `priv_${run}`.slice(0, 20) })).data).toBeNull();

  await page.getByRole('radiogroup', { name: 'Who can see your profile' }).getByText('Everyone').click();
  await expect(preview).toContainText('Your stats stay private');
  await page.getByTestId('privacy-stat-quests').click();
  await expect(preview).toContainText('plus quests completed');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const { violations } = await new AxeBuilder({ page }).include('#privacy').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.map((v) => v.id)).toEqual([]);

  // Saved on the server…
  const { data: row } = await admin().from('profiles').select('profile_visibility, stat_visibility').eq('id', owner.id).single();
  expect(row).toEqual({ profile_visibility: 'public', stat_visibility: ['quests'] });
  // …and survives a reload.
  await page.reload();
  await expect(page.getByTestId('privacy-preview')).toContainText('plus quests completed');

  // What another player actually receives: public fields and only the shared stat, never email or settings.
  const seen = (await viewer.anon.rpc('get_profile', { username: `priv_${run}`.slice(0, 20) })).data as Record<string, unknown>;
  expect(seen).toMatchObject({ display_name: 'Privacy Owner', is_own: false, stats_verified: false, stats: { quests: 0 } });
  expect(Object.keys(seen.stats as object)).toEqual(['quests']);
  expect(JSON.stringify(seen)).not.toMatch(/email|settings/i);
});
