/**
 * Bucket Management Service
 *
 * Interacts with Supabase PostgreSQL tables `buckets` and `bucket_members`.
 * Enforces Row Level Security (RLS) rules on the database level.
 *
 * Expiry classification policy:
 * Scheduled database status updates by Cloudflare Workers cron will be added in Stage 3.
 * In this stage, buckets whose `expires_at` has elapsed are classified dynamically
 * as 'expired' by the application so that they never remain in Active Buckets.
 */

import { supabase, isSupabaseConfigured } from '@/services/supabase';
import { Bucket, BucketStatus, CreateBucketInput, UpdateBucketInput } from '@/types';
import { AppConfig } from '@/constants/Config';
import { filterPastBuckets } from '@/utils/bucketHistory';

export interface CompletionParticipant {
  bucket_id: string;
  user_id: string;
  role: 'owner' | 'member';
  is_complete: boolean;
  click_count: number;
  completed_at: string | null;
  updated_at: string;
}

export interface CompletionStatus {
  is_owner: boolean;
  bucket_status: BucketStatus;
  completion_scheduled_at: string | null;
  participant: CompletionParticipant;
  participants: CompletionParticipant[];
  all_complete: boolean;
}

export interface BucketMemberView {
  id: string;
  bucket_id: string;
  user_id: string;
  role: string;
  active: boolean;
  user_email: string | null;
  joined_at: string | null;
  created_at: string;
}

async function getApiToken(): Promise<string> {
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.access_token) {
    throw new Error('You must be signed in.');
  }
  return data.session.access_token;
}

async function bucketApiFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = await getApiToken();
  const baseUrl = AppConfig.endpoints.apiBaseUrl.replace(/\/$/, '');
  if (!baseUrl) throw new Error('API base URL is not configured.');

  const response = await fetch(`${baseUrl}${path}`, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(options.headers ?? {}),
    },
  });
  const json = await response.json() as T & { error?: string };
  if (!response.ok) {
    throw new Error((json as { error?: string }).error || `Request failed with status ${response.status}`);
  }
  return json;
}

