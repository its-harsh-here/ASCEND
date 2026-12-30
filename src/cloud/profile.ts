import { z } from 'zod';
import { getSupabase } from './supabase';

export interface Profile {
  id: string;
  username: string | null;
  display_name: string;
  avatar_id: string;
  leaderboard_opt_in: boolean;
  username_changed_at: string | null;
  created_at: string;
}

/** Client-side mirror of the server rule (the server re-checks everything, including reserved names). */
export const usernameSchema = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z0-9_]{3,20}$/, '3–20 characters: lowercase letters, numbers and underscores.');

export const displayNameSchema = z.string().trim().min(1, 'Enter a display name.').max(40, 'At most 40 characters.');

export type UsernameStatus = 'available' | 'taken' | 'reserved' | 'invalid' | 'rate_limited';

export class ProfileError extends Error {
  constructor(
    readonly code: 'taken' | 'reserved' | 'invalid' | 'already_set' | 'rate_limited' | 'offline' | 'unknown',
    message: string,
  ) {
    super(message);
  }
}

const MESSAGES: Record<ProfileError['code'], string> = {
  taken: 'That username is taken.',
  reserved: 'That username is reserved.',
  invalid: '3–20 characters: lowercase letters, numbers and underscores.',
  already_set: 'You have already chosen a username.',
  rate_limited: 'Too many attempts. Wait a minute and try again.',
  offline: 'You are offline. Reconnect to choose a username.',
  unknown: 'Something went wrong. Please try again.',
};

function toProfileError(e: { code?: string; message?: string } | null | undefined): ProfileError {
  const msg = e?.message ?? '';
  const code: ProfileError['code'] =
    e?.code === 'PT429' || msg === 'rate_limited' ? 'rate_limited'
    : msg === 'username_taken' ? 'taken'
    : msg === 'username_reserved' ? 'reserved'
    : msg === 'username_invalid' ? 'invalid'
    : msg === 'username_already_set' ? 'already_set'
    : globalThis.navigator?.onLine === false || /fetch|network/i.test(msg) ? 'offline'
    : 'unknown';
  return new ProfileError(code, MESSAGES[code]);
}

async function client() {
  const sb = await getSupabase();
  if (!sb) throw new ProfileError('unknown', 'Accounts are not enabled in this build.');
  return sb;
}

export async function fetchMyProfile(uid: string): Promise<Profile | null> {
  const { data, error } = await (await client()).from('profiles').select('*').eq('id', uid).maybeSingle();
  if (error) throw toProfileError(error);
  return (data as Profile | null) ?? null;
}

export async function checkUsername(name: string): Promise<UsernameStatus> {
  const parsed = usernameSchema.safeParse(name);
  if (!parsed.success) return 'invalid';
  const { data, error } = await (await client()).rpc('check_username_available', { name: parsed.data });
  if (error) {
    const pe = toProfileError(error);
    if (pe.code === 'rate_limited') return 'rate_limited';
    throw pe;
  }
  return data as UsernameStatus;
}

export async function claimUsername(name: string, displayName: string, leaderboardOptIn: boolean): Promise<Profile> {
  const parsed = usernameSchema.safeParse(name);
  if (!parsed.success) throw new ProfileError('invalid', MESSAGES.invalid);
  const { data, error } = await (await client()).rpc('claim_username', {
    name: parsed.data,
    display_name: displayName.trim(),
    leaderboard_opt_in: leaderboardOptIn,
  });
  if (error) throw toProfileError(error);
  return data as Profile;
}

/* ───────────── Phase 4: public profiles ───────────── */

export type ProfileVisibility = 'public' | 'friends' | 'private';
export type ProfileStat = 'level' | 'xp' | 'quests' | 'focus' | 'achievements';

export interface ProfileSettings {
  profile_visibility: ProfileVisibility;
  discoverable: boolean;
  leaderboard_opt_in: boolean;
  friend_requests_from: 'everyone' | 'nobody';
  stat_visibility: ProfileStat[];
  timezone: string | null;
  username_changed_at: string | null;
}

