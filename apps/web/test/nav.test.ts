import { describe, expect, it } from 'vitest';
import { isOn, moreLinks, noteProjects, PHONE_TABS, titleFor, TOP_NAV } from '../src/nav.js';
import { screenFor } from '../src/screens.js';

const labels = (items: { label: string }[]) => items.map((i) => i.label);

describe('moving around', () => {
  it('gives phones five bottom tabs, the last one for everything else', () => {
    expect(labels(PHONE_TABS)).toEqual(['Home', 'Bills', 'Projects', 'Money', 'More']);
  });

  it('keeps the audit log in the top bar on wider screens', () => {
    expect(labels(TOP_NAV)).toEqual(['Home', 'Bills', 'Projects', 'Money', 'House hunt', 'Audit']);
  });

  it.each([
    ['/', '/', true],
    ['/', '/bills', false],
    ['/projects', '/projects/0199', true],
    ['/money', '/mortgage', true],
    ['/money', '/contributions', true],
    ['/more', '/audit', true],
    ['/more', '/settings', true],
    ['/more', '/admin', true],
    ['/more', '/money', false],
    ['/more', '/listings/abc', true],
    ['/listings', '/listings/abc', true],
  ])('marks %s as the current place on %s: %s', (tab, path, expected) => {
    expect(isOn(tab, path)).toBe(expected);
  });

  it('offers the admin page under More to admins only', () => {
    expect(labels(moreLinks('member'))).toEqual(['House hunt', 'Audit log', 'Settings']);
    expect(labels(moreLinks('admin'))).toEqual(['House hunt', 'Audit log', 'Settings', 'Admin']);
  });

  it.each([
    ['/more', 'more'],
    ['/add', 'add'],
  ])('has a screen at %s', (path, screen) => {
    const user = { id: '1', username: 's', displayName: 'S', role: 'member' as const };
    expect(screenFor({ path, setupRequired: false, user: { ...user, totpEnabled: false } })).toBe(
      screen,
    );
  });
});

describe('adding a note from anywhere', () => {
  it('offers the projects still in play', () => {
    const projects = [
      { id: '1', title: 'Deck', status: 'open' },
      { id: '2', title: 'Old shed', status: 'archived' },
      { id: '3', title: 'TV', status: 'draft' },
    ];
    expect(noteProjects(projects).map((p) => p.title)).toEqual(['Deck', 'TV']);
  });
});

describe('the title of the tab', () => {
  it.each([
    ['home', 'Home · Demo household'],
    ['bills', 'Bills · Demo household'],
    ['add', 'Quick add · Demo household'],
    ['sign-in', 'Sign in · Demo household'],
    ['loading', 'Demo household'],
  ] as const)('names the %s screen', (screen, title) => {
    expect(titleFor(screen, 'Demo household')).toBe(title);
  });
});
