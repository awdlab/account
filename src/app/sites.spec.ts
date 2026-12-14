import { describe, expect, it } from 'vitest';
import { parentDomain, safeReturn } from './sites';

const site = { hostname: 'account.awdlab.dev' };

describe('safeReturn', () => {
  it('allows https apps on the same parent domain', () => {
    expect(safeReturn('https://playdesk.awdlab.dev/auth/callback', site)).toBe('https://playdesk.awdlab.dev/auth/callback');
    expect(safeReturn('https://awdlab.dev/', site)).toBe('https://awdlab.dev/');
  });
  it('refuses other sites, look-alikes, http and non-urls', () => {
    for (const bad of [
      'https://evil.com/', 'https://awdlab.dev.evil.com/', 'https://evilawdlab.dev/', 'http://playdesk.awdlab.dev/',
      'https://playdesk.example.dev/', 'javascript:alert(1)', '/relative', '//evil.com', '', null,
    ]) expect(safeReturn(bad, site)).toBeNull();
  });
  it('allows only localhost in dev', () => {
    expect(safeReturn('http://localhost:4200/auth/callback', { hostname: 'localhost' })).toBe('http://localhost:4200/auth/callback');
    expect(safeReturn('https://playdesk.awdlab.dev/', { hostname: 'localhost' })).toBeNull();
  });
  it('parentDomain', () => {
    expect(parentDomain('account.awdlab.dev')).toBe('awdlab.dev');
    expect(parentDomain('localhost')).toBeNull();
    expect(parentDomain('127.0.0.1')).toBeNull();
  });
});
