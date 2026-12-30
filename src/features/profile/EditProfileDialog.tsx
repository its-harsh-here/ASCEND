import { useLiveQuery } from 'dexie-react-hooks';
import { Check, Loader2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { AVATARS, Avatar } from '@/components/game/Avatar';
import { Button } from '@/components/ui/button';
import { Dialog } from '@/components/ui/dialog';
import { Field, Input, Select, Textarea } from '@/components/ui/primitives';
import { changeUsername, ProfileUpdateError, updateProfile, usernameSchema, type PublicProfile } from '@/cloud/profile';
import { db } from '@/db/schema';
import { ACHIEVEMENTS } from '@/domain/achievements';
import { cn } from '@/lib/utils';
import { ProfileCard } from './ProfileCard';

let regionCache: { code: string; name: string }[] | null = null;
/** Every ISO 3166 region the browser can name, sorted by name — no hard-coded list to go stale. */
function regions(): { code: string; name: string }[] {
  if (regionCache) return regionCache;
  const dn = new Intl.DisplayNames(undefined, { type: 'region', fallback: 'none' });
  const out: { code: string; name: string }[] = [];
  for (let a = 65; a <= 90; a++) for (let b = 65; b <= 90; b++) {
    const code = String.fromCharCode(a, b);
    const name = dn.of(code);
    if (name && name !== code && !['EU', 'EZ', 'UN', 'QO', 'XA', 'XB', 'ZZ'].includes(code)) out.push({ code, name });
  }
  regionCache = out.sort((x, y) => x.name.localeCompare(y.name));
  return regionCache;
}

const COOLDOWN_DAYS = 30;

export function EditProfileDialog({ open, onOpenChange, profile, onSaved }: { open: boolean; onOpenChange: (o: boolean) => void; profile: PublicProfile; onSaved: (p: PublicProfile) => void }) {
  const unlocked = useLiveQuery(() => db.achievements.toArray(), []);
  const [displayName, setDisplayName] = useState(profile.display_name);
  const [avatarId, setAvatarId] = useState(profile.avatar_id);
  const [bio, setBio] = useState(profile.bio ?? '');
  const [country, setCountry] = useState(profile.country ?? '');
  const [showcase, setShowcase] = useState<string[]>(profile.showcase);
  const [username, setUsername] = useState(profile.username);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const changedAt = profile.settings?.username_changed_at;
  const nextChange = changedAt ? new Date(Date.parse(changedAt) + COOLDOWN_DAYS * 86_400_000) : null;
  const usernameLocked = !!nextChange && nextChange.getTime() > Date.now();
  const unlockedDefs = useMemo(() => {
    const have = new Set((unlocked ?? []).map((u) => u.id));
    return ACHIEVEMENTS.filter((a) => have.has(a.id));
  }, [unlocked]);

  const toggle = (id: string) => setShowcase((s) => (s.includes(id) ? s.filter((x) => x !== id) : s.length >= 5 ? s : [...s, id]));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      let p = await updateProfile({ display_name: displayName, avatar_id: avatarId, bio, country: country || null, showcase_achievements: showcase });
      if (username !== profile.username) p = await changeUsername(username);
      if (p) onSaved(p);
      onOpenChange(false);
    } catch (e) {
      setError(e instanceof ProfileUpdateError ? e.message : 'Something went wrong. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const usernameValid = usernameSchema.safeParse(username).success;
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="Edit profile"
      size="xl"
      footer={
        <>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" onClick={() => void save()} disabled={saving || !displayName.trim() || !usernameValid || bio.length > 280} data-testid="profile-save">
            {saving && <Loader2 className="animate-spin" />} Save profile
          </Button>
        </>
      }
    >
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
        <div className="space-y-4">
          <Field label="Display name" htmlFor="pe-name"><Input id="pe-name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={40} /></Field>
          <Field label="Username" htmlFor="pe-username" hint={usernameLocked ? `You can change it again on ${nextChange!.toLocaleDateString()}.` : `Lowercase letters, numbers and underscores. You can change it once every ${COOLDOWN_DAYS} days.`}>
            <Input id="pe-username" value={username} onChange={(e) => setUsername(e.target.value.toLowerCase())} maxLength={20} disabled={usernameLocked} />
          </Field>
          <Field label="Bio" htmlFor="pe-bio" hint={`${bio.length}/280`}>
            <Textarea id="pe-bio" value={bio} onChange={(e) => setBio(e.target.value)} maxLength={280} data-testid="profile-bio-input" />
          </Field>
          <Field label="Country" htmlFor="pe-country">
            <Select id="pe-country" value={country} onChange={(e) => setCountry(e.target.value)}>
              <option value="">Don’t show</option>
              {regions().map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}
            </Select>
          </Field>
          <fieldset>
            <legend className="mb-2 text-[0.78rem] font-semibold text-fg-muted">Emblem</legend>
            <div className="flex flex-wrap gap-2">
              {AVATARS.map((a) => (
                <button key={a.id} type="button" onClick={() => setAvatarId(a.id)} aria-pressed={avatarId === a.id} aria-label={a.name} className={cn('rounded-xl p-1.5', avatarId === a.id ? 'bg-surface-3 ring-1 ring-accent' : 'hover:bg-surface-2')}>
                  <Avatar id={a.id} size={40} glow={false} decorative />
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset>
            <legend className="mb-1 text-[0.78rem] font-semibold text-fg-muted">Showcase ({showcase.length}/5)</legend>
            {unlockedDefs.length === 0 ? (
              <p className="text-xs text-fg-muted">Unlock achievements to show them here.</p>
            ) : (
              <div className="flex flex-wrap gap-1.5" data-testid="showcase-picker">
                {unlockedDefs.map((a) => {
                  const on = showcase.includes(a.id);
                  return (
                    <button key={a.id} type="button" aria-pressed={on} onClick={() => toggle(a.id)} disabled={!on && showcase.length >= 5}
                      className={cn('flex items-center gap-1 rounded-full border px-3 py-1 text-xs font-semibold transition disabled:opacity-50', on ? 'border-accent bg-[color-mix(in_oklab,var(--accent)_14%,transparent)]' : 'border-line-strong text-fg-muted')}>
                      {on && <Check className="size-3" aria-hidden />} {a.title}
                    </button>
                  );
                })}
              </div>
            )}
          </fieldset>
          {error && <p role="alert" className="text-sm text-crimson">{error}</p>}
        </div>
        <div>
          <p className="mb-2 text-[0.78rem] font-semibold text-fg-muted">Preview</p>
          <ProfileCard profile={{ ...profile, display_name: displayName || profile.display_name, avatar_id: avatarId, bio, country: country || undefined, showcase, username }} />
        </div>
      </div>
    </Dialog>
  );
}
