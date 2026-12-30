import AxeBuilder from '@axe-core/playwright';
import { createClient, type Session } from '@supabase/supabase-js';
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { reloadAfterSessionChange } from './support';

/** Phase 5 — verified XP and the leaderboard, against the LOCAL Supabase stack (playwright.accounts.config.ts). */
const API = 'http://127.0.0.1:54321';
const ANON = process.env.SB_ANON_KEY ?? '';
const SERVICE = process.env.SB_SERVICE_ROLE_KEY ?? '';
const DB = process.env.SB_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const run = Date.now().toString(36);
test.skip(!ANON || !SERVICE, 'Needs the local Supabase stack: set SB_ANON_KEY and SB_SERVICE_ROLE_KEY from `supabase status -o env`.');

/** Test-only database access, for what no client can do by design: age an account or a quest. */
const sql = (q: string) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim();
const admin = () => createClient(API, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });

async function account(name: string, username: string): Promise<{ id: string; session: Session }> {
  const email = `${username}@example.test`;
  const password = `pw-${run}-Aa1!`;
  const { data, error } = await admin().auth.admin.createUser({ email, password, email_confirm: true, user_metadata: { full_name: name } });
  if (error) throw error;
  const anon = createClient(API, ANON, { auth: { persistSession: false, autoRefreshToken: false, storageKey: `l-${Math.random()}` } });
  const s = await anon.auth.signInWithPassword({ email, password });
  if (s.error || !s.data.session) throw s.error ?? new Error('no session');
  const claimed = await anon.rpc('claim_username', { name: username });
  if (claimed.error) throw claimed.error;
  return { id: data.user.id, session: s.data.session };
}

async function signedInApp(page: Page, session: Session) {
  await page.goto('/');
  await page.evaluate((s) => localStorage.setItem('ascend.auth', JSON.stringify(s)), session);
  await reloadAfterSessionChange(page);
  await expect(page.getByLabel('Your name')).toBeVisible({ timeout: 20_000 });
  for (let i = 0; i < 4; i++) await page.getByTestId('onboarding-next').click();
  await page.getByTestId('onboarding-empty').click();
  await expect(page.locator('main#main')).toBeVisible();
}

async function addQuest(page: Page, title: string) {
  await page.getByTestId('quick-add-button').click();
  await page.getByLabel('Quick add quest').fill(`${title} ~hard`);
  await page.getByTestId('quick-add-save').click();
}

/** The local journal still celebrates its own XP; the overlay can arrive a moment after the click. */
async function dismissLevelUp(page: Page) {
  const levelUp = page.getByRole('dialog', { name: /^Level up/ });
  try {
    await levelUp.waitFor({ state: 'visible', timeout: 4000 });
  } catch {
    return;
  }
  await levelUp.click();
  await expect(levelUp).toBeHidden();
}

async function axeClean(page: Page, label: string) {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.waitForTimeout(300);
  const { violations } = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  expect(violations.map((v) => `${label} [${v.id}] ${v.nodes[0]?.target.join(' ')}`)).toEqual([]);
}

