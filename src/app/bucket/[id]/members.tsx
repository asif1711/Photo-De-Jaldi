import React, { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, ScrollView, StyleSheet, View } from 'react-native';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { Text } from '@/theme/primitives';
import { tokens } from '@/theme/tokens';
import { Card } from '@/components/common/Card';
import { Button } from '@/components/common/Button';
import { Badge } from '@/components/common/Badge';
import { EmptyState } from '@/components/common/EmptyState';
import { Input } from '@/components/common/Input';
import {
  addBucketMember,
  BucketMemberView,
  getBucketMembers,
  removeBucketMember,
} from '@/services/bucket';
import { showAlert } from '@/utils/alert';
import { Spacing, Typography } from '@/constants/Layout';

export default function BucketMembersScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [email, setEmail] = useState('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isOwner, setIsOwner] = useState(false);
  const [owner, setOwner] = useState<{ id: string; email: string | null; role: 'owner' } | null>(null);
  const [members, setMembers] = useState<BucketMemberView[]>([]);

  const loadMembers = useCallback(async () => {
    if (!id) return;
    setLoading(true);
    setErrorMessage(null);
    const result = await getBucketMembers(id);
    if (result.error) setErrorMessage(result.error);
    else if (result.data) {
      setIsOwner(result.data.is_owner);
      setOwner(result.data.owner);
      setMembers(result.data.members);
    }
    setLoading(false);
  }, [id]);

  useFocusEffect(useCallback(() => {
    void loadMembers();
  }, [loadMembers]));

  const handleAdd = async () => {
    if (!id || !email.trim() || saving) return;
    setSaving(true);
    setErrorMessage(null);
    const result = await addBucketMember(id, email);
    setSaving(false);
    if (result.error) {
      setErrorMessage(result.error);
      return;
    }
    setEmail('');
    showAlert('Member Added', 'The registered user now has access to this collection.');
    await loadMembers();
  };

  const handleRemove = (member: BucketMemberView) => {
    if (!id) return;
    Alert.alert(
      'Remove Member',
      `Remove ${member.user_email || 'this member'} from the collection?`,
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Remove',
          style: 'destructive',
          onPress: async () => {
            const result = await removeBucketMember(id, member.user_id);
            if (result.error) {
              setErrorMessage(result.error);
              return;
            }
            showAlert('Member Removed', 'The member no longer has access.');
            await loadMembers();
          },
        },
      ]
    );
  };

  return (
    <>
      <Stack.Screen options={{ title: 'Manage Members', headerBackTitle: 'Collection' }} />
      <ScrollView
        style={[styles.container, { backgroundColor: tokens.color.bg }]}
        contentContainerStyle={styles.contentContainer}
        keyboardShouldPersistTaps="handled">
        {loading ? (
          <View style={styles.loadingContainer}>
            <ActivityIndicator size="large" color={tokens.color.primaryText} />
          </View>
        ) : (
          <>
            {errorMessage ? (
              <Card style={styles.errorCard}>
                <Text style={[styles.errorText, { color: tokens.color.danger }]}>{errorMessage}</Text>
              </Card>
            ) : null}

            {isOwner ? (
              <Card style={styles.addCard}>
                <Text style={[styles.sectionTitle, { color: tokens.color.text }]}>Add Member</Text>
                <Input
                  label="Registered email address"
                  placeholder="name@example.com"
                  value={email}
                  onChangeText={setEmail}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <Button
                  title="Add Member"
                  variant="primary"
                  onPress={() => void handleAdd()}
                  loading={saving}
                  disabled={saving || !email.trim()}
                  icon={!saving ? <Ionicons name="person-add-outline" size={16} color={tokens.color.onPrimary} /> : undefined}
                  style={styles.addButton}
                />
              </Card>
            ) : null}

            <View style={styles.sectionHeader}>
              <Text style={[styles.sectionTitle, { color: tokens.color.text }]}>Members</Text>
              <Badge label={`${members.length + 1} People`} variant="neutral" />
            </View>

            {owner ? (
              <Card style={styles.memberCard}>
                <View style={styles.memberRow}>
                  <Ionicons name="person-circle-outline" size={28} color={tokens.color.primaryText} />
                  <View style={styles.memberInfo}>
                    <Text style={[styles.memberEmail, { color: tokens.color.text }]} numberOfLines={1}>
                      {owner.email || 'Collection owner'}
                    </Text>
                    <Text style={[styles.memberRole, { color: tokens.color.textMuted }]}>Owner</Text>
                  </View>
                  <Badge label="Owner" variant="active" />
                </View>
              </Card>
            ) : null}

            {members.length === 0 ? (
              <Card variant="subtle">
                <EmptyState
                  icon={<Ionicons name="people-outline" size={36} color={tokens.color.textMuted} />}
                  title="No Members Yet"
                  description="Only the owner is in this collection."
                />
              </Card>
            ) : (
              members.map((member) => (
                <Card key={member.user_id} style={styles.memberCard}>
                  <View style={styles.memberRow}>
                    <Ionicons name="person-outline" size={24} color={tokens.color.textMuted} />
                    <View style={styles.memberInfo}>
                      <Text style={[styles.memberEmail, { color: tokens.color.text }]} numberOfLines={1}>
                        {member.user_email || 'Registered member'}
                      </Text>
                      <Text style={[styles.memberRole, { color: tokens.color.textMuted }]}>Member</Text>
                    </View>
                    {isOwner ? (
                      <Button
                        title="Remove"
                        variant="danger"
                        onPress={() => handleRemove(member)}
                        style={styles.removeButton}
                      />
                    ) : null}
                  </View>
                </Card>
              ))
            )}
          </>
        )}
      </ScrollView>
    </>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  contentContainer: { padding: Spacing.lg, paddingBottom: Spacing.xxxl },
  loadingContainer: { paddingVertical: Spacing.xxxl, alignItems: 'center' },
  errorCard: { marginBottom: Spacing.md },
  errorText: { fontSize: Typography.size.sm },
  addCard: { marginBottom: Spacing.lg },
  sectionHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', marginBottom: Spacing.sm },
  sectionTitle: { fontSize: Typography.size.md, fontWeight: Typography.weight.bold, marginBottom: Spacing.sm },
  addButton: { marginTop: Spacing.sm },
  memberCard: { marginBottom: Spacing.sm },
  memberRow: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm },
  memberInfo: { flex: 1 },
  memberEmail: { fontSize: Typography.size.sm, fontWeight: Typography.weight.semibold },
  memberRole: { fontSize: Typography.size.xs, marginTop: 2 },
  removeButton: { minWidth: 82 },
});
