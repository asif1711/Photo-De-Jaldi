import React, { useCallback, useState } from 'react';
import { ActivityIndicator, RefreshControl, ScrollView, StyleSheet, TouchableOpacity, View } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { useFocusEffect, useRouter } from 'expo-router';
import { Text } from '@/theme/primitives';
import { tokens } from '@/theme/tokens';
import { Header } from '@/components/common/Header';
import { Card } from '@/components/common/Card';
import { Badge, BadgeVariant } from '@/components/common/Badge';
import { EmptyState } from '@/components/common/EmptyState';
import { Button } from '@/components/common/Button';
import { getSharedBuckets } from '@/services/bucket';
import { Bucket } from '@/types';
import { formatDate, formatTimeRemaining } from '@/utils/formatters';
import { Spacing, Typography } from '@/constants/Layout';

export default function InboxScreen() {
  const router = useRouter();
  const [buckets, setBuckets] = useState<Bucket[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fetchShared = useCallback(async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true);
    else setLoading(true);
    setErrorMessage(null);

    const result = await getSharedBuckets();
    if (result.error) setErrorMessage(result.error);
    else setBuckets(result.data ?? []);

    setLoading(false);
    setRefreshing(false);
  }, []);

  useFocusEffect(useCallback(() => {
    void fetchShared();
  }, [fetchShared]));

  const statusVariant = (bucket: Bucket): { label: string; variant: BadgeVariant } => {
    if (bucket.status === 'completion_pending') return { label: 'Completion Pending', variant: 'pending' };
    if (bucket.status === 'completed') return { label: 'Completed', variant: 'completed' };
    if (bucket.status === 'expired') {
      return { label: 'Expired', variant: 'expired' };
    }
    return { label: 'Active', variant: 'active' };
  };

  return (
    <ScrollView
      style={[styles.container, { backgroundColor: tokens.color.bg }]}
      contentContainerStyle={styles.contentContainer}
      showsVerticalScrollIndicator={false}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void fetchShared(true)}
          tintColor={tokens.color.primaryText}
          colors={[tokens.color.primaryText]}
        />
      }>
      <Header
        title="Shared Collections"
        subtitle="Temporary collections shared with you"
      />

      {/* Info Notice about auto-deletion policy */}
      <Card variant="subtle" style={styles.infoCard}>
        <View style={styles.infoRow}>
          <Ionicons name="information-circle-outline" size={20} color={tokens.color.info} />
          <View style={styles.infoTextContainer}>
            <Text style={[styles.infoTitle, { color: tokens.color.text }]}>
              Auto-Deletion
            </Text>
            <Text style={[styles.infoDescription, { color: tokens.color.textMuted }]}>
              When all invited members complete their downloads, or the collection expires, the
              collection and its files are permanently removed.
            </Text>
          </View>
        </View>
      </Card>

      {/* Section Header */}
      <View style={styles.sectionHeader}>
        <Text style={[styles.sectionTitle, { color: tokens.color.text }]}>Shared With Me</Text>
        {!loading && <Badge label={`${buckets.length} Collections`} variant="neutral" />}
      </View>

      {loading && !refreshing && (
        <View style={styles.loadingContainer}>
          <ActivityIndicator size="large" color={tokens.color.primaryText} />
          <Text style={[styles.loadingText, { color: tokens.color.textMuted }]}>Loading shared collections...</Text>
        </View>
      )}

      {errorMessage && (
        <Card style={styles.errorCard}>
          <Text style={[styles.errorTitle, { color: tokens.color.danger }]}>Failed to load collections</Text>
          <Text style={[styles.errorDescription, { color: tokens.color.textMuted }]}>{errorMessage}</Text>
          <Button title="Try Again" variant="outline" onPress={() => void fetchShared()} style={styles.retryButton} />
        </Card>
      )}

      {!loading && !errorMessage && buckets.length === 0 && (
        <Card variant="subtle">
        <EmptyState
          icon={<Ionicons name="mail-open-outline" size={36} color={tokens.color.textMuted} />}
          title="No Shared Collections"
          description="When a collection owner adds you, it will appear here ready to download."
        />
        </Card>
      )}

      {!loading && buckets.map((bucket) => {
        const status = statusVariant(bucket);
        return (
          <TouchableOpacity
            key={bucket.id}
            activeOpacity={0.8}
            onPress={() => router.push(`/bucket/${bucket.id}`)}>
            <Card style={styles.collectionCard}>
              <View style={styles.collectionTop}>
                <Text style={[styles.collectionName, { color: tokens.color.text }]} numberOfLines={1}>
                  {bucket.name}
                </Text>
                <Badge label={status.label} variant={status.variant} />
              </View>
              {bucket.creator_email ? (
                <Text style={[styles.collectionMeta, { color: tokens.color.textMuted }]}>
                  Owner: {bucket.creator_email}
                </Text>
              ) : null}
              <Text style={[styles.collectionMeta, { color: tokens.color.textMuted }]}>
                Expires: {formatDate(bucket.expires_at)} ({formatTimeRemaining(bucket.expires_at)})
              </Text>
            </Card>
          </TouchableOpacity>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  contentContainer: {
    padding: Spacing.lg,
    paddingBottom: Spacing.xxxl,
  },
  infoCard: {
    marginBottom: Spacing.lg,
  },
  infoRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: Spacing.sm,
  },
  infoTextContainer: {
    flex: 1,
  },
  infoTitle: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
    marginBottom: Spacing.xs,
  },
  infoDescription: {
    fontSize: Typography.size.xs,
    lineHeight: 18,
  },
  sectionHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: Spacing.md,
    marginBottom: Spacing.sm,
  },
  sectionTitle: {
    fontSize: Typography.size.lg,
    fontWeight: Typography.weight.bold,
  },
  loadingContainer: {
    paddingVertical: Spacing.xxxl,
    alignItems: 'center',
  },
  loadingText: {
    marginTop: Spacing.sm,
    fontSize: Typography.size.sm,
  },
  errorCard: {
    marginBottom: Spacing.md,
  },
  errorTitle: {
    fontSize: Typography.size.sm,
    fontWeight: Typography.weight.semibold,
  },
  errorDescription: {
    marginTop: Spacing.xs,
    fontSize: Typography.size.xs,
  },
  retryButton: {
    marginTop: Spacing.md,
  },
  collectionCard: {
    marginBottom: Spacing.sm,
  },
  collectionTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: Spacing.sm,
  },
  collectionName: {
    flex: 1,
    fontSize: Typography.size.md,
    fontWeight: Typography.weight.semibold,
  },
  collectionMeta: {
    marginTop: Spacing.xs,
    fontSize: Typography.size.xs,
  },
});
