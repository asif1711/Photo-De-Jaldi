type PastBucketCandidate = {
  status: string;
  expires_at: string;
};

export function filterPastBuckets<T extends PastBucketCandidate>(
  buckets: T[],
  now = Date.now()
): T[] {
  return buckets.filter((bucket) => {
    if (bucket.status === 'completed') return true;
    if (bucket.status !== 'expired') return false;

    const expiresAt = new Date(bucket.expires_at).getTime();
    return Number.isFinite(expiresAt) && expiresAt <= now;
  });
}
