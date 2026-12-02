const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ts = require('typescript');

require.extensions['.ts'] = (module, filename) => {
  const source = fs.readFileSync(filename, 'utf8');
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  module._compile(output, filename);
};

const { filterPastBuckets } = require('../src/utils/bucketHistory.ts');
const bucketPolicySql = fs.readFileSync(
  path.join(__dirname, '../supabase/migrations/20261119000000_stage2_buckets_schema.sql'),
  'utf8'
);
const lifecycleSql = fs.readFileSync(
  path.join(__dirname, '../supabase/migrations/20261130000000_collection_sharing_completion_lifecycle.sql'),
  'utf8'
);

const NOW = Date.UTC(2026, 11, 2, 12, 0, 0);

function bucket(id, status, expiresAt) {
  return { id, status, expires_at: expiresAt };
}

test('history includes completed collections even before their expiry timestamp', () => {
  const completed = bucket('completed', 'completed', new Date(NOW + 60_000).toISOString());
  assert.deepEqual(filterPastBuckets([completed], NOW), [completed]);
});

test('history includes expired collections only after their expiry timestamp', () => {
  const expired = bucket('expired', 'expired', new Date(NOW - 60_000).toISOString());
  const incorrectlyExpired = bucket('future-expired', 'expired', new Date(NOW + 60_000).toISOString());

  assert.deepEqual(filterPastBuckets([expired, incorrectlyExpired], NOW), [expired]);
});

test('history excludes active, completion-pending, and deleting collections even when expiry passed', () => {
  const past = new Date(NOW - 60_000).toISOString();
  const buckets = [
    bucket('active', 'active', past),
    bucket('pending', 'completion_pending', past),
    bucket('deleting', 'deleting', past),
  ];

  assert.deepEqual(filterPastBuckets(buckets, NOW), []);
});

test('an empty filtered result remains empty for the Past Collections empty state', () => {
  assert.deepEqual(filterPastBuckets([], NOW), []);
});

test('existing bucket RLS allows owners and active members to read visible collections', () => {
  const bucketPolicy = bucketPolicySql.match(
    /CREATE POLICY "Users can view buckets they own or belong to"[\s\S]*?;/
  )?.[0];
  const memberHelper = lifecycleSql.match(
    /CREATE OR REPLACE FUNCTION public\.is_bucket_member[\s\S]*?\$\$;/
  )?.[0];

  assert.ok(bucketPolicy);
  assert.match(bucketPolicy, /created_by = auth\.uid\(\)/);
  assert.match(bucketPolicy, /public\.is_bucket_member\(id, auth\.uid\(\)\)/);
  assert.ok(memberHelper);
  assert.match(memberHelper, /user_id = p_user_id\s+AND active = TRUE/);
});
