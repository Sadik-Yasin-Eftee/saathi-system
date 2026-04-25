import { t, tBoth } from '@/i18n/strings';

describe('i18n', () => {
  it('returns Bangla for bn', () => {
    expect(t('app_name', 'bn')).toBe('সাথী');
  });

  it('returns English for en', () => {
    expect(t('app_name', 'en')).toBe('Saathi');
  });

  it('exposes both translations from tBoth', () => {
    const both = tBoth('perm_title');
    expect(both.bn).toBeTruthy();
    expect(both.en).toBeTruthy();
    expect(both.bn).not.toBe(both.en);
  });

  it('falls back to the key string for unknown keys (and warns in dev)', () => {
    // We've muted [i18n] warnings in jest.setup.ts so this is silent
    expect(t('totally_made_up_key' as never, 'en')).toBe('totally_made_up_key');
  });
});
