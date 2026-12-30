import { Loader2, MonitorSmartphone, RefreshCcw } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { isSyncedDb } from '@/db/schema';
import { syncNow } from '@/sync/runtime';

/**
 * #18: shown while an account journal is still empty (onboarding). If the account is already used on another
 * device that hasn't synced yet, this device's first pull found nothing — this explains it and offers a re-check.
 * The app also re-checks every 10 s on its own (useAccountsBoot); when the journal arrives, onboarding is skipped.
 */
export function RestoreHint() {
  const [busy, setBusy] = useState(false);
  if (!isSyncedDb()) return null;
  return (
    <div className="mx-auto mb-5 flex max-w-xl items-start gap-3 rounded-xl border border-line bg-surface p-3 text-left text-sm" role="note" data-testid="restore-hint">
      <MonitorSmartphone className="mt-0.5 size-4 shrink-0 text-accent" aria-hidden />
      <div className="flex-1">
        <p className="font-semibold">Already use Ascend on another device?</p>
        <p className="text-fg-muted">Open it while online so it syncs. This device checks every few seconds and switches to your journal as soon as it arrives — no need to set up again.</p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        disabled={busy}
        onClick={() => {
          setBusy(true);
          void syncNow().finally(() => setBusy(false));
        }}
        data-testid="restore-check"
      >
        {busy ? <Loader2 className="animate-spin" /> : <RefreshCcw />} Check again
      </Button>
    </div>
  );
}