export async function getSharedBuckets(): Promise<ServiceResult<Bucket[]>> {
  try {
    const result = await bucketApiFetch<{ success: boolean; buckets: Bucket[] }>('/buckets/shared');
    return { data: result.buckets, error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to load shared collections.' };
  }
}

export async function getBucketMembers(bucketId: string): Promise<ServiceResult<{
  is_owner: boolean;
  owner: { id: string; email: string | null; role: 'owner' };
  members: BucketMemberView[];
}>> {
  try {
    const result = await bucketApiFetch<{
      success: boolean;
      is_owner: boolean;
      owner: { id: string; email: string | null; role: 'owner' };
      members: BucketMemberView[];
    }>(`/buckets/${bucketId}/members`);
    return {
      data: { is_owner: result.is_owner, owner: result.owner, members: result.members },
      error: null,
    };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to load members.' };
  }
}

export async function addBucketMember(bucketId: string, email: string): Promise<ServiceResult<BucketMemberView>> {
  try {
    const result = await bucketApiFetch<{ success: boolean; member: BucketMemberView }>(
      `/buckets/${bucketId}/members`,
      { method: 'POST', body: JSON.stringify({ email }) }
    );
    return { data: result.member, error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to add member.' };
  }
}

export async function removeBucketMember(bucketId: string, userId: string): Promise<ServiceResult<boolean>> {
  try {
    await bucketApiFetch<{ success: boolean }>(
      `/buckets/${bucketId}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' }
    );
    return { data: true, error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to remove member.' };
  }
}

export async function getCompletionStatus(bucketId: string): Promise<ServiceResult<CompletionStatus>> {
  try {
    const result = await bucketApiFetch<CompletionStatus & { success: boolean }>(
      `/buckets/${bucketId}/completion`
    );
    return { data: result, error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to load completion status.' };
  }
}

export async function toggleBucketCompletion(bucketId: string): Promise<ServiceResult<CompletionStatus & {
  is_complete: boolean;
  click_count: number;
  bucket_status: BucketStatus;
  completion_scheduled_at: string | null;
}>> {
  try {
    const result = await bucketApiFetch<CompletionStatus & {
      success: boolean;
      is_complete: boolean;
      click_count: number;
      bucket_status: BucketStatus;
      completion_scheduled_at: string | null;
    }>(`/buckets/${bucketId}/completion`, { method: 'POST' });
    return { data: result, error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to update completion.' };
  }
}

export interface ServiceResult<T> {
  data: T | null;
  error: string | null;
}

/**
 * Computes the real-time effective status of a bucket.
 * If status is not terminal ('completed' or 'deleting') and expires_at is in the past,
 * it is classified as 'expired'.
 */
export function getEffectiveBucketStatus(bucket: Pick<Bucket, 'status' | 'expires_at'>): BucketStatus {
  if (bucket.status === 'deleting') return 'deleting';
  if (new Date(bucket.expires_at).getTime() <= Date.now()) {
    return 'expired';
  }
  return bucket.status;
}

/**
 * Returns true if the expiry timestamp has passed.
 */
export function isBucketExpired(expiresAt: string): boolean {
  return new Date(expiresAt).getTime() <= Date.now();
}

/**
 * Creates a new bucket owned by the currently authenticated user.
 */
export async function createBucket(input: CreateBucketInput): Promise<ServiceResult<Bucket>> {
  if (!isSupabaseConfigured()) {
    return { data: null, error: 'Supabase is not configured in .env' };
  }

  try {
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user) {
      return { data: null, error: 'You must be signed in to create a bucket.' };
    }

    const trimmedName = input.name.trim();
    if (!trimmedName) {
      return { data: null, error: 'Bucket name cannot be empty.' };
    }

    const expiryTime = new Date(input.expires_at).getTime();
    if (isNaN(expiryTime) || expiryTime <= Date.now()) {
      return { data: null, error: 'Expiry date must be in the future.' };
    }

    const { data, error } = await supabase
      .from('buckets')
      .insert({
        name: trimmedName,
        description: input.description?.trim() || null,
        created_by: user.id,
        expires_at: new Date(expiryTime).toISOString(),
        status: 'active',
      })
      .select()
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: data as Bucket, error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || 'An unexpected error occurred while creating bucket.' };
  }
}

/**
 * Fetches active buckets owned by the current user.
 * Strictly excludes any bucket whose expires_at has passed.
 */
export async function getActiveBuckets(): Promise<ServiceResult<Bucket[]>> {
  if (!isSupabaseConfigured()) {
    return { data: null, error: 'Supabase is not configured in .env' };
  }

  try {
    const nowIso = new Date().toISOString();
    const { data: { user }, error: userError } = await supabase.auth.getUser();
    if (userError || !user) {
      return { data: null, error: 'You must be signed in to load your collections.' };
    }

    const { data, error } = await supabase
      .from('buckets')
      .select('*')
      .eq('created_by', user.id)
      .in('status', ['active', 'completion_pending'])
      .gt('expires_at', nowIso)
      .order('created_at', { ascending: false });

    if (error) {
      return { data: null, error: error.message };
    }

    // Additional client-side guard against clock drift
    const nowMs = Date.now();
    const activeBuckets = ((data as Bucket[]) || []).filter(
      (b) => (b.status === 'active' || b.status === 'completion_pending')
        && new Date(b.expires_at).getTime() > nowMs
    );

    return { data: activeBuckets, error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to fetch active buckets.' };
  }
}

/**
 * Fetches completed and genuinely expired buckets accessible to the current user.
 */
export async function getHistoryBuckets(): Promise<ServiceResult<Bucket[]>> {
  if (!isSupabaseConfigured()) {
    return { data: null, error: 'Supabase is not configured in .env' };
  }

  try {
    const { data, error } = await supabase
      .from('buckets')
      .select('*')
      .in('status', ['completed', 'expired', 'deleting'])
      .order('created_at', { ascending: false });

    if (error) {
      return { data: null, error: error.message };
    }

    return { data: filterPastBuckets((data as Bucket[]) || []), error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to fetch bucket history.' };
  }
}

/**
 * Fetches a single bucket by ID, computing its effective status.
 */
export async function getBucketById(bucketId: string): Promise<ServiceResult<Bucket>> {
  if (!isSupabaseConfigured()) {
    return { data: null, error: 'Supabase is not configured in .env' };
  }

  try {
    const { data, error } = await supabase
      .from('buckets')
      .select('*')
      .eq('id', bucketId)
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    const rawBucket = data as Bucket;
    const bucketWithEffectiveStatus: Bucket = {
      ...rawBucket,
      status: getEffectiveBucketStatus(rawBucket),
    };

    return { data: bucketWithEffectiveStatus, error: null };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to load bucket.' };
  }
}

/**
 * Updates bucket metadata. Only permitted for bucket owners under RLS.
 */
export async function updateBucket(
  bucketId: string,
  updates: UpdateBucketInput
): Promise<ServiceResult<Bucket>> {
  if (!isSupabaseConfigured()) {
    return { data: null, error: 'Supabase is not configured in .env' };
  }

  try {
    const payload: Record<string, any> = {};

    if (updates.name !== undefined) {
      const trimmedName = updates.name.trim();
      if (!trimmedName) {
        return { data: null, error: 'Bucket name cannot be empty.' };
      }
      payload.name = trimmedName;
    }

    if (updates.description !== undefined) {
      payload.description = updates.description ? updates.description.trim() : null;
    }

    if (updates.expires_at !== undefined) {
      const expiryTime = new Date(updates.expires_at).getTime();
      if (isNaN(expiryTime) || expiryTime <= Date.now()) {
        return { data: null, error: 'Expiry date must be in the future.' };
      }
      payload.expires_at = new Date(expiryTime).toISOString();
    }

    if (updates.status !== undefined) {
      payload.status = updates.status;
    }

    const { data, error } = await supabase
      .from('buckets')
      .update(payload)
      .eq('id', bucketId)
      .select()
      .single();

    if (error) {
      return { data: null, error: error.message };
    }

    const rawBucket = data as Bucket;
    return {
      data: {
        ...rawBucket,
        status: getEffectiveBucketStatus(rawBucket),
      },
      error: null,
    };
  } catch (err: any) {
    return { data: null, error: err?.message || 'Failed to update bucket.' };
  }
}
