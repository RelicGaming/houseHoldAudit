import { describe, expect, it } from 'vitest';
import { auditQuery, chainWarning, changeRows } from '../src/audit-view.js';
import { screenFor } from '../src/screens.js';

describe('filters as a query', () => {
  it('leaves out what was left blank', () => {
    expect(auditQuery({ from: '2026-11-01', to: '', actor: ' sam ', action: '' })).toBe(
      '?from=2026-11-01&actor=sam',
    );
  });

  it('is empty without filters', () => {
    expect(auditQuery({})).toBe('');
  });

  it('can ask for the page before an entry', () => {
    expect(auditQuery({ actor: 'sam' }, 41)).toBe('?actor=sam&before=41');
  });
});

describe('showing what changed', () => {
  it('lines up before and after, field by field', () => {
    expect(
      changeRows({
        before: { role: 'member', status: 'active' },
        after: { role: 'admin', status: 'active' },
      }),
    ).toEqual([
      { field: 'role', before: 'member', after: 'admin' },
      { field: 'status', before: 'active', after: 'active' },
    ]);
  });

  it('shows a new record as nothing before', () => {
    expect(changeRows({ before: null, after: { name: 'Home' } })).toEqual([
      { field: 'name', before: '', after: 'Home' },
    ]);
  });

  it('writes lists and objects out in full', () => {
    expect(changeRows({ before: null, after: { shares: { a: 1 } } })[0]!.after).toBe('{"a":1}');
  });

  it('has nothing to show for sign-ins', () => {
    expect(changeRows({ before: null, after: null })).toEqual([]);
  });
});

describe('the audit screen', () => {
  it('is for every member', () => {
    const user = {
      id: '1',
      username: 'sam',
      displayName: 'Sam',
      role: 'member' as const,
      totpEnabled: false,
    };
    expect(screenFor({ path: '/audit', setupRequired: false, user })).toBe('audit');
  });
});

describe('the warning banner', () => {
  it('is silent until a check has failed', () => {
    expect(chainWarning(null)).toBeNull();
    expect(chainWarning({ ok: null, problemSeq: null })).toBeNull();
    expect(chainWarning({ ok: true, problemSeq: null })).toBeNull();
  });

  it('names the first entry that does not check out', () => {
    expect(chainWarning({ ok: false, problemSeq: 12 })).toMatch(/entry #12/);
  });
});
