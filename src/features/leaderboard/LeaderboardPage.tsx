import { useLiveQuery } from 'dexie-react-hooks';
import { ArrowDown, ArrowUp, CloudOff, HelpCircle, Info, Loader2, Lock, Medal, Minus, ShieldCheck } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate } from 'react-router-dom';
import { Avatar } from '@/components/game/Avatar';
import { Button, LinkButton } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Badge, PageHeader, Panel, Segmented, Skeleton } from '@/components/ui/primitives';
import { accountsAvailable } from '@/cloud/config';
import {
  getLeaderboard, getMyVerifiedXp, getStanding, REASON_TEXT, setLeaderboardOptIn, STANDING_TEXT,
  type BoardMetric, type BoardRow, type LedgerEntry, type PeriodKind, type Standing,
} from '@/cloud/leaderboard';
import { useSession } from '@/cloud/session';
import { db } from '@/db/schema';
import { useOnline } from '@/hooks/useOnline';
import { cn } from '@/lib/utils';
import { useUI } from '@/store/ui';

const PERIODS: { value: PeriodKind; label: string }[] = [
  { value: 'week', label: 'This week' },
  { value: 'month', label: 'This month' },
  { value: 'all', label: 'All time' },
];
const METRICS: { value: BoardMetric; label: string }[] = [
  { value: 'xp', label: 'XP' },
  { value: 'focus', label: 'Focus' },
];

const fmtValue = (v: number, metric: BoardMetric) =>
  metric === 'xp' ? `${v.toLocaleString()} XP` : v >= 60 ? `${Math.floor(v / 60)} h ${v % 60} m` : `${v} m`;

