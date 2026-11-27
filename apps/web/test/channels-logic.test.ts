import { describe, expect, it } from 'vitest';
import { channelBody, EVENT_LABELS, withChoice, whoFor } from '../src/channels-logic.js';

const typed = {
  type: 'ntfy',
  name: ' Household ',
  userId: '',
  serverUrl: ' https://ntfy.example ',
  topic: ' house ',
  token: '',
  webhookId: 'left over',
};

describe('adding a channel', () => {
  it('sends only what the type needs, with an empty token left out', () => {
    expect(channelBody(typed)).toEqual({
      type: 'ntfy',
      name: 'Household',
      userId: null,
      serverUrl: 'https://ntfy.example',
      topic: 'house',
    });
    expect(channelBody({ ...typed, token: 'tk_1', userId: 'u1' })).toMatchObject({
      token: 'tk_1',
      userId: 'u1',
    });
  });

  it('sends the webhook id for Home Assistant', () => {
    expect(channelBody({ ...typed, type: 'home_assistant', webhookId: ' abc ' })).toEqual({
      type: 'home_assistant',
      name: 'Household',
      userId: null,
      serverUrl: 'https://ntfy.example',
      webhookId: 'abc',
    });
  });

  it('says who a channel is for', () => {
    const people = [{ id: 'u1', displayName: 'Sam' }];
    expect(whoFor(null, people)).toBe('Everyone');
    expect(whoFor('u1', people)).toBe('Sam');
    expect(whoFor('gone', people)).toBe('Someone');
  });
});

describe('choosing where you are told', () => {
  it('names every kind of notification', () => {
    expect(Object.keys(EVENT_LABELS)).toHaveLength(7);
  });

  it('changes one tick and leaves the rest', () => {
    const prefs = [
      { event: 'bill_due', inApp: true, ntfy: true, homeAssistant: true },
      { event: 'bill_overdue', inApp: true, ntfy: true, homeAssistant: true },
    ] as const;
    expect(withChoice([...prefs], 'bill_due', 'ntfy', false)).toEqual([
      { event: 'bill_due', inApp: true, ntfy: false, homeAssistant: true },
      prefs[1],
    ]);
  });
});
