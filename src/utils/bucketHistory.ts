type PastBucketCandidate = {
  status: string;
  expires_at: string;
  cleanup_original_status?: string | null;
  cleanup_marked_at?: string | null;
};

export type PastBucketStatus = 'completed' | 'expired';

export function getPastBucketStatus(
  bucket: PastBucketCandidate,
  now = Date.now()
): PastBucketStatus | null {
  const expiresAt = new Date(bucket.expires_at).getTime();
  const isExpired = Number.isFinite(expiresAt) && expiresAt <= now;
  const historyStatus = bucket.status === 'deleting'
    ? bucket.cleanup_original_status
      ?? (bucket.cleanup_marked_at && isExpired ? 'expired' : null)
    : bucket.status;

  if (historyStatus === 'completed') return 'completed';
  if (historyStatus === 'expired' && isExpired) return 'expired';
  return null;
}

export function filterPastBuckets<T extends PastBucketCandidate>(buckets: T[], now = Date.now()): T[] {
  return buckets.filter((bucket) => getPastBucketStatus(bucket, now) !== null);
}
