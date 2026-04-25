/**
 * Camera permissions tests.
 *
 * normalizeExpoStatus is the most testable bit — it has zero deps and
 * directly encodes the iOS/Android branching logic.
 */

import {
  normalizeExpoStatus,
  makeFakePermissions,
} from '@/permissions/cameraPermissions';

describe('normalizeExpoStatus', () => {
  it('granted → granted', () => {
    expect(normalizeExpoStatus('granted', true)).toBe('granted');
    expect(normalizeExpoStatus('granted', false)).toBe('granted');
  });

  it('undetermined → unknown', () => {
    expect(normalizeExpoStatus('undetermined', true)).toBe('unknown');
  });

  it('denied + canAskAgain → denied (re-promptable)', () => {
    expect(normalizeExpoStatus('denied', true)).toBe('denied');
  });

  it('denied + !canAskAgain → blocked (must use Settings)', () => {
    expect(normalizeExpoStatus('denied', false)).toBe('blocked');
  });
});

describe('makeFakePermissions (test factory)', () => {
  it('string form returns a fixed status from check + request', async () => {
    const fake = makeFakePermissions('granted');
    expect(await fake.check()).toBe('granted');
    expect(await fake.request()).toBe('granted');
  });

  it('script form walks through onRequest queue', async () => {
    const fake = makeFakePermissions({
      onCheck: 'unknown',
      onRequest: ['denied', 'granted'],
    });
    expect(await fake.check()).toBe('unknown');
    expect(await fake.request()).toBe('denied');
    expect(await fake.request()).toBe('granted');
    // Exhausted queue defaults to 'granted'
    expect(await fake.request()).toBe('granted');
  });

  it('counts settings opens', async () => {
    const fake = makeFakePermissions('blocked');
    await fake.openSettings();
    await fake.openSettings();
    expect(fake.settingsOpened()).toBe(2);
  });
});
