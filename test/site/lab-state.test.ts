import { describe, expect, it } from 'vitest';
import { caughtAfterMs, checkState, EVENT_TEXT, labSummary, type CheckState, type LabCheck } from '../../src/site/lab.js';

const fault = { name: 'payment-failure', switchLabel: 'Make payments fail' };

describe('checkState', () => {
  const cases: [Pick<LabCheck, 'status' | 'fault' | 'faultOn'>, CheckState][] = [
    [{ status: 'violated', fault, faultOn: true }, 'broken'],
    [{ status: 'violated', fault, faultOn: false }, 'recovering'],
    // With no fault behind it, an open Violation stays broken until it closes.
    [{ status: 'violated', faultOn: false }, 'broken'],
    [{ status: 'alive', fault, faultOn: true }, 'breaking'],
    [{ status: 'waiting', fault, faultOn: true }, 'breaking'],
    [{ status: 'alive', fault, faultOn: false }, 'healthy'],
    [{ status: 'alive', faultOn: false }, 'healthy'],
    [{ status: 'waiting', fault, faultOn: false }, 'waiting'],
    [{ status: 'waiting', faultOn: false }, 'waiting'],
  ];
  it.each(cases)('%o is %s', (check, state) => {
    expect(checkState(check)).toBe(state);
  });
});

describe('labSummary', () => {
  it('counts each state and every watched check, waiting ones included', () => {
    const states: CheckState[] = ['healthy', 'healthy', 'breaking', 'broken', 'recovering', 'waiting'];
    expect(labSummary(states.map((state) => ({ state })))).toEqual({
      healthy: 2,
      breaking: 1,
      broken: 1,
      recovering: 1,
      watched: 6,
    });
  });
});

describe('caughtAfterMs', () => {
  it('is the open time less the fault-on time when the Violation opened while the fault was on', () => {
    expect(caughtAfterMs(16_000, { onAt: 1000 })).toBe(15_000);
    expect(caughtAfterMs(16_000, { onAt: 1000, offAt: 20_000 })).toBe(15_000);
  });
  it('is null with no open Violation, no fault-on, or a Violation opened outside the fault period', () => {
    expect(caughtAfterMs(undefined, { onAt: 1000 })).toBeNull();
    expect(caughtAfterMs(16_000, undefined)).toBeNull();
    expect(caughtAfterMs(500, { onAt: 1000 })).toBeNull();
    expect(caughtAfterMs(1000, { onAt: 1000 })).toBeNull();
    expect(caughtAfterMs(25_000, { onAt: 1000, offAt: 20_000 })).toBeNull();
  });
});

describe('EVENT_TEXT', () => {
  it('builds one sentence per Event_Kind', () => {
    expect(EVENT_TEXT.faultOn('Make payments fail')).toBe('"Make payments fail" was switched on from the site');
    expect(EVENT_TEXT.faultOff('Make payments fail')).toBe('"Make payments fail" was switched off');
    expect(EVENT_TEXT.faultAutoOff('Make payments fail', 120_000)).toBe(
      '"Make payments fail" was switched off automatically after 120 s',
    );
    expect(EVENT_TEXT.violationOpened('Card payments', 16_400)).toBe('SpecHunter caught Card payments breaking (16 s)');
    expect(EVENT_TEXT.violationOpened('Card payments', undefined)).toBe('SpecHunter caught Card payments breaking');
    expect(EVENT_TEXT.violationClosed('Card payments')).toBe('Card payments recovered');
    expect(EVENT_TEXT.huntStarted(1)).toBe('SpecHunter started watching 1 requirement');
    expect(EVENT_TEXT.huntStarted(3)).toBe('SpecHunter started watching 3 requirements');
  });
});
