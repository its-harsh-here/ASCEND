import { CloudOff, Eye, Loader2 } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { Segmented, Switch } from '@/components/ui/primitives';
import { describeVisibility, getProfile, ProfileUpdateError, STAT_LABEL, updateProfile, type ProfilePatch, type ProfileSettings, type ProfileStat } from '@/cloud/profile';
import { useSession } from '@/cloud/session';
import { useOnline } from '@/hooks/useOnline';
import { useUI } from '@/store/ui';
import { Row, Section } from './layout';

const STATS: ProfileStat[] = ['level', 'quests', 'focus', 'achievements'];

/** Settings → Privacy (Phase 4). Every change saves at once; the preview says in plain words who sees what. */
export function PrivacySection() {
  const username = useSession((s) => s.profile?.username ?? null);
  const online = useOnline();
  const toast = useUI((s) => s.toast);
  const [settings, setSettings] = useState<ProfileSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    if (!username) return;
    try {
      setSettings((await getProfile(username))?.settings ?? null);
      setLoadError(false);
    } catch {
      setLoadError(true);
    }
  }, [username]);
  useEffect(() => {
    void load();
  }, [load]);

  const save = async (patch: ProfilePatch, optimistic: Partial<ProfileSettings>) => {
    if (!settings) return;
    const before = settings;
    setSettings({ ...settings, ...optimistic });
    setSaving(true);
    try {
      const p = await updateProfile(patch);
      if (p?.settings) setSettings(p.settings);
    } catch (e) {
      setSettings(before);
      toast({ title: 'Couldn’t save', description: e instanceof ProfileUpdateError ? e.message : undefined });
    } finally {
      setSaving(false);
    }
  };

  if (!username) {
    return (
      <Section id="privacy" title="Privacy" description="Choose a username in Account first — your profile is built on it.">
        <p className="text-sm text-fg-muted">Your profile is private until you decide otherwise.</p>
      </Section>
    );
  }
  if (!settings) {
    return (
      <Section id="privacy" title="Privacy">
        {loadError || !online ? (
          <p className="flex items-center gap-2 text-sm text-fg-muted"><CloudOff className="size-4" aria-hidden /> Privacy settings need a connection.</p>
        ) : (
          <p className="flex items-center gap-2 text-sm text-fg-muted"><Loader2 className="size-4 animate-spin" aria-hidden /> Loading…</p>
        )}
      </Section>
    );
  }

  const disabled = !online || saving;
  const toggleStat = (s: ProfileStat, on: boolean) => {
    const next = on ? [...new Set([...settings.stat_visibility, s])] : settings.stat_visibility.filter((x) => x !== s);
    void save({ stat_visibility: next }, { stat_visibility: next });
  };

  return (
    <Section id="privacy" title="Privacy" description="Your journal itself is never shared. These settings cover only your public profile.">
      <div className="flex items-start gap-3 rounded-xl border border-line bg-surface-2 p-3 text-sm" role="status" aria-live="polite" data-testid="privacy-preview">
        <Eye className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
        <p>{describeVisibility(settings)}</p>
      </div>
      <Row label="Who can see your profile" hint="“Friends” works like private until friends arrive.">
        <Segmented
          ariaLabel="Who can see your profile"
          value={settings.profile_visibility}
          onChange={(v) => void save({ profile_visibility: v }, { profile_visibility: v })}
          options={[{ value: 'private', label: 'Only me' }, { value: 'friends', label: 'Friends' }, { value: 'public', label: 'Everyone' }]}
        />
      </Row>
      <fieldset className="space-y-3 border-b border-line pb-4" disabled={disabled || settings.profile_visibility !== 'public'}>
        <legend className="text-sm font-semibold">Stats on your public profile</legend>
        <p className="text-xs text-fg-muted">Off by default. XP, level, quests and focus are verified by the server. The achievement count is self-reported.</p>
        {STATS.map((s) => (
          <label key={s} className="flex items-center justify-between gap-4 text-sm">
            <span>{STAT_LABEL[s]}</span>
            <Switch checked={settings.stat_visibility.includes(s)} onCheckedChange={(on) => toggleStat(s, on)} aria-label={`Show ${STAT_LABEL[s].toLowerCase()}`} data-testid={`privacy-stat-${s}`} />
          </label>
        ))}
      </fieldset>
      <Row label="Show me on leaderboards" hint="Off by default. Shows your username, emblem and verified score to signed-in players. New accounts appear after 24 hours.">
        <Switch checked={settings.leaderboard_opt_in} disabled={disabled} onCheckedChange={(on) => void save({ leaderboard_opt_in: on }, { leaderboard_opt_in: on })} data-testid="privacy-leaderboard" />
      </Row>
      <Row label="Let people find me by username" hint="Search arrives with friends; this sets your choice now.">
        <Switch checked={settings.discoverable} disabled={disabled} onCheckedChange={(on) => void save({ discoverable: on }, { discoverable: on })} data-testid="privacy-discoverable" />
      </Row>
      <Row label="Friend requests from">
        <Segmented
          ariaLabel="Friend requests from"
          value={settings.friend_requests_from}
          onChange={(v) => void save({ friend_requests_from: v }, { friend_requests_from: v })}
          options={[{ value: 'everyone', label: 'Anyone' }, { value: 'nobody', label: 'No one' }]}
        />
      </Row>
      {!online && <p className="flex items-center gap-2 text-xs text-fg-muted"><CloudOff className="size-3.5" aria-hidden /> You’re offline. Changes need a connection.</p>}
    </Section>
  );
}
