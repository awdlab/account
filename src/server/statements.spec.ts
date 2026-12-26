import { connect } from '@tursodatabase/database';
import { expect, it, vi } from 'vitest';
import { statements } from './statements';

async function open(max?: number) {
  const conn = await connect(':memory:');
  await conn.exec('CREATE TABLE t (id INTEGER PRIMARY KEY, name TEXT UNIQUE)');
  const prepare = vi.spyOn(conn, 'prepare');
  return { conn, s: statements(conn, max), prepared: () => prepare.mock.calls.length };
}

it('prepares each SQL text once, also in transactions', async () => {
  const { s, prepared } = await open();
  for (let i = 0; i < 20; i++) {
    await s.run('BEGIN');
    expect((await s.run('INSERT INTO t(name) VALUES (?)', `n${i}`)).changes).toBe(1);
    expect(await s.get('SELECT name FROM t WHERE name = ?', `n${i}`)).toEqual({ name: `n${i}` });
    expect(await s.all('SELECT id FROM t')).toHaveLength(i + 1);
    await s.run('COMMIT');
  }
  expect(prepared()).toBe(5);
});

it('keeps no parameters, rows or errors from the call before', async () => {
  const { s } = await open();
  const insert = 'INSERT INTO t(name) VALUES (?)', echo = 'SELECT ? AS v';
  await s.run(insert, 'a');
  await expect(s.run(insert, 'a')).rejects.toThrow();
  await s.run(insert, 'b');
  expect(await s.all('SELECT name FROM t ORDER BY id')).toEqual([{ name: 'a' }, { name: 'b' }]);
  expect(await s.get(echo, 1)).toEqual({ v: 1 });
  expect(await s.get(echo, null)).toEqual({ v: null });
  expect(await Promise.all([1, 2, 3].map(n => s.get(echo, n)))).toEqual([{ v: 1 }, { v: 2 }, { v: 3 }]);
});

it('a changed table is read with its new columns', async () => {
  const { s } = await open();
  await s.run('INSERT INTO t(name) VALUES (?)', 'a');
  expect(await s.get('SELECT * FROM t')).toEqual({ id: 1, name: 'a' });
  await s.run('ALTER TABLE t ADD COLUMN extra TEXT');
  expect(await s.get('SELECT * FROM t')).toEqual({ id: 1, name: 'a', extra: null });
});

it('forgets the statement unused for longest beyond the limit', async () => {
  const { s, prepared } = await open(2);
  for (const n of [1, 2, 1, 3, 1]) expect(await s.get(`SELECT ${n} AS v`)).toEqual({ v: n });
  expect(prepared()).toBe(3);
  await s.get('SELECT 2 AS v');
  expect(prepared()).toBe(4);
});
