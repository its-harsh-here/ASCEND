import { BadgeCheck, CalendarDays, Flag, Info, ShieldCheck } from 'lucide-react';
import { Avatar } from '@/components/game/Avatar';
import { Icon } from '@/components/ui/icon';
import { Badge, Panel, Tooltip } from '@/components/ui/primitives';
import type { PublicProfile } from '@/cloud/profile';
import { ACHIEVEMENTS, isVerifiable, RARITY_LABEL } from '@/domain/achievements';
import { levelFromXp } from '@/domain/xp';
import { formatNumber } from '@/lib/utils';

const ACH = new Map(ACHIEVEMENTS.map((a) => [a.id, a]));

export function countryName(code?: string | null): string | null {
  if (!code) return null;
  try {
    return new Intl.DisplayNames(undefined, { type: 'region', fallback: 'none' }).of(code) ?? code;
  } catch {
    return code;
  }
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-xl border border-line bg-surface-2 px-3 py-2.5">
      <div className="text-[0.7rem] font-semibold tracking-wide text-fg-muted uppercase">{label}</div>
      <div className="mt-0.5 font-num text-lg font-bold">{value}</div>
    </div>
  );
}

/** A profile as its viewer may see it (the server already removed everything else). */
export function ProfileCard({ profile }: { profile: Pick<PublicProfile, 'username' | 'display_name' | 'avatar_id' | 'bio' | 'country' | 'joined' | 'showcase' | 'stats' | 'stats_verified' | 'self_reported'> }) {
  const s = profile.stats;
  const stats: { label: string; value: string }[] = [];
  if (s.xp !== undefined) {
    const lvl = levelFromXp(s.xp);
    stats.push({ label: 'Level', value: `${lvl.level} · ${lvl.title}` }, { label: 'XP', value: formatNumber(s.xp) });
  }
  if (s.quests !== undefined) stats.push({ label: 'Quests completed', value: formatNumber(s.quests) });
  if (s.focus !== undefined) stats.push({ label: 'Focus time', value: `${Math.round(s.focus / 60)} h` });
  if (s.achievements !== undefined) stats.push({ label: 'Achievements', value: formatNumber(s.achievements) });
  const country = countryName(profile.country);

  return (
    <Panel className="p-6" data-testid="profile-card">
      <div className="flex flex-col items-center gap-4 text-center sm:flex-row sm:items-start sm:text-left">
        <Avatar id={profile.avatar_id} size={88} />
        <div className="min-w-0 flex-1">
          <h1 className="font-display text-2xl font-bold break-words" data-testid="profile-name">{profile.display_name}</h1>
          <p className="text-sm text-fg-muted">@{profile.username}</p>
          {profile.bio && <p className="mt-3 text-sm whitespace-pre-wrap break-words" data-testid="profile-bio">{profile.bio}</p>}
          <div className="mt-3 flex flex-wrap justify-center gap-x-4 gap-y-1 text-xs text-fg-muted sm:justify-start [&_svg]:size-3.5">
            {country && <span className="flex items-center gap-1"><Flag aria-hidden /> {country}</span>}
            <span className="flex items-center gap-1"><CalendarDays aria-hidden /> Joined {new Date(profile.joined).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}</span>
          </div>
        </div>
      </div>

      {stats.length > 0 && (
        <section className="mt-6" aria-labelledby="profile-stats-h">
          <h2 id="profile-stats-h" className="mb-2 flex items-center gap-1.5 text-sm font-semibold">
            Stats
            {profile.stats_verified ? (
              <Tooltip content={`XP, level, quests and focus are counted by the server, with daily limits.${profile.self_reported?.includes('achievements') ? ' The achievement count is self-reported.' : ''}`}>
                <span className="inline-flex items-center gap-1 text-xs font-normal text-fg-muted" data-testid="stats-verified"><ShieldCheck className="size-3.5 text-emerald" aria-hidden /> verified</span>
              </Tooltip>
            ) : (
              <Tooltip content="From this player's synced journal.">
                <span className="inline-flex items-center gap-1 text-xs font-normal text-fg-muted" data-testid="stats-self-reported"><Info className="size-3.5" aria-hidden /> self-reported</span>
              </Tooltip>
            )}
          </h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{stats.map((x) => <Stat key={x.label} {...x} />)}</div>
        </section>
      )}

      {profile.showcase.length > 0 && (
        <section className="mt-6" aria-labelledby="profile-showcase-h">
          <h2 id="profile-showcase-h" className="mb-2 text-sm font-semibold">Showcase</h2>
          <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="profile-showcase">
            {profile.showcase.map((id) => {
              const a = ACH.get(id);
              if (!a) return null;
              return (
                <li key={id} className="flex items-center gap-3 rounded-xl border border-line bg-surface-2 p-3">
                  <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-surface-3 text-gold"><Icon name={a.icon} className="size-5" aria-hidden /></span>
                  <div className="min-w-0">
                    <div className="truncate text-sm font-semibold">{a.title}</div>
                    <div className="flex items-center gap-1.5 text-xs text-fg-muted">
                      <Badge>{RARITY_LABEL[a.rarity]}</Badge>
                      {isVerifiable(a) && <span className="flex items-center gap-0.5" title="Can be verified once leaderboards launch"><BadgeCheck className="size-3" aria-hidden /> verifiable</span>}
                    </div>
                  </div>
                </li>
              );
            })}
          </ul>
        </section>
      )}
    </Panel>
  );
}
