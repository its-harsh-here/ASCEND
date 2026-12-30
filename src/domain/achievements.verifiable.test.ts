import { ACHIEVEMENTS, isVerifiable, VERIFIABLE_METRICS } from './achievements';

describe('verifiable achievements (P4-02)', () => {
  it('classifies every achievement explicitly by its metric', () => {
    const metrics = new Set(ACHIEVEMENTS.map((a) => a.metric));
    const notVerifiable = [...metrics].filter((m) => !VERIFIABLE_METRICS.has(m)).sort();
    // A new metric must be classified on purpose: add it to VERIFIABLE_METRICS (and Phase 5's verification) or here.
    const SELF_REPORTED = ['campaignsCompleted', 'longestCompletedCampaignDays', 'onTimeCompletions', 'reviewsWritten', 'rewardsRedeemed', 'skillsMastered'];
    for (const m of notVerifiable) expect(SELF_REPORTED).toContain(m);
  });
  it('quest, focus, streak and XP achievements are verifiable; campaign and review ones are not', () => {
    const byId = new Map(ACHIEVEMENTS.map((a) => [a.id, a]));
    expect(isVerifiable(byId.get('first-quest')!)).toBe(true);
    expect(isVerifiable(byId.get('streak-7')!)).toBe(true);
    expect(isVerifiable(byId.get('focus-60')!)).toBe(true);
    expect(isVerifiable(byId.get('xp-1000')!)).toBe(true);
    const campaign = ACHIEVEMENTS.find((a) => a.metric === 'campaignsCompleted');
    if (campaign) expect(isVerifiable(campaign)).toBe(false);
  });
});
