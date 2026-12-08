const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const read = (file) => fs.readFileSync(path.join(process.cwd(), file), 'utf8');
const lifecycleSql = read('supabase/migrations/20261130000000_collection_sharing_completion_lifecycle.sql');
const expirySql = read('supabase/migrations/20261124000000_expired_bucket_storage_cleanup.sql');
const bucketSchemaSql = read('supabase/migrations/20261119000000_stage2_buckets_schema.sql');
const cleanupWorker = read('worker/src/expiryCleanup.ts');

function functionDefinition(sql, name) {
  const escapedName = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return sql.match(
    new RegExp(`CREATE OR REPLACE FUNCTION public\\.${escapedName}\\([\\s\\S]*?\\n\\$\\$;`)
  )?.[0];
}

test('one-hour finalization marks a bucket completed before terminal storage cleanup', () => {
  const finalize = functionDefinition(lifecycleSql, 'finalize_bucket_completions');

  assert.ok(finalize);
  assert.match(finalize, /SET status = 'completed'/);
  assert.match(finalize, /completion_scheduled_at = NULL/);
  assert.doesNotMatch(finalize, /DELETE FROM public\.buckets/i);
});

test('terminal cleanup records the original terminal status and restores it after B2 cleanup', () => {
  const markTerminal = functionDefinition(lifecycleSql, 'mark_terminal_buckets_for_cleanup');
  const completeCleanup = functionDefinition(lifecycleSql, 'complete_expired_bucket_cleanup');

  assert.ok(markTerminal);
  assert.match(markTerminal, /WHERE b\.status IN \('expired', 'completed'\)/);
  assert.match(markTerminal, /SET status = 'deleting',\s*cleanup_original_status = b\.status/);

  assert.ok(completeCleanup);
  assert.match(completeCleanup, /v_terminal_status := COALESCE\(v_bucket\.cleanup_original_status, 'expired'\)/);
  assert.match(completeCleanup, /SET status = v_terminal_status/);
  assert.match(completeCleanup, /cleanup_original_status = NULL/);
  assert.match(completeCleanup, /cleanup_completed_at = now\(\)/);
  assert.doesNotMatch(completeCleanup, /DELETE FROM public\.buckets/i);
});

test('cleanup retries update the same bucket row and preserve idempotent history', () => {
  const retryCleanup = functionDefinition(expirySql, 'retry_expired_bucket_cleanup');
  const recordVerification = functionDefinition(expirySql, 'record_expired_bucket_cleanup_verification');

  assert.ok(retryCleanup);
  assert.match(retryCleanup, /UPDATE public\.buckets/);
  assert.match(retryCleanup, /WHERE id = p_bucket_id/);
  assert.doesNotMatch(retryCleanup, /DELETE FROM public\.buckets/i);
  assert.ok(recordVerification);
  assert.match(recordVerification, /UPDATE public\.buckets/);
  assert.match(recordVerification, /WHERE id = p_bucket_id/);
  assert.doesNotMatch(recordVerification, /DELETE FROM public\.buckets/i);
  assert.match(bucketSchemaSql, /id UUID PRIMARY KEY/);
});

test('Worker continues to use the existing finalization and Backblaze cleanup pipeline', () => {
  assert.ok(cleanupWorker.indexOf("'finalize_bucket_completions'") >= 0);
  assert.ok(cleanupWorker.indexOf("'mark_terminal_buckets_for_cleanup'") >= 0);
  assert.ok(cleanupWorker.indexOf("'complete_expired_bucket_cleanup'") >= 0);
  assert.doesNotMatch(cleanupWorker, /\.from\(['"]buckets['"]\)[\s\S]*?\.delete\(/);
});
