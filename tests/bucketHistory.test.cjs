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
const projectRoot = process.cwd();
const bucketPolicySql = fs.readFileSync(
  path.join(projectRoot, 'supabase/migrations/20261119000000_stage2_buckets_schema.sql'),
  'utf8'
);
const lifecycleSql = fs.readFileSync(
  path.join(projectRoot, 'supabase/migrations/20261130000000_collection_sharing_completion_lifecycle.sql'),
  'utf8'
);
const bucketServiceSource = fs.readFileSync(
  path.join(projectRoot, 'src/services/bucket.ts'),
  'utf8'
);
const homeSource = fs.readFileSync(
  path.join(projectRoot, 'src/app/(tabs)/index.tsx'),
  'utf8'
);
const sharedWorkerSource = fs.readFileSync(
  path.join(projectRoot, 'worker/src/index.ts'),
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

test('history query fetches terminal and terminal-cleanup rows before filtering', () => {
  assert.match(bucketServiceSource, /\.in\('status', \['completed', 'expired', 'deleting'\]\)/);
  assert.match(bucketServiceSource, /filterPastBuckets\(\(data as Bucket\[\]\) \|\| \[\]\)/);
});

test('Home query is owner-only and includes the completion-pending window', () => {
  const homeQuery = bucketServiceSource.match(/export async function getActiveBuckets[\s\S]*?\n\}/)?.[0];
  assert.ok(homeQuery);
  assert.match(homeQuery, /\.eq\('created_by', user\.id\)/);
  assert.match(homeQuery, /\.in\('status', \['active', 'completion_pending'\]\)/);
  assert.match(homeSource, /getActiveBuckets\(\)/);
});

test('Shared requires active membership and excludes owner and terminal statuses', () => {
  const sharedRoute = sharedWorkerSource.match(/if \(path === '\/buckets\/shared'[\s\S]*?\n      \}/)?.[0];
  assert.ok(sharedRoute);
  assert.match(sharedRoute, /\.eq\('active', true\)/);
  assert.match(sharedRoute, /bucket\.created_by !== user\.id/);
  assert.match(sharedRoute, /bucket\.status === 'active'[\s\S]*bucket\.status === 'completion_pending'/);
  assert.doesNotMatch(sharedRoute, /bucket\.status === 'completed'/);
});

test('history includes expired collections only after their expiry timestamp', () => {
  const expired = bucket('expired', 'expired', new Date(NOW - 60_000).toISOString());
  const incorrectlyExpired = bucket('future-expired', 'expired', new Date(NOW + 60_000).toISOString());

  assert.deepEqual(filterPastBuckets([expired, incorrectlyExpired], NOW), [expired]);
});

test('Past retains completed and expired owner and member collections, but not pending ones', () => {
  const pastExpiry = new Date(NOW - 60_000).toISOString();
  const terminalCollections = [
    { ...bucket('owner-completed', 'completed', pastExpiry), participant: 'owner' },
    { ...bucket('member-completed', 'completed', pastExpiry), participant: 'member' },
    { ...bucket('owner-expired', 'expired', pastExpiry), participant: 'owner' },
    { ...bucket('member-expired', 'expired', pastExpiry), participant: 'member' },
  ];
  const pending = bucket('pending', 'completion_pending', pastExpiry);

  assert.deepEqual(filterPastBuckets([...terminalCollections, pending], NOW), terminalCollections);
});

test('history retains terminal status while the existing cleanup pipeline is deleting files', () => {
  const completedCleanup = {
    ...bucket('completed-cleanup', 'deleting', new Date(NOW + 60_000).toISOString()),
    cleanup_original_status: 'completed',
  };
  const expiredCleanup = {
    ...bucket('expired-cleanup', 'deleting', new Date(NOW - 60_000).toISOString()),
    cleanup_original_status: 'expired',
  };
  const expiryCleanup = {
    ...bucket('expiry-cleanup', 'deleting', new Date(NOW - 60_000).toISOString()),
    cleanup_marked_at: new Date(NOW - 15 * 60_000).toISOString(),
  };
  const unrelatedDeleting = bucket('deleting', 'deleting', new Date(NOW - 60_000).toISOString());

  assert.deepEqual(
    filterPastBuckets([completedCleanup, expiredCleanup, expiryCleanup, unrelatedDeleting], NOW),
    [completedCleanup, expiredCleanup, expiryCleanup]
  );
});

test('history excludes active, completion-pending, and unrelated deleting collections after expiry', () => {
  const past = new Date(NOW - 60_000).toISOString();
  const buckets = [
    bucket('active', 'active', past),
    bucket('pending', 'completion_pending', past),
    bucket('deleting', 'deleting', past),
    {
      ...bucket('active-cleanup', 'deleting', past),
      cleanup_original_status: 'active',
    },
    {
      ...bucket('unmarked-expired', 'active', past),
    },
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
  assert.doesNotMatch(bucketPolicy, /status/);
  assert.ok(memberHelper);
  assert.match(memberHelper, /user_id = p_user_id\s+AND active = TRUE/);
});
