import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Eye } from 'lucide-react-native';

import { useAppStore } from '@/store/useAppStore';
import { t } from '@/i18n/strings';

export interface SplashScreenProps {
  onContinue: () => void;
}

export function SplashScreen({ onContinue }: SplashScreenProps) {
  const language = useAppStore((s) => s.language);

  React.useEffect(() => {
    const timer = setTimeout(onContinue, 1200);
    return () => clearTimeout(timer);
  }, [onContinue]);

  return (
    <View style={styles.root} testID="SplashScreen">
      <View style={styles.iconCircle}>
        <Eye size={64} color="#7dd3fc" />
      </View>
      <Text style={styles.appName}>{t('app_name', language)}</Text>
      <Text style={styles.tagline}>{t('app_tagline', language)}</Text>
      <ActivityIndicator color="#7dd3fc" style={styles.spinner} />
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#0b1020',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 16,
  },
  iconCircle: {
    width: 128,
    height: 128,
    borderRadius: 64,
    backgroundColor: 'rgba(125, 211, 252, 0.12)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  appName: { color: '#f1f5f9', fontSize: 36, fontWeight: '700', marginTop: 12 },
  tagline: { color: '#94a3b8', fontSize: 16 },
  spinner: { marginTop: 24 },
});
