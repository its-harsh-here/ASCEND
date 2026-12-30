import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { DEFAULT_SETTINGS } from './types';

/** Client defaults, the shared fixture and the server's rules must never drift (DATABASE §5.1). */
const root = resolve(__dirname, '../..');
const fixture = JSON.parse(readFileSync(resolve(root, 'supabase/tests/fixtures/xp_rules.json'), 'utf8'));
const migrationDir = resolve(root, 'supabase/migrations');
const migration = readFileSync(resolve(migrationDir, readdirSync(migrationDir).find((f) => f.endsWith('_verified_xp.sql'))!), 'utf8');

describe('verified XP rules', () => {
  it('the fixture matches the app’s default difficulty XP', () => {
    expect(fixture.difficulty).toEqual(DEFAULT_SETTINGS.difficultyXp);
  });

  it('the server migration seeds exactly the fixture’s values', () => {
    const block = migration.slice(migration.indexOf('insert into private.xp_rules'), migration.indexOf(';', migration.indexOf('insert into private.xp_rules')));
    const seeded = Object.fromEntries([...block.matchAll(/\('(\w+)', (\d+)\)/g)].map((m) => [m[1], Number(m[2])]));
    expect(seeded).toEqual(fixture.difficulty);
  });

  it('caps and timing rules in the migration match the fixture', () => {
    const cfg = (k: string) => Number(migration.match(new RegExp(`\\('${k}', '(\\d+)'\\)`))?.[1]);
    expect(cfg('daily_quest_xp_cap')).toBe(fixture.caps.daily_quest_xp);
    expect(cfg('daily_boss_cap')).toBe(fixture.caps.daily_boss);
    expect(cfg('weekly_legendary_cap')).toBe(fixture.caps.weekly_legendary);
    expect(cfg('daily_focus_minutes_cap')).toBe(fixture.caps.daily_focus_minutes);
    expect(cfg('min_quest_age_minutes')).toBe(fixture.min_quest_age_minutes);
    expect(cfg('max_offline_age_days')).toBe(fixture.max_offline_age_days);
  });
});
