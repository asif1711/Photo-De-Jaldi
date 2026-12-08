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
      esModuleInterop: true,
    },
  }).outputText;
  module._compile(output, filename);
};

const auth = require('../src/auth.ts');
const worker = require('../src/index.ts').default;
const originalMigration = fs.readFileSync(
  path.join(__dirname, '../../supabase/migrations/20261130000000_collection_sharing_completion_lifecycle.sql'),
  'utf8'
);
const correctiveMigration = fs.readFileSync(
  path.join(__dirname, '../../supabase/migrations/20261202000000_fix_toggle_bucket_completion_row_assignment.sql'),
  'utf8'
);

const BUCKET_ID = '123e4567-e89b-12d3-a456-426614174000';
const OWNER_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const MEMBER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ENV = {
  SUPABASE_URL: 'https://supabase.test',
  SUPABASE_SERVICE_ROLE_KEY: 'test-service-role-key',
};

function createHarness(t, {
  authenticatedId = OWNER_ID,
  rpcError = null,
  bucketStatus = 'active',
  membershipUserId = MEMBER_ID,
} = {}) {
  let currentUserId = authenticatedId;
  let membership = {
    bucket_id: BUCKET_ID,
    user_id: membershipUserId,
    active: true,
  };
  const rpcCalls = [];
  const clickCounts = new Map();
  const completionStates = new Map();
  const bucket = {
    id: BUCKET_ID,
    created_by: OWNER_ID,
    status: bucketStatus,
    expires_at: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  };
  const rowsFor = (table) => table === 'buckets' ? [bucket] : membership ? [membership] : [];

  const supabase = {
    from(table) {
      const filters = [];
      const query = {
        select() { return this; },
        eq(column, value) { filters.push([column, value]); return this; },
        in(column, values) { filters.push([column, values]); return this; },
        neq(column, value) { filters.push([column, { not: value }]); return this; },
        order() { return this; },
        matches(row) {
          return filters.every(([column, value]) => {
            if (Array.isArray(value)) return value.includes(row[column]);
            if (value && typeof value === 'object' && 'not' in value) return row[column] !== value.not;
            return row[column] === value;
          });
        },
        async single() {
          return { data: rowsFor(table).find(this.matches) ?? null, error: null };
        },
        async maybeSingle() {
          return { data: rowsFor(table).find(this.matches) ?? null, error: null };
        },
        then(resolve, reject) {
          return Promise.resolve({
            data: rowsFor(table).filter(this.matches),
            error: null,
          }).then(resolve, reject);
        },
      };
      return query;
    },
    async rpc(name, args) {
      rpcCalls.push({ name, args });
      if (name === 'remove_bucket_member') {
        if (membership?.bucket_id === args.p_bucket_id && membership.user_id === args.p_target_user_id) {
          membership = null;
        }
        return { data: { success: true }, error: null };
      }
      if (name === 'toggle_bucket_completion') {
        if (rpcError) return { data: null, error: rpcError };
        const key = `${args.p_bucket_id}:${args.p_user_id}`;
        const clickCount = (clickCounts.get(key) ?? 0) + 1;
        const isComplete = clickCount === 6
          ? true
          : !(completionStates.get(key) ?? false);
        clickCounts.set(key, clickCount);
        completionStates.set(key, isComplete);
        return {
          data: {
            success: true,
            is_complete: isComplete,
            click_count: clickCount,
            bucket_status: 'active',
            completion_scheduled_at: null,
          },
          error: null,
        };
      }
      throw new Error(`Unexpected RPC: ${name}`);
    },
  };

  const original = {
    authenticateRequest: auth.authenticateRequest,
    getSupabaseAdmin: auth.getSupabaseAdmin,
  };
  auth.authenticateRequest = async (request) => {
    const token = request.headers.get('Authorization')?.replace(/^Bearer /, '');
    return {
      user: { id: token === 'member-token' ? MEMBER_ID : currentUserId },
      error: null,
    };
  };
  auth.getSupabaseAdmin = () => supabase;
  t.after(() => {
    auth.authenticateRequest = original.authenticateRequest;
    auth.getSupabaseAdmin = original.getSupabaseAdmin;
  });

  return {
    rpcCalls,
    setCurrentUserId(id) { currentUserId = id; },
    setBucketStatus(status) { bucket.status = status; },
    async request(pathname, { method = 'GET', token = 'owner-token' } = {}) {
      return worker.fetch(new Request(`https://worker.test${pathname}`, {
        method,
        headers: { Authorization: `Bearer ${token}` },
      }), ENV);
    },
  };
}