export default function LeaderboardPage() {
  const status = useSession((s) => s.status);
  const username = useSession((s) => s.profile?.username ?? null);
  const online = useOnline();
  const toast = useUI((s) => s.toast);
  const [kind, setKind] = useState<PeriodKind>('week');
  const [metric, setMetric] = useState<BoardMetric>('xp');
  const [rows, setRows] = useState<BoardRow[] | undefined>(undefined);
  const [hasMore, setHasMore] = useState(false);
  const [standing, setStanding] = useState<Standing | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [joining, setJoining] = useState(false);
  const [cachedAt, setCachedAt] = useState<string | null>(null);
  const [howOpen, setHowOpen] = useState(false);

  const load = useCallback(async () => {
    setFailed(false);
    setRows(undefined);
    const key = `leaderboard:${kind}:${metric}`;
    try {
      const [page, mine] = await Promise.all([getLeaderboard(kind, metric), getStanding(kind, metric)]);
      setRows(page.rows);
      setHasMore(page.has_more);
      setStanding(mine);
      setCachedAt(null);
      // Last good response per tab, for viewing offline (P5-07). Local-only table: never synced.
      void db.cloudCache.put({ key, value: { page, mine }, updatedAt: new Date().toISOString() });
    } catch {
      const hit = await db.cloudCache.get(key);
      if (hit) {
        const v = hit.value as { page: { rows: BoardRow[] }; mine: Standing };
        setRows(v.page.rows);
        setHasMore(false);
        setStanding(v.mine);
        setCachedAt(hit.updatedAt);
      } else {
        setFailed(true);
      }
    }
  }, [kind, metric]);
  useEffect(() => {
    if (status === 'signed-in' && username) void load();
  }, [load, status, username]);

  if (!accountsAvailable()) return <Navigate to="/" replace />;
  if (status !== 'signed-in') return <Notice icon={<Lock />} title="Sign in to see the leaderboard" body="Leaderboards rank players by XP the server has verified. Sign in from Settings → Account." />;
  if (!username) return <Notice icon={<Medal />} title="Choose a username first" body="The leaderboard shows usernames, never emails. Pick one in Settings → Account." action={<LinkButton to="/settings">Open Settings</LinkButton>} />;
  if (failed) {
    return <Notice icon={<CloudOff />} title="The leaderboard needs a connection" body="Reconnect to see rankings. Quests you complete offline still count once they sync (within 7 days)." action={<Button onClick={() => void load()}>Try again</Button>} />;
  }

  const more = async () => {
    const last = rows?.at(-1);
    if (!last) return;
    setLoadingMore(true);
    try {
      const page = await getLeaderboard(kind, metric, last);
      setRows((r) => [...(r ?? []), ...page.rows]);
      setHasMore(page.has_more);
    } catch {
      toast({ title: 'Couldn’t load more', tone: 'error' });
    } finally {
      setLoadingMore(false);
    }
  };

  const join = async (on: boolean) => {
    setJoining(true);
    try {
      await setLeaderboardOptIn(on);
      useSession.setState((s) => (s.profile ? { profile: { ...s.profile, leaderboard_opt_in: on } } : {}));
      await load();
      toast({ title: on ? 'You joined the leaderboard' : 'You left the leaderboard' });
    } catch {
      toast({ title: 'Couldn’t update that. Try again.', tone: 'error' });
    } finally {
      setJoining(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader
        eyebrow="Grow"
        title="Leaderboard"
        description="Ranked by XP the server verified: base XP for each quest’s difficulty, with daily limits. Your own multipliers don’t count here."
        actions={standing && standing.status !== 'not_opted_in' && (
          <Button variant="ghost" size="sm" disabled={joining || !online} onClick={() => void join(false)} data-testid="leaderboard-leave">Leave leaderboard</Button>
        )}
      />

      <div className="flex flex-wrap items-center gap-2">
        <Segmented ariaLabel="Period" value={kind} onChange={setKind} options={PERIODS} />
        <Segmented ariaLabel="Ranked by" value={metric} onChange={setMetric} options={METRICS} />
        <Button variant="ghost" size="sm" className="ml-auto" onClick={() => setHowOpen(true)} data-testid="leaderboard-how"><HelpCircle /> How ranking works</Button>
      </div>

      {cachedAt && (
        <p role="status" className="flex items-center gap-2 rounded-xl border border-line bg-surface-2 px-3 py-2 text-sm text-fg-muted" data-testid="leaderboard-cached">
          <CloudOff className="size-4" aria-hidden /> Offline: showing the board from {new Date(cachedAt).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.
        </p>
      )}

      <StandingPanel standing={standing} metric={metric} joining={joining} online={online} onJoin={() => void join(true)} />

      <Panel className="p-2 sm:p-3">
        <h2 className="sr-only">Rankings</h2>
        {rows === undefined ? (
          <div className="space-y-2 p-2" role="status" aria-label="Loading leaderboard">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>
        ) : rows.length === 0 ? (
          <p className="p-6 text-center text-sm text-fg-muted">Nobody has a verified score in this period yet.</p>
        ) : (
          <>
            <ol className="divide-y divide-line" data-testid="leaderboard-rows">
              {rows.map((r) => <Row key={r.user_id} row={r} metric={metric} />)}
            </ol>
            {hasMore && (
              <div className="p-2 text-center">
                <Button variant="ghost" onClick={() => void more()} disabled={loadingMore}>{loadingMore && <Loader2 className="animate-spin" />} Show more</Button>
              </div>
            )}
          </>
        )}
      </Panel>

      {online && <RecentVerified />}
      <HowRankingWorks open={howOpen} onOpenChange={setHowOpen} />
    </div>
  );
}

/** P5-08 — the honest version (SECURITY §3): what the server can and can't prove. */
function HowRankingWorks({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="How ranking works" footer={<Button onClick={() => onOpenChange(false)}>Got it</Button>}>
      <div className="space-y-4 text-sm">
        <p>Quests in ASCEND are self-reported: no server can prove you really studied for two hours. So the leaderboard aims to be <strong>fair and explainable</strong>, not to prove anything.</p>
        <section>
          <h3 className="mb-1 font-semibold">What counts</h3>
          <ul className="list-disc space-y-1 pl-5 text-fg-muted">
            <li>Each completed quest earns its difficulty’s base XP: trivial 10, easy 25, medium 50, hard 100, boss 250, legendary 500. Your own XP multipliers don’t apply here.</li>
            <li>The server counts each quest once, ever. Reopening removes it; completing it again restores it.</li>
            <li>The focus board counts focus-session minutes, up to 8 hours a day.</li>
          </ul>
        </section>
        <section>
          <h3 className="mb-1 font-semibold">What doesn’t</h3>
          <ul className="list-disc space-y-1 pl-5 text-fg-muted">
            <li>Quests completed within 10 minutes of being created, and auto-generated revision quests.</li>
            <li>Completions that reach the server more than 7 days after they happened.</li>
            <li>Anything over the daily limits: 1,500 XP, 3 boss quests, and 1 legendary quest a week.</li>
          </ul>
        </section>
        <section>
          <h3 className="mb-1 font-semibold">Ties, new accounts and reviews</h3>
          <ul className="list-disc space-y-1 pl-5 text-fg-muted">
            <li>Equal scores are ranked by who got there first.</li>
            <li>New accounts appear after 24 hours.</li>
            <li>Unusual patterns, like hitting the daily limit most days, hide an account until a person reviews it. Nobody is banned automatically, and progress keeps counting.</li>
          </ul>
        </section>
        <p className="text-fg-muted">Your level in the top bar is your own, instant and offline, with your settings applied, so it can differ from your verified XP. “Recent verified XP” below the board shows what counted and why.</p>
      </div>
    </Dialog>
  );
}

function StandingPanel({ standing, metric, joining, online, onJoin }: { standing?: Standing; metric: BoardMetric; joining: boolean; online: boolean; onJoin: () => void }) {
  if (!standing) return null;
  if (standing.status === 'ranked') {
    return (
      <Panel className="p-4" data-testid="leaderboard-standing">
        <h2 className="mb-2 text-sm font-semibold">Your standing</h2>
        <p className="mb-3 text-sm text-fg-muted">
          <span className="font-display text-2xl font-semibold text-fg">#{standing.rank}</span> of {standing.total?.toLocaleString()} · {fmtValue(standing.value, metric)}
        </p>
        <ol className="divide-y divide-line rounded-xl border border-line">{standing.rows.map((r) => <Row key={r.user_id} row={r} metric={metric} />)}</ol>
      </Panel>
    );
  }
  const body = standing.status === 'account_too_new' && standing.eligible_at
    ? `New accounts join the leaderboard after 24 hours. You’ll appear from ${new Date(standing.eligible_at).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}.`
    : STANDING_TEXT[standing.status];
  return (
    <Panel className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center" data-testid="leaderboard-standing">
      <Info className="size-5 shrink-0 text-fg-muted" aria-hidden />
      <p className="flex-1 text-sm">{body}</p>
      {standing.status === 'not_opted_in' && (
        <Button variant="primary" onClick={onJoin} disabled={joining || !online} data-testid="leaderboard-join">
          {joining && <Loader2 className="animate-spin" />} Join the leaderboard
        </Button>
      )}
    </Panel>
  );
}

function Row({ row, metric }: { row: BoardRow; metric: BoardMetric }) {
  const name = (
    <span className="min-w-0">
      <span className="block truncate text-sm font-semibold">{row.display_name}{row.is_me && <span className="ml-1.5 text-xs font-normal text-fg-muted">(you)</span>}</span>
      {row.username && <span className="block truncate text-xs text-fg-muted">@{row.username}</span>}
    </span>
  );
  return (
    <li className={cn('flex items-center gap-3 px-2 py-2.5', row.is_me && 'rounded-lg bg-[color-mix(in_oklab,var(--accent)_10%,transparent)]')} data-testid="leaderboard-row">
      <span className={cn('w-10 text-right font-display text-sm font-semibold tabular-nums', row.rank <= 3 ? 'text-gold' : 'text-fg-muted')}>#{row.rank}</span>
      <Avatar id={row.avatar_id} size={32} glow={false} decorative />
      {row.username && !row.is_me ? <Link to={`/u/${row.username}`} className="min-w-0 flex-1 hover:underline">{name}</Link> : <span className="min-w-0 flex-1">{name}</span>}
      <Delta d={row.rank_delta} />
      <span className="w-24 text-right text-sm font-semibold tabular-nums">{fmtValue(row.value, metric)}</span>
    </li>
  );
}

function Delta({ d }: { d: number | null }) {
  if (d === null) return <span className="w-10" />;
  if (d === 0) return <span className="flex w-10 justify-end text-fg-dim" aria-label="No change today"><Minus className="size-3.5" aria-hidden /></span>;
  const up = d > 0;
  return (
    <span className={cn('flex w-10 items-center justify-end gap-0.5 text-xs font-semibold tabular-nums', up ? 'text-emerald' : 'text-crimson')}
      aria-label={`${up ? 'Up' : 'Down'} ${Math.abs(d)} today`}>
      {up ? <ArrowUp className="size-3" aria-hidden /> : <ArrowDown className="size-3" aria-hidden />}{Math.abs(d)}
    </span>
  );
}

/** "Why didn't this count?" — the player's own recent ledger decisions, with quest titles from the local journal. */
function RecentVerified() {
  const [recent, setRecent] = useState<LedgerEntry[] | undefined>(undefined);
  useEffect(() => {
    getMyVerifiedXp().then((r) => setRecent(r.recent.slice(0, 12)), () => setRecent([]));
  }, []);
  const ids = (recent ?? []).filter((e) => e.source_kind === 'quest').map((e) => e.source_id);
  const titles = useLiveQuery(async () => new Map((await db.quests.bulkGet(ids)).filter(Boolean).map((q) => [q!.id, q!.title])), [ids.join(',')]);
  if (!recent || recent.length === 0) return null;
  return (
    <Panel className="p-4">
      <h2 className="mb-1 flex items-center gap-1.5 text-sm font-semibold"><ShieldCheck className="size-4 text-accent" aria-hidden /> Recent verified XP</h2>
      <p className="mb-3 text-xs text-fg-muted">What the server counted, and why anything didn’t.</p>
      <ul className="space-y-1.5" data-testid="verified-recent">
        {recent.map((e) => (
          <li key={`${e.source_kind}-${e.source_id}`} className="flex items-center gap-3 text-sm">
            <span className="min-w-0 flex-1 truncate">{e.source_kind === 'focus' ? 'Focus session' : (titles?.get(e.source_id) ?? 'Quest')}</span>
            {e.status === 'credited' ? (
              <Badge tone="emerald">{e.source_kind === 'focus' ? `+${e.minutes} min` : `+${e.amount} XP`}</Badge>
            ) : (
              <span className="text-right text-xs text-fg-muted">{REASON_TEXT[e.reason ?? ''] ?? e.status}</span>
            )}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function Notice({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <Panel className="mx-auto max-w-lg p-8 text-center" data-testid="leaderboard-notice">
      <div className="mx-auto mb-3 grid size-10 place-items-center rounded-full bg-surface-2 text-fg-muted [&_svg]:size-5">{icon}</div>
      <h1 className="font-display text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-fg-muted">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </Panel>
  );
}
