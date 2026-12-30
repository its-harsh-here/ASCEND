import { db } from '@/db/schema';
import { exportBackup, restoreBackup, validateBackup, type BackupFile } from './backup';
import { completeQuest, createQuest, reopenQuest } from './quests';

beforeEach(async () => {
  db.close();
  await db.delete();
  await db.open();
});

describe('backups include quest completion events (#14)', () => {
  it('round-trips the completion history', async () => {
    const q = await createQuest({ title: 'A' });
    await completeQuest(q.id);
    await reopenQuest(q.id);
    const backup = await exportBackup();
    expect(backup.data.questCompletionEvents).toHaveLength(2);

    await db.questCompletionEvents.clear();
    const v = validateBackup(JSON.parse(JSON.stringify(backup)));
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    await restoreBackup(v.backup);
    const kinds = (await db.questCompletionEvents.orderBy('occurredAt').toArray()).map((e) => e.kind);
    expect(kinds).toEqual(['complete', 'reopen']);
  });

  it('restoring leaves no events from the current journal behind', async () => {
    const keep = await createQuest({ title: 'In the backup' });
    const backup = await exportBackup();
    const later = await createQuest({ title: 'Made after the backup' });
    await completeQuest(later.id);
    expect(await db.questCompletionEvents.count()).toBe(1);
    await restoreBackup(backup);
    expect(await db.questCompletionEvents.count()).toBe(0);
    expect(await db.quests.get(keep.id)).toBeTruthy();
  });

  it('a backup made before completion events existed still validates and restores', async () => {
    const q = await createQuest({ title: 'Old' });
    await completeQuest(q.id);
    const backup = (await exportBackup()) as BackupFile & { data: Record<string, unknown[]> };
    delete backup.data.questCompletionEvents;
    const v = validateBackup(JSON.parse(JSON.stringify({ ...backup, schemaVersion: 2 })));
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.warnings).toEqual([]);
    await restoreBackup(v.backup);
    expect(await db.questCompletionEvents.count()).toBe(0);
    expect((await db.quests.get(q.id))?.status).toBe('done');
  });

  it('drops events whose quest is not in the backup, and says so', async () => {
    const q = await createQuest({ title: 'A' });
    await completeQuest(q.id);
    const backup = JSON.parse(JSON.stringify(await exportBackup()));
    backup.data.questCompletionEvents.push({ eventId: 'orphan', questId: 'missing-quest', kind: 'complete', occurredAt: '2026-12-01T00:00:00.000Z' });
    const v = validateBackup(backup);
    expect(v.ok).toBe(true);
    if (!v.ok) return;
    expect(v.backup.data.questCompletionEvents).toHaveLength(1);
    expect(v.warnings.join(' ')).toMatch(/dangling/);
  });

  it('rejects malformed events', () => {
    const v = validateBackup({ format: 'ascend-backup', version: 1, schemaVersion: 3, exportedAt: '2026-12-30T00:00:00.000Z', data: { questCompletionEvents: [{ eventId: 1 }] } });
    expect(v.ok).toBe(false);
  });
});
