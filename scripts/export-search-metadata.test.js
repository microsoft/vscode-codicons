const assert = require('node:assert/strict');
const { test } = require('node:test');
const { exportSearchMetadata } = require('./export-search-metadata');

test('exports aliases and all searchable metadata by codepoint', () => {
    const result = exportSearchMetadata(
        { 60000: ['add', 'plus'] },
        { add: { tags: ['plus', 'create'], category: 'action', description: 'Add an item' } }
    );
    assert.ok(result.includes("'\\\\ea60': ['add', 'plus', 'create', 'action', 'Add an item']"));
});

test('escapes search terms in generated TypeScript', () => {
    const description = `A user's "icon" \\ label`;
    const result = exportSearchMetadata(
        { 60000: ['add'] },
        { add: { tags: ['create'], category: 'action', description } }
    );
    const code = result.replace('export const codiconSearchTerms: Readonly<Record<string, readonly string[]>> =', 'return');
    assert.equal(new Function(code)()['\\ea60'].at(-1), description);
});

test('rejects missing, ambiguous, or invalid metadata', () => {
    const entry = { tags: ['create'], category: 'action', description: 'Add an item' };
    assert.throws(() => exportSearchMetadata({ 60000: ['add'] }, {}), /Expected one metadata entry/);
    assert.throws(() => exportSearchMetadata({ 60000: ['add', 'plus'] }, { add: entry, plus: entry }), /Expected one metadata entry/);
    assert.throws(() => exportSearchMetadata({ 60000: ['add'] }, { add: { ...entry, tags: [1] } }), /Invalid metadata/);
});
