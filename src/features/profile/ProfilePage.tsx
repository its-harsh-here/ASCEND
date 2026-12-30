import { CloudOff, Copy, Lock, Pencil, Settings2 } from 'lucide-react';
import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { Navigate, useParams } from 'react-router-dom';
import { Button, LinkButton } from '@/components/ui/button';
import { PageHeader, Panel, Skeleton } from '@/components/ui/primitives';
import { accountsAvailable } from '@/cloud/config';
import { getProfile, type PublicProfile } from '@/cloud/profile';
import { useSession } from '@/cloud/session';
import { useOnline } from '@/hooks/useOnline';
import { useUI } from '@/store/ui';
import { EditProfileDialog } from './EditProfileDialog';
import { ProfileCard } from './ProfileCard';

/** #/profile (your own) and #/u/:username (anyone's, as far as their privacy settings allow). */
export default function ProfilePage() {
  const params = useParams();
  const ownUsername = useSession((s) => s.profile?.username ?? null);
  const status = useSession((s) => s.status);
  const online = useOnline();
  const toast = useUI((s) => s.toast);
  const username = params.username ?? ownUsername;
  const [profile, setProfile] = useState<PublicProfile | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [editing, setEditing] = useState(false);

  const load = useCallback(async () => {
    if (!username) return;
    setFailed(false);
    try {
      setProfile(await getProfile(username));
    } catch {
      setFailed(true);
    }
  }, [username]);
  useEffect(() => {
    setProfile(undefined);
    void load();
  }, [load]);

  if (!accountsAvailable()) return <Navigate to="/" replace />;
  if (status !== 'signed-in') {
    return <Notice icon={<Lock />} title="Sign in to see profiles" body="Profiles belong to accounts. Sign in from Settings → Account." />;
  }
  if (!username) {
    return <Notice icon={<Settings2 />} title="Choose a username first" body="Your profile is built on your username. Pick one in Settings → Account." action={<LinkButton to="/settings">Open Settings</LinkButton>} />;
  }
  if (failed || (!online && profile === undefined)) {
    return <Notice icon={<CloudOff />} title="Profiles need a connection" body="Reconnect to load this profile. Your own journal keeps working offline." action={<Button onClick={() => void load()}>Try again</Button>} />;
  }
  if (profile === undefined) {
    return (
      <div className="mx-auto max-w-3xl space-y-4" aria-busy="true" role="status" aria-label="Loading profile">
        <Skeleton className="h-48" />
        <Skeleton className="h-28" />
      </div>
    );
  }
  if (profile === null) {
    return <Notice icon={<Lock />} title="This profile is private or doesn’t exist" body={`There’s no profile you can see at @${username}.`} />;
  }

  return (
    <div className="mx-auto max-w-3xl">
      <PageHeader
        eyebrow={profile.is_own ? 'Your profile' : 'Player'}
        title={profile.is_own ? 'Profile' : `@${profile.username}`}
        description={profile.is_own ? 'This is what you see. Settings → Privacy decides what others see.' : undefined}
        actions={
          profile.is_own ? (
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => setEditing(true)} disabled={!online} data-testid="profile-edit"><Pencil /> Edit profile</Button>
              <LinkButton to="/settings" variant="ghost"><Settings2 /> Privacy</LinkButton>
              <Button variant="ghost" onClick={() => void navigator.clipboard?.writeText(`${location.origin}${import.meta.env.BASE_URL}#/u/${profile.username}`).then(() => toast({ title: 'Profile link copied' }))}>
                <Copy /> Copy link
              </Button>
            </div>
          ) : undefined
        }
      />
      <ProfileCard profile={profile} />
      {profile.is_own && editing && (
        <EditProfileDialog open={editing} onOpenChange={setEditing} profile={profile} onSaved={(p) => { setProfile(p); useSession.setState((s) => (s.profile ? { profile: { ...s.profile, username: p.username, display_name: p.display_name, avatar_id: p.avatar_id } } : {})); }} />
      )}
    </div>
  );
}

function Notice({ icon, title, body, action }: { icon: ReactNode; title: string; body: string; action?: ReactNode }) {
  return (
    <Panel className="mx-auto max-w-lg p-8 text-center" data-testid="profile-notice">
      <div className="mx-auto mb-3 grid size-10 place-items-center rounded-full bg-surface-2 text-fg-muted [&_svg]:size-5">{icon}</div>
      <h1 className="font-display text-xl font-semibold">{title}</h1>
      <p className="mt-2 text-sm text-fg-muted">{body}</p>
      {action && <div className="mt-4">{action}</div>}
    </Panel>
  );
}
