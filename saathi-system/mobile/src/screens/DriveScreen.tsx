/**
 * DriveScreen — the live monitoring UI.
 *
 * For the project submission this is intentionally compact and
 * data-forward (matches the FE's "dashboard mode"). The companion /
 * HUD modes from the FE can be ported here in a follow-up.
 *
 * Layout:
 *   - Status badge (Alert / Tired / Face not visible)
 *   - Three big metric tiles (PERCLOS, Blink rate, Fatigue score)
 *   - Trip elapsed time
 *   - Start/Stop button
 *   - Floating AlertOverlay when an event fires
 */

import React, { useMemo } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { Eye, Activity, Brain, Play, Square } from 'lucide-react-native';

import { useAppStore } from '@/store/useAppStore';
import { useDetectionLoop } from '@/hooks/useDetectionLoop';
import { SaathiClient } from '@/services/saathiClient';
import { t } from '@/i18n/strings';
import { AlertOverlay } from '@/components/AlertOverlay';

export interface DriveScreenProps {
  client: SaathiClient;
}

export function DriveScreen({ client }: DriveScreenProps) {
  const language = useAppStore((s) => s.language);
  const perclos = useAppStore((s) => s.perclosScore);
  const blink = useAppStore((s) => s.blinkRate);
  const fatigue = useAppStore((s) => s.fatigueScore);
  const aiConf = useAppStore((s) => s.aiConfidence);
  const elapsed = useAppStore((s) => s.tripElapsedSeconds);
  const showAlert = useAppStore((s) => s.showAlert);
  const lastError = useAppStore((s) => s.lastError);

  const loop = useDetectionLoop({ client });

  const status = useMemo(() => {
    if (aiConf < 1) return t('drive_status_no_face', language);
    if (perclos > 40 || fatigue > 55)
      return t('drive_status_drowsy', language);
    return t('drive_status_alert', language);
  }, [aiConf, perclos, fatigue, language]);

  const statusColor =
    aiConf < 1 ? '#94a3b8'
      : perclos > 40 || fatigue > 55 ? '#fb923c' : '#86efac';

  return (
    <View style={styles.root} testID="DriveScreen">
      <ScrollView contentContainerStyle={styles.content}>
        <View style={[styles.statusBadge, { borderColor: statusColor }]}>
          <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
          <Text style={[styles.statusText, { color: statusColor }]}>
            {status}
          </Text>
        </View>

        <Text style={styles.elapsed}>{formatElapsed(elapsed)}</Text>

        <View style={styles.tiles}>
          <MetricTile
            icon={<Eye size={22} color="#7dd3fc" />}
            label={t('drive_perclos_label', language)}
            value={`${Math.round(perclos)}%`}
          />
          <MetricTile
            icon={<Activity size={22} color="#22d3ee" />}
            label={t('drive_blink_rate_label', language)}
            value={`${Math.round(blink)}${t('drive_per_min', language)}`}
          />
          <MetricTile
            icon={<Brain size={22} color="#a78bfa" />}
            label={t('drive_fatigue_label', language)}
            value={`${Math.round(fatigue)}/100`}
            valueTone={fatigue > 55 ? '#fb923c' : '#f1f5f9'}
          />
        </View>

        {lastError && (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{lastError}</Text>
          </View>
        )}
      </ScrollView>

      <Pressable
        style={({ pressed }) => [
          styles.controlBtn,
          loop.isRunning ? styles.stopBtn : styles.startBtn,
          pressed && styles.controlBtnPressed,
        ]}
        onPress={() => (loop.isRunning ? loop.stop() : loop.start())}
        testID="drive-control-btn"
      >
        {loop.isRunning ? (
          <Square size={20} color="#0b1020" fill="#0b1020" />
        ) : (
          <Play size={20} color="#0b1020" fill="#0b1020" />
        )}
        <Text style={styles.controlBtnText}>
          {loop.isRunning
            ? language === 'bn' ? 'বন্ধ করুন' : 'Stop'
            : language === 'bn' ? 'মনিটরিং শুরু করুন' : 'Start monitoring'}
        </Text>
      </Pressable>

      {showAlert && <AlertOverlay />}
    </View>
  );
}

function MetricTile({
  icon,
  label,
  value,
  valueTone,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  valueTone?: string;
}) {
  return (
    <View style={styles.tile}>
      <View style={styles.tileHead}>
        {icon}
        <Text style={styles.tileLabel}>{label}</Text>
      </View>
      <Text style={[styles.tileValue, valueTone ? { color: valueTone } : null]}>
        {value}
      </Text>
    </View>
  );
}

function formatElapsed(s: number): string {
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
    : `${m}:${String(sec).padStart(2, '0')}`;
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#0b1020' },
  content: { padding: 24, paddingTop: 64 },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 20,
    borderWidth: 1.5,
    gap: 8,
  },
  statusDot: { width: 10, height: 10, borderRadius: 5 },
  statusText: { fontSize: 14, fontWeight: '600' },
  elapsed: {
    color: '#f1f5f9',
    fontSize: 56,
    fontWeight: '300',
    marginTop: 16,
    marginBottom: 32,
    fontVariant: ['tabular-nums'],
  },
  tiles: { gap: 12 },
  tile: {
    backgroundColor: 'rgba(15, 23, 42, 0.7)',
    borderRadius: 16,
    padding: 20,
  },
  tileHead: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 12 },
  tileLabel: { color: '#94a3b8', fontSize: 14, fontWeight: '500' },
  tileValue: { color: '#f1f5f9', fontSize: 36, fontWeight: '600', fontVariant: ['tabular-nums'] },
  errorBox: {
    backgroundColor: 'rgba(248, 113, 113, 0.12)',
    padding: 12,
    borderRadius: 10,
    marginTop: 16,
  },
  errorText: { color: '#fca5a5', fontSize: 13 },
  controlBtn: {
    position: 'absolute',
    bottom: 32,
    left: 24,
    right: 24,
    paddingVertical: 18,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    flexDirection: 'row',
    gap: 10,
  },
  startBtn: { backgroundColor: '#7dd3fc' },
  stopBtn: { backgroundColor: '#fda4af' },
  controlBtnPressed: { opacity: 0.85 },
  controlBtnText: { color: '#0b1020', fontSize: 17, fontWeight: '700' },
});
