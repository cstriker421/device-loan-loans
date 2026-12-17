import { test } from 'node:test';
import { strict as assert } from 'node:assert';
import { correlationIdOf } from './correlation';

test('a plain correlation id from the caller is kept', () => {
  assert.equal(correlationIdOf('3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90'), '3f2a9c1e-5b7d-4e8a-9c21-7d4e5f6a8b90');
});

test('a missing, long or unsafe correlation id is replaced with a new one', () => {
  for (const header of [null, '', 'a'.repeat(65), 'abc\ninjected', 'abc"def']) {
    const id = correlationIdOf(header);
    assert.notEqual(id, header);
    assert.match(id, /^[0-9a-f-]{36}$/);
  }
});
