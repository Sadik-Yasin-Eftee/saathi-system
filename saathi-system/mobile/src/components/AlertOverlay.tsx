/**
 * AlertOverlay — full-screen modal that appears when a DrowsinessEvent
 * fires. The audio profile is played in parallel by useDetectionLoop;
 * this component is just the visual layer.
 */

import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import { AlertTriangle } from 'lucide-react-native';

import { useAppStore } from '@/store/useAppStore';
import { t } from '@/i18n/strings';
import type { AlertLevel } from '@/types';

const LEVEL_COLORS: Record<Exclude<AlertLevel, 0>, string> = {
  1: '#fde68a',
  2: '#fb923c',
  3: '#f87171',
};

export function AlertOverlay() {
  const language = useAppStore((s) => s.language);
  const event = useAppStore((s) => s.currentAlert);
  const showAlert = useAppStore((s) => s.showAlert);
  const dismiss = useAppStore((s) => s.dismissAlert);
  const flagFalse = useAppStore((s) => s.flagFalseAlarm);

  if (!event) return null;
  const level = event.alert_level;
  const color = level === 0 ? '#94a3b8' : LEVEL_COLORS[level as 1 | 2 | 3];

  return (
    <Modal
      animationType="fade"
      transparent
      visible={showAlert}
      onRequestClose={dismiss}
      testID="AlertOverlay"
    >
      <View style={[styles.backdrop, { backgroundColor: `${color}33` }]}>
        <View style={[styles.card, { borderColor: color }]}>
          <View style={[styles.iconCircle, { backgroundColor: `${color}1f` }]}>
            <AlertTriangle size={48} color={color} />
          </View>

          <Text style={styles.levelLabel}>
            {language === 'bn' ? `স্তর ${level}` : `Level ${level}`}
          </Text>

          <Text style={styles.reason}>
            {language === 'bn' ? event.reason_bn : event.reason_en}
          </Text>

          {level === 3 && (
            <Text style={styles.urgentAction}>
              {t('alert_pull_over_action', language)}
            </Text>
          )}

          <View style={styles.actions}>
            <Pressable
              style={[styles.btn, styles.btnSecondary]}
              onPress={flagFalse}
              testID="alert-false-alarm-btn"
            >
              <Text style={styles.btnSecondaryText}>
                {t('alert_false_alarm', language)}
              </Text>
            </Pressable>
            <Pressable
              style={[styles.btn, styles.btnPrimary, { backgroundColor: color }]}
              onPress={dismiss}
              testID="alert-dismiss-btn"
            >
              <Text style={styles.btnPrimaryText}>
                {t('alert_dismiss', language)}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },
  card: {
    width: '100%',
    backgroundColor: '#0b1020',
    borderRadius: 20,
    borderWidth: 2,
    padding: 28,
    alignItems: 'center',
  },
  iconCircle: {
    width: 96,
    height: 96,
    borderRadius: 48,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 20,
  },
  levelLabel: { color: '#94a3b8', fontSize: 14, marginBottom: 8 },
  reason: {
    color: '#f1f5f9',
    fontSize: 22,
    fontWeight: '600',
    textAlign: 'center',
    marginBottom: 16,
  },
  urgentAction: {
    color: '#f87171',
    fontSize: 16,
    fontWeight: '700',
    marginBottom: 16,
  },
  actions: { flexDirection: 'row', gap: 10, marginTop: 12 },
  btn: { flex: 1, paddingVertical: 14, borderRadius: 12, alignItems: 'center' },
  btnSecondary: {
    backgroundColor: 'rgba(148, 163, 184, 0.18)',
  },
  btnSecondaryText: { color: '#cbd5e1', fontSize: 15, fontWeight: '600' },
  btnPrimary: {},
  btnPrimaryText: { color: '#0b1020', fontSize: 15, fontWeight: '700' },
});