/** What get_profile() returns: only what the viewer may see. `settings` is present for the owner only. */
export interface PublicProfile {
  username: string;
  display_name: string;
  avatar_id: string;
  bio?: string;
  country?: string;
  joined: string;
  showcase: string[];
  stats: Partial<Record<'xp' | 'quests' | 'focus' | 'achievements', number>>;
  /** Phase 5: xp (and level), quests and focus are the server's verified totals. */
  stats_verified: boolean;
  /** Stats still claimed by the client (the achievement count), when shown. */
  self_reported?: ('achievements')[];
  is_own: boolean;
  settings?: ProfileSettings;
}

export type ProfilePatch = Partial<{
  display_name: string;
  avatar_id: string;
  bio: string;
  country: string | null;
  timezone: string | null;
  profile_visibility: ProfileVisibility;
  discoverable: boolean;
  leaderboard_opt_in: boolean;
  friend_requests_from: 'everyone' | 'nobody';
  stat_visibility: ProfileStat[];
  showcase_achievements: string[];
}>;

const PROFILE_MESSAGES: Record<string, string> = {
  bio_too_long: 'Your bio can be at most 280 characters.',
  invalid_country: 'Choose a country from the list.',
  invalid_timezone: 'That time zone isn’t recognised.',
  timezone_cooldown: 'Your time zone can change once every 30 days (it keeps streaks fair).',
  invalid_display_name: 'Enter a display name.',
  invalid_avatar: 'Choose one of the emblems.',
  showcase_not_unlocked: 'You can only showcase achievements you’ve unlocked.',
  showcase_too_long: 'You can showcase up to 5 achievements.',
  username_cooldown: 'You can change your username once every 30 days.',
  username_taken: 'That username is taken.',
  username_reserved: 'That username is reserved.',
  username_invalid: '3–20 characters: lowercase letters, numbers and underscores.',
  rate_limited: 'Too many changes at once. Wait a minute and try again.',
};

export class ProfileUpdateError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
  }
}

function toUpdateError(e: { code?: string; message?: string } | null | undefined): ProfileUpdateError {
  const raw = e?.code === 'PT429' ? 'rate_limited' : (e?.message ?? '');
  const code = raw.startsWith('unknown_field') ? 'invalid' : raw;
  if (globalThis.navigator?.onLine === false) return new ProfileUpdateError('offline', 'You’re offline. Reconnect to update your profile.');
  return new ProfileUpdateError(code || 'unknown', PROFILE_MESSAGES[code] ?? 'Something went wrong. Please try again.');
}

/** A profile as the current user may see it, or null (doesn't exist, or isn't visible to them). */
export async function getProfile(username: string): Promise<PublicProfile | null> {
  const { data, error } = await (await client()).rpc('get_profile', { username });
  if (error) throw toUpdateError(error);
  return (data as PublicProfile | null) ?? null;
}

export async function updateProfile(patch: ProfilePatch): Promise<PublicProfile | null> {
  const { data, error } = await (await client()).rpc('update_profile', { patch });
  if (error) throw toUpdateError(error);
  const p = data as PublicProfile | Record<string, never>;
  return 'username' in p ? (p as PublicProfile) : null;
}

export async function changeUsername(next: string): Promise<PublicProfile> {
  const parsed = usernameSchema.safeParse(next);
  if (!parsed.success) throw new ProfileUpdateError('username_invalid', PROFILE_MESSAGES.username_invalid);
  const { data, error } = await (await client()).rpc('change_username', { new_username: parsed.data });
  if (error) throw toUpdateError(error);
  return data as PublicProfile;
}

export const STAT_LABEL: Record<ProfileStat, string> = {
  level: 'Level and XP',
  xp: 'XP',
  quests: 'Quests completed',
  focus: 'Focus time',
  achievements: 'Achievements',
};

/** Plain-language summary of what other players can see (Settings → Privacy preview). */
export function describeVisibility(s: Pick<ProfileSettings, 'profile_visibility' | 'stat_visibility'>): string {
  if (s.profile_visibility === 'private') return 'Only you can see your profile.';
  if (s.profile_visibility === 'friends') return 'Only you can see your profile for now. Friends will see it once friends arrive.';
  const stats = (['level', 'quests', 'focus', 'achievements'] as const).filter((k) => s.stat_visibility.includes(k)).map((k) => STAT_LABEL[k].toLowerCase());
  const base = 'Signed-in players can see your name, emblem, bio, country and showcase';
  return stats.length ? `${base}, plus ${stats.join(', ').replace(/, ([^,]*)$/, ' and $1')}.` : `${base}. Your stats stay private.`;
}