test('verified XP: the server decides what counts, and the leaderboard ranks it', async ({ page }) => {
  const me = await account('Board Climber', `climb_${run}`.slice(0, 20));
  const rival = await account('Board Rival', `rival_${run}`.slice(0, 20));
  // Accounts join boards after 24 hours; age both. The rival already has a verified week.
  sql(`update public.profiles set created_at = now() - interval '2 days' where id in ('${me.id}', '${rival.id}')`);
  sql(`update public.profiles set leaderboard_opt_in = true where id = '${rival.id}'`);
  sql(`insert into public.leaderboard_scores (period_kind, period_start, user_id, xp, quests, focus_minutes, reached_at, eligible)
       select k, private.current_period_start(k), '${rival.id}', 900, 5, 0, now() - interval '1 hour', true
         from unnest(array['week','month','all']::public.period_kind[]) k`);

  await signedInApp(page, me.session);
  await addQuest(page, `Aged quest ${run}`);
  await addQuest(page, `Instant quest ${run}`);
  // One quest the server first saw an hour ago (as if created then); the other is brand new.
  await expect.poll(() => sql(`select count(*) from public.synced_records where user_id = '${me.id}' and tbl = 'quests'`), { timeout: 20_000 }).toBe('2');
  sql(`set session_replication_role = replica; update public.synced_records set first_seen_at = now() - interval '1 hour'
       where user_id = '${me.id}' and tbl = 'quests' and data ->> 'title' = 'Aged quest ${run}'`);
  await page.goto('/#/today');
  await page.getByRole('button', { name: `Complete Aged quest ${run}` }).click();
  await dismissLevelUp(page);
  await page.getByRole('button', { name: `Complete Instant quest ${run}` }).click();
  await dismissLevelUp(page);
  await expect.poll(() => sql(`select string_agg(status || ':' || amount, ',' order by amount desc) from public.verified_xp_ledger where user_id = '${me.id}'`), { timeout: 20_000 })
    .toBe('credited:100,rejected:0');

  // Not on the board until opting in; the page explains and offers to join.
  await dismissLevelUp(page);
  await page.getByRole('link', { name: 'Leaderboard' }).click();
  await expect(page.getByTestId('leaderboard-standing')).toContainText('You’re not on the leaderboard');
  await expect(page.getByTestId('leaderboard-rows')).toContainText(`@rival_${run}`.slice(0, 21));
  await expect(page.getByTestId('leaderboard-rows')).not.toContainText(`@climb_${run}`.slice(0, 21));
  await axeClean(page, 'leaderboard-not-joined');

  // "Why didn't this count?"
  const recent = page.getByTestId('verified-recent');
  await expect(recent).toContainText(`Aged quest ${run}`);
  await expect(recent).toContainText('+100 XP');
  await expect(recent).toContainText('Completed within 10 minutes of being created');

  await page.getByTestId('leaderboard-join').click();
  // Relative to this run's players only (a reused local database may hold earlier runs' players).
  const standing = page.getByTestId('leaderboard-standing');
  await expect(standing).toContainText(/#\d+ of \d+ · 100 XP/);
  const around = standing.getByTestId('leaderboard-row');
  await expect(around.last()).toContainText('(you)');
  const board = page.getByTestId('leaderboard-rows').getByTestId('leaderboard-row');
  const names = await board.allInnerTexts();
  const rivalAt = names.findIndex((t) => t.includes(`@rival_${run}`.slice(0, 21)));
  const meAt = names.findIndex((t) => t.includes('(you)'));
  expect(rivalAt).toBeGreaterThanOrEqual(0);
  expect(meAt).toBeGreaterThan(rivalAt); // 900 XP ranks above 100 XP
  expect(names[rivalAt]).toContain('900 XP');
  expect(names[meAt]).toContain('100 XP');
  await axeClean(page, 'leaderboard-joined');

  // Focus board: neither player has verified focus minutes, so neither is on it.
  await page.getByRole('radio', { name: 'Focus' }).click();
  await expect(page.getByTestId('leaderboard-standing')).toContainText('No verified score in this period yet');
  await expect(page.locator('main')).not.toContainText(`@rival_${run}`.slice(0, 21));
  await page.getByRole('radio', { name: 'XP' }).click();
  await expect(page.getByTestId('leaderboard-standing')).toContainText('100 XP');

  // The honest explainer (P5-08).
  await page.getByTestId('leaderboard-how').click();
  const how = page.getByRole('dialog', { name: 'How ranking works' });
  await expect(how).toContainText('Quests completed within 10 minutes of being created');
  await axeClean(page, 'how-ranking-works');
  await how.getByRole('button', { name: 'Got it' }).click();

  // Offline: the last board seen for this tab is shown, clearly labelled (P5-07).
  await page.getByRole('radio', { name: 'Focus' }).click();
  await page.context().setOffline(true);
  await page.getByRole('radio', { name: 'XP' }).click();
  await expect(page.getByTestId('leaderboard-cached')).toContainText('Offline: showing the board from');
  await expect(page.getByTestId('leaderboard-standing')).toContainText('100 XP');
  await page.context().setOffline(false);
  await page.getByRole('radio', { name: 'Focus' }).click();
  await page.getByRole('radio', { name: 'XP' }).click();
  await expect(page.getByTestId('leaderboard-cached')).toHaveCount(0);

  // Leaving takes effect immediately.
  await page.getByTestId('leaderboard-leave').click();
  await expect(page.getByTestId('leaderboard-standing')).toContainText('You’re not on the leaderboard');
  await expect(page.getByTestId('leaderboard-rows')).not.toContainText(`@climb_${run}`.slice(0, 21));

  // The profile shows the verified total, not the journal's own XP.
  await page.goto('/#/profile');
  await expect(page.getByTestId('stats-verified')).toBeVisible();

  for (const id of [me.id, rival.id]) await admin().auth.admin.deleteUser(id); // leave the board as we found it
});
