import { describeVisibility } from './profile';

describe('privacy preview wording', () => {
  it('private and friends are both private for now', () => {
    expect(describeVisibility({ profile_visibility: 'private', stat_visibility: ['quests'] })).toBe('Only you can see your profile.');
    expect(describeVisibility({ profile_visibility: 'friends', stat_visibility: [] })).toMatch(/^Only you can see your profile for now/);
  });
  it('public lists exactly the shared stats, in plain English', () => {
    expect(describeVisibility({ profile_visibility: 'public', stat_visibility: [] })).toMatch(/Your stats stay private\.$/);
    expect(describeVisibility({ profile_visibility: 'public', stat_visibility: ['quests'] })).toMatch(/plus quests completed\.$/);
    expect(describeVisibility({ profile_visibility: 'public', stat_visibility: ['focus', 'level', 'quests'] })).toMatch(/plus level and xp, quests completed and focus time\.$/);
  });
});
