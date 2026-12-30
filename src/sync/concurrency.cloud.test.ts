/**
 * P5-09 concurrency (local Supabase stack, vitest.cloud.config.ts): 20 requests at once must never credit a
 * quest twice. Uses psql only to back-date the quest's first_seen_at (which the app can't change by design).
 */
import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';

const API = 'http://127.0.0.1:54321';
const ANON = process.env.SB_ANON_KEY ?? '';
const SERVICE = process.env.SB_SERVICE_ROLE_KEY ?? '';
const DB = process.env.SB_DB_URL ?? 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const sql = (q: string) => execFileSync('psql', [DB, '-Atqc', q], { encoding: 'utf8' }).trim();

describe.skipIf(!ANON || !SERVICE)('verified XP under concurrency', () => {
  it('20 simultaneous completions of one quest credit it exactly once', async () => {
    const admin = createClient(API, SERVICE, { auth: { persistSession: false } });
    const email = `conc-${Date.now()}@example.test`;
    const { data: u, error } = await admin.auth.admin.createUser({ email, password: 'conc-Passw0rd!', email_confirm: true });
    if (error) throw error;
    const sb = createClient(API, ANON, { auth: { persistSession: false, storageKey: `c-${Math.random()}` } });
    await sb.auth.signInWithPassword({ email, password: 'conc-Passw0rd!' });
    const push = (mutations: unknown[]) => sb.rpc('sync_push', { client_schema: 1, mutations });

    const qid = `q-${randomUUID()}`;
    const quest = { mutation_id: randomUUID(), table: 'quests', id: qid, op: 'upsert', fields: { id: qid, title: 'Concurrent', difficulty: 'hard' }, base: {} };
    expect((await push([quest])).error).toBeNull();
    sql(`set session_replication_role = replica; update public.synced_records set first_seen_at = now() - interval '1 hour' where user_id = '${u.user.id}' and id = '${qid}'`);

    // 20 different completion events for the same quest, all at once.
    const results = await Promise.all(
      Array.from({ length: 20 }, () =>
        push([{ mutation_id: randomUUID(), table: 'questCompletionEvents', id: randomUUID(), op: 'upsert', fields: { questId: qid, kind: 'complete', occurredAt: new Date().toISOString() }, base: {} }]),
      ),
    );
    expect(results.filter((r) => r.error)).toEqual([]);
    expect(sql(`select count(*) || ':' || string_agg(status::text, ',') || ':' || sum(amount) from public.verified_xp_ledger where user_id = '${u.user.id}' and source_id = '${qid}'`)).toBe('1:credited:100');
    expect(sql(`select xp || ':' || quests from public.leaderboard_scores where user_id = '${u.user.id}' and period_kind = 'all'`)).toBe('100:1');

    // The same push replayed 20 times at once (lost replies) is applied once.
    const replay = { mutation_id: randomUUID(), table: 'focusSessions', id: `f-${randomUUID()}`, op: 'upsert',
      fields: { mode: 'focus', actualMinutes: 30, startedAt: new Date(Date.now() - 3_600_000).toISOString(), endedAt: new Date(Date.now() - 1_800_000).toISOString() }, base: {} };
    const again = await Promise.all(Array.from({ length: 20 }, () => push([replay])));
    expect(again.filter((r) => r.error)).toEqual([]);
    expect(sql(`select count(*) || ':' || sum(minutes) from public.verified_xp_ledger where user_id = '${u.user.id}' and source_kind = 'focus'`)).toBe('1:30');
    expect(sql(`select focus_minutes from public.leaderboard_scores where user_id = '${u.user.id}' and period_kind = 'all'`)).toBe('30');

    await admin.auth.admin.deleteUser(u.user.id);
  }, 60_000);
});
