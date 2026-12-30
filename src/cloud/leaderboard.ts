import { getSupabase } from './supabase';

export type PeriodKind = 'week' | 'month' | 'all';
export type BoardMetric = 'xp' | 'focus';

export interface BoardRow {
  rank: number;
  username: string | null;
  display_name: string;
  avatar_id: string;
  value: number;
  reached_at: string;
  user_id: string;
  is_me: boolean;
  /** Places climbed since today's start-of-day snapshot (XP boards only). */
  rank_delta: number | null;
}

export interface BoardPage {
  period_kind: PeriodKind;
  period_start: string;
  metric: BoardMetric;
  rows: BoardRow[];
  has_more: boolean;
}

export type StandingStatus = 'ranked' | 'not_opted_in' | 'account_too_new' | 'no_score_yet' | 'under_review' | 'no_profile';

export interface Standing {
  status: StandingStatus;
  value: number;
  rank: number | null;
  rows: BoardRow[];
  total?: number;
  eligible_at?: string | null;
}

export interface LedgerEntry {
  source_kind: 'quest' | 'focus' | 'bonus';
  source_id: string;
  amount: number;
  minutes: number;
  status: 'credited' | 'revoked' | 'capped' | 'rejected';
  reason: string | null;
  received_at: string;
}

export interface MyVerifiedXp {
  week: { xp: number; quests: number; focus_minutes: number };
  all: { xp: number; quests: number; focus_minutes: number };
  eligible: boolean;
  recent: LedgerEntry[];
}

export class LeaderboardError extends Error {}

async function rpc<T>(fn: string, args?: Record<string, unknown>): Promise<T> {
  const sb = await getSupabase();
  if (!sb) throw new LeaderboardError('Accounts are not enabled in this build.');
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw new LeaderboardError(globalThis.navigator?.onLine === false ? 'You’re offline.' : 'The leaderboard couldn’t be loaded.');
  return data as T;
}

/** A page of the board. Pass the last row of the previous page to continue (keyset, ties included). */
export function getLeaderboard(kind: PeriodKind, metric: BoardMetric, after?: BoardRow, limit = 50): Promise<BoardPage> {
  return rpc<BoardPage>('get_leaderboard', {
    kind, metric, lim: limit,
    after_value: after?.value ?? null, after_reached_at: after?.reached_at ?? null, after_user: after?.user_id ?? null,
  });
}

export const getStanding = (kind: PeriodKind, metric: BoardMetric) => rpc<Standing>('get_rank_around_me', { kind, metric });
export const setLeaderboardOptIn = (optIn: boolean) => rpc<Standing>('set_leaderboard_opt_in', { opt_in: optIn });
export const getMyVerifiedXp = () => rpc<MyVerifiedXp>('my_verified_xp');

/** Why a verified-XP decision went the way it did, in plain words (reasons come from the server ledger). */
export const REASON_TEXT: Record<string, string> = {
  quest_too_new: 'Completed within 10 minutes of being created',
  revision_quest: 'Auto-generated revision quests don’t earn verified XP',
  stale_offline: 'Synced more than 7 days after it happened',
  quest_unknown: 'The quest never reached the server',
  daily_cap: 'Over the 1,500 XP daily limit',
  daily_boss_cap: 'Over the limit of 3 boss quests a day',
  weekly_legendary_cap: 'Over the limit of 1 legendary quest a week',
  daily_focus_cap: 'Over the 8-hour daily focus limit',
  overlapping_session: 'Overlaps another focus session',
  minutes_exceed_duration: 'More minutes than the session lasted',
  ends_in_future: 'Ends in the future',
  invalid_times: 'Missing start or end time',
  reopened: 'Quest reopened',
  session_deleted: 'Session deleted',
};

export const STANDING_TEXT: Record<Exclude<StandingStatus, 'ranked'>, string> = {
  not_opted_in: 'You’re not on the leaderboard. Joining shows your username, emblem and verified score to signed-in players.',
  account_too_new: 'New accounts join the leaderboard after 24 hours.',
  no_score_yet: 'No verified score in this period yet. Complete quests to earn verified XP.',
  under_review: 'Your account is under automated review, so you’re hidden from public boards for now. Your progress still counts.',
  no_profile: 'Choose a username to join the leaderboard.',
};
