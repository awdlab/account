import { describe, expect, it } from 'vitest';
import { parentDomain, safeReturn } from './sites';

const test = { hostname: 'account.example.test' };

describe('safeReturn', () => {
  it('allows https apps on the same parent domain', () => {
    expect(safeReturn('https://playdesk.example.test/auth/callback', test)).toBe('https://playdesk.example.test/auth/callback');
    expect(safeReturn('https://example.test/', test)).toBe('https://example.test/');
  });
  it('refuses other sites, look-alikes, http and non-urls', () => {
    for (const bad of [
      'https://evil.com/', 'https://example.test.evil.com/', 'https://evilexample.test/', 'http://playdesk.example.test/',
      'https://playdesk.awdlab.dev/', 'javascript:alert(1)', '/relative', '//evil.com', '', null,
    ]) expect(safeReturn(bad, test)).toBeNull();
  });
  it('allows only localhost in dev', () => {
    expect(safeReturn('http://localhost:4200/auth/callback', { hostname: 'localhost' })).toBe('http://localhost:4200/auth/callback');
    expect(safeReturn('https://playdesk.example.test/', { hostname: 'localhost' })).toBeNull();
  });
  it('parentDomain', () => {
    expect(parentDomain('account.awdlab.dev')).toBe('awdlab.dev');
    expect(parentDomain('localhost')).toBeNull();
    expect(parentDomain('127.0.0.1')).toBeNull();
  });
});