test('shared collections include active and completion-pending memberships only', async (t) => {
  const harness = createHarness(t, { authenticatedId: MEMBER_ID });

  for (const status of ['active', 'completion_pending']) {
    harness.setBucketStatus(status);
    const response = await harness.request('/buckets/shared', { token: 'member-token' });
    assert.equal(response.status, 200);
    assert.equal((await response.json()).buckets.length, 1);
  }

  for (const status of ['completed', 'expired', 'deleting']) {
    harness.setBucketStatus(status);
    const response = await harness.request('/buckets/shared', { token: 'member-token' });
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).buckets, []);
  }
});

test('owners and unrelated users do not receive collections in Shared', async (t) => {
  const ownerHarness = createHarness(t, {
    authenticatedId: OWNER_ID,
    membershipUserId: OWNER_ID,
  });
  const ownerResponse = await ownerHarness.request('/buckets/shared');
  assert.equal(ownerResponse.status, 200);
  assert.deepEqual((await ownerResponse.json()).buckets, []);

  const unrelatedHarness = createHarness(t, {
    authenticatedId: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc',
  });
  const unrelatedResponse = await unrelatedHarness.request('/buckets/shared', {
    token: 'unrelated-token',
  });
  assert.equal(unrelatedResponse.status, 200);
  assert.deepEqual((await unrelatedResponse.json()).buckets, []);
});

test('owner removes a member and the removed member loses shared access', async (t) => {
  const harness = createHarness(t);
  const response = await harness.request(
    `/buckets/${BUCKET_ID}/members/${MEMBER_ID}`,
    { method: 'DELETE' }
  );

  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    success: true,
    removed_user_id: MEMBER_ID,
  });
  assert.deepEqual(harness.rpcCalls[0], {
    name: 'remove_bucket_member',
    args: {
      p_bucket_id: BUCKET_ID,
      p_actor_id: OWNER_ID,
      p_target_user_id: MEMBER_ID,
    },
  });

  const sharedResponse = await harness.request('/buckets/shared', { token: 'member-token' });
  assert.equal(sharedResponse.status, 200);
  assert.deepEqual((await sharedResponse.json()).buckets, []);
});

test('non-owner cannot remove a member', async (t) => {
  const harness = createHarness(t, { authenticatedId: MEMBER_ID });
  const response = await harness.request(
    `/buckets/${BUCKET_ID}/members/${MEMBER_ID}`,
    { method: 'DELETE', token: 'member-token' }
  );

  assert.equal(response.status, 403);
  assert.equal(harness.rpcCalls.length, 0);
});

for (const [label, userId, token] of [
  ['owner', OWNER_ID, 'owner-token'],
  ['member', MEMBER_ID, 'member-token'],
]) {
  test(`completion RPC uses authenticated ${label} UUID`, async (t) => {
    const harness = createHarness(t);
    const response = await harness.request(
      `/buckets/${BUCKET_ID}/completion`,
      { method: 'POST', token }
    );

    assert.equal(response.status, 200);
    assert.deepEqual(harness.rpcCalls[0], {
      name: 'toggle_bucket_completion',
      args: { p_bucket_id: BUCKET_ID, p_user_id: userId },
    });
  });
}

