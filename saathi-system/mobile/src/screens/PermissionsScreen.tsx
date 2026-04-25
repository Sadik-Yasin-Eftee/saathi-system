/**
 * PermissionsScreen.
 *
 * Per the user's spec: shown while starting the app, gating the
 * Drive screen on a granted camera permission.
 *
 * UI states:
 *   - 'unknown'  : show "Why Saathi needs the camera" + Grant button
 *   - 'denied'   : same as unknown (we can prompt again)
 *   - 'blocked'  : OS won't let us prompt — surface "Open Settings"
 *   - 'granted'  : screen auto-navigates away (handled by caller)
 *
 * This screen is intentionally bilingual — Bangla primary, English
 * secondary — matching the FE's onboarding posture.
 */

import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Camera, Lock, Shield } from 'lucide-react-native';

import { usePermissionFlow } from '@/hooks/usePermissionFlow';
import { useAppStore } from '@/store/useAppStore';
import { t } from '@/i18n/strings';

export interface PermissionsScreenProps {
  /** Called once the camera permission is granted. */
  onGranted: () => void;
}

export function PermissionsScreen({ onGranted }: PermissionsScreenProps) {
  const language = useAppStore((s) => s.language);
  const flow = usePermissionFlow();

  // Auto-advance when permission becomes granted
  React.useEffect(() => {
    if (flow.status === 'granted') onGranted();
  }, [flow.status, onGranted]);

  const handlePrimary = async () => {
    if (flow.status === 'blocked') {
      await flow.openSettings();
      return;
    }
    await flow.requestNow();
  };

  const primaryLabel =
    flow.status === 'blocked'
      ? t('perm_open_settings', language)
      : t('perm_grant_button', language);

  return (
    <View style={styles.root} testID="PermissionsScreen">
      <View style={styles.iconBlock}>
        <View style={styles.iconCircle}>
          <Camera size={56} color="#7dd3fc" strokeWidth={1.5} />
        </View>
      </View>

      <Text style={styles.title} testID="perm-title">
        {t('perm_title', language)}
      </Text>

      <View style={styles.row}>
        <Camera size={20} color="#7dd3fc" />
        <View style={styles.rowText}>
          <Text style={styles.rowLabel}>{t('perm_camera_label', language)}</Text>
          <Text style={styles.rowBody}>{t('perm_camera_why', language)}</Text>
        </View>
      </View>

      <View style={[styles.row, styles.privacyRow]}>
        <Lock size={20} color="#22d3ee" />
        <View style={styles.rowText}>
          <Text style={styles.rowBody}>{t('perm_privacy_note', language)}</Text>
        </View>
      </View>

      {flow.status === 'blocked' && (
        <View style={styles.blockedBox}>
          <Shield size={18} color="#fb923c" />
          <Text style={styles.blockedText}>
            {t('perm_denied_body', language)}
          </Text>
        </View>
      )}

      <Pressable
        style={({ pressed }) => [
          styles.primaryBtn,
          pressed && styles.primaryBtnPressed,
        ]}
        onPress={handlePrimary}
        disabled={flow.isChecking}
        testID="perm-primary-btn"
      >
        {flow.isChecking ? (
          <ActivityIndicator color="#0b1020" />
        ) : (
          <Text style={styles.primaryBtnText}>{primaryLabel}</Text>
        )}
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0b1020',
    paddingHorizontal: 24,
    paddingTop: 80,
  },
  iconBlock: { alignItems: 'center', marginBottom: 32 },
  iconCircle: {
    width: 120,
    height: 120,
    borderRadius: 60,
    backgroundColor: 'rgba(125, 211, 252, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    color: '#f1f5f9',
    fontSize: 26,
    fontWeight: '700',
    textAlign: 'center',
    marginBottom: 28,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: 'rgba(15, 23, 42, 0.7)',
    borderRadius: 14,
    padding: 16,
    marginBottom: 12,
    gap: 12,
  },
  privacyRow: { backgroundColor: 'rgba(34, 211, 238, 0.08)' },
  rowText: { flex: 1 },
  rowLabel: { color: '#e2e8f0', fontSize: 16, fontWeight: '600', marginBottom: 4 },
  rowBody: { color: '#cbd5e1', fontSize: 14, lineHeight: 20 },
  blockedBox: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(251, 146, 60, 0.12)',
    padding: 12,
    borderRadius: 10,
    marginTop: 8,
    gap: 8,
  },
  blockedText: { color: '#fdba74', flex: 1, fontSize: 13 },
  primaryBtn: {
    marginTop: 'auto',
    marginBottom: 32,
    backgroundColor: '#7dd3fc',
    paddingVertical: 18,
    borderRadius: 14,
    alignItems: 'center',
  },
  primaryBtnPressed: { backgroundColor: '#38bdf8' },
  primaryBtnText: { color: '#0b1020', fontSize: 17, fontWeight: '700' },
});