test('completion endpoint forwards repeated toggles without resetting click counters', async (t) => {
  const harness = createHarness(t);
  const clickResults = [];

  for (let click = 0; click < 7; click += 1) {
    const response = await harness.request(
      `/buckets/${BUCKET_ID}/completion`,
      { method: 'POST' }
    );
    assert.equal(response.status, 200);
    clickResults.push(await response.json());
  }

  assert.deepEqual(clickResults.map((result) => result.click_count), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(clickResults.map((result) => result.is_complete), [
    true, false, true, false, true, true, false,
  ]);
  assert.equal(harness.rpcCalls.length, 7);
});

test('completion RPC logs argument values and complete Supabase error fields', async (t) => {
  const rpcError = {
    message: 'Invalid input syntax for type uuid',
    code: '22P02',
    details: 'Value cannot be parsed as UUID',
    hint: 'Check the value assigned to the UUID field.',
  };
  const harness = createHarness(t, { rpcError });
  const logs = [];
  const originalInfo = console.info;
  const originalError = console.error;
  console.info = (message, fields) => logs.push({ level: 'info', message, fields });
  console.error = (message, fields) => logs.push({ level: 'error', message, fields });
  t.after(() => {
    console.info = originalInfo;
    console.error = originalError;
  });

  const response = await harness.request(`/buckets/${BUCKET_ID}/completion`, {
    method: 'POST',
  });
  assert.equal(response.status, 400);

  const args = { p_bucket_id: BUCKET_ID, p_user_id: OWNER_ID };
  assert.deepEqual(logs, [
    {
      level: 'info',
      message: '[completion] Calling Supabase RPC',
      fields: { function: 'toggle_bucket_completion', arguments: args },
    },
    {
      level: 'error',
      message: '[completion] Supabase RPC failed',
      fields: {
        function: 'toggle_bucket_completion',
        arguments: args,
        error: rpcError,
      },
    },
  ]);
  assert.doesNotMatch(JSON.stringify(logs), /owner-token/);
});

test('invalid UUIDs fail with useful errors before reaching completion RPC', async (t) => {
  const harness = createHarness(t);
  const invalidBucketResponse = await harness.request('/buckets/owner/completion', {
    method: 'POST',
  });
  assert.equal(invalidBucketResponse.status, 400);
  assert.match((await invalidBucketResponse.json()).error, /Bucket ID.*valid UUID/);

  harness.setCurrentUserId('owner');
  const invalidUserResponse = await harness.request(
    `/buckets/${BUCKET_ID}/completion`,
    { method: 'POST' }
  );
  assert.equal(invalidUserResponse.status, 400);
  assert.match((await invalidUserResponse.json()).error, /Authenticated user ID.*valid UUID/);
  assert.equal(harness.rpcCalls.length, 0);
});

test('completion SQL retains six-click automatic completion and toggle cancellation', () => {
  const originalCompletionSql = originalMigration.match(
    /CREATE OR REPLACE FUNCTION public\.toggle_bucket_completion\([\s\S]*?\n\$\$;/
  )?.[0];
  const completionSql = correctiveMigration.match(
    /CREATE OR REPLACE FUNCTION public\.toggle_bucket_completion\([\s\S]*?\n\$\$;/
  )?.[0];
  assert.ok(originalCompletionSql, 'original toggle_bucket_completion function exists');
  assert.ok(completionSql, 'corrective toggle_bucket_completion function exists');
  assert.match(completionSql, /toggle_bucket_completion\(\s*p_bucket_id UUID,\s*p_user_id UUID/);
  assert.match(originalCompletionSql, /SELECT status, completion_scheduled_at\s+INTO v_bucket/);
  assert.match(completionSql, /SELECT status, completion_scheduled_at\s+INTO v_bucket_status, v_completion_scheduled_at/);
  assert.match(completionSql, /v_bucket_status TEXT;\s*v_completion_scheduled_at TIMESTAMPTZ;/);
  assert.doesNotMatch(completionSql, /SELECT status, completion_scheduled_at\s+INTO v_bucket\b/);
  assert.match(completionSql, /v_new_click_count := v_participant\.click_count \+ 1/);
  assert.match(completionSql, /v_participant\.click_count < 6 AND v_new_click_count >= 6/);
  assert.match(completionSql, /v_new_complete := NOT v_participant\.is_complete/);
  assert.match(completionSql, /SET is_complete = v_new_complete,\s*click_count = v_new_click_count/);
});
