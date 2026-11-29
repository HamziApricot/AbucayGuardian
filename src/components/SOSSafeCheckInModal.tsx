import React, { useEffect, useRef } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  Animated,
  ActivityIndicator,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors, Spacing } from '../constants/theme';
import type { ActiveSilentSOSStatus, CovertTriggerSource } from '../services/SilentSOSService';

interface SOSSafeCheckInModalProps {
  visible: boolean;
  sosStatus: ActiveSilentSOSStatus | null;
  isResolving?: boolean;
  onConfirmSafe: () => void | Promise<void>;
  onKeepSOSActive: () => void;
}

const SOURCE_LABELS: Record<CovertTriggerSource, string> = {
  manual: 'Manual SOS Alert',
  crash: 'Car Crash Alert',
  calculator: 'Stealth PIN SOS',
  weather: 'Quick-Tap SOS',
  volume: 'Volume Button SOS',
};

function formatElapsedTime(triggeredAt?: string): string {
  if (!triggeredAt) return 'Active now';
  const ms = new Date(triggeredAt).getTime();
  if (!Number.isFinite(ms)) return 'Active now';
  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'Triggered just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `Triggered ${mins}m ago`;
  const hrs = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? `Triggered ${hrs}h ${remMins}m ago` : `Triggered ${hrs}h ago`;
}

export const SOSSafeCheckInModal: React.FC<SOSSafeCheckInModalProps> = ({
  visible,
  sosStatus,
  isResolving = false,
  onConfirmSafe,
  onKeepSOSActive,
}) => {
  const pulseAnim = useRef(new Animated.Value(1)).current;
  const scaleAnim = useRef(new Animated.Value(0.94)).current;
  const fadeAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    if (!visible) {
      pulseAnim.setValue(1);
      scaleAnim.setValue(0.94);
      fadeAnim.setValue(0);
      return;
    }

    Animated.parallel([
      Animated.timing(fadeAnim, {
        toValue: 1,
        duration: 200,
        useNativeDriver: true,
      }),
      Animated.spring(scaleAnim, {
        toValue: 1,
        tension: 65,
        friction: 8,
        useNativeDriver: true,
      }),
    ]).start();

    const pulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulseAnim, {
          toValue: 1.14,
          duration: 700,
          useNativeDriver: true,
        }),
        Animated.timing(pulseAnim, {
          toValue: 1,
          duration: 700,
          useNativeDriver: true,
        }),
      ])
    );
    pulseLoop.start();

    return () => {
      pulseLoop.stop();
    };
  }, [visible, fadeAnim, scaleAnim, pulseAnim]);

  if (!visible) return null;

  const sourceLabel = sosStatus?.source ? SOURCE_LABELS[sosStatus.source] || 'SOS Alert' : 'SOS Alert';
  const elapsedLabel = formatElapsedTime(sosStatus?.triggeredAt);

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={onKeepSOSActive}
    >
      <Animated.View style={[styles.backdrop, { opacity: fadeAnim }]}>
        <Animated.View style={[styles.card, { transform: [{ scale: scaleAnim }] }]}>
          <View style={styles.topBand} />

          <View style={styles.iconSection}>
            <Animated.View style={[styles.pulseHalo, { transform: [{ scale: pulseAnim }] }]} />
            <View style={styles.shieldCircle}>
              <Ionicons name="shield-checkmark" size={32} color="#FFFFFF" />
            </View>
          </View>

          <View style={styles.statusPill}>
            <View style={styles.statusDot} />
            <Text style={styles.statusPillText}>YOUR SOS IS CURRENTLY ACTIVE</Text>
          </View>

          <Text style={styles.title}>Are you safe & okay?</Text>
          <Text style={styles.subtitle}>
            Your family currently sees your red danger zone and{' '}
            <Text style={styles.subtitleBold}>IN DANGER</Text> alert on the map. Confirm once you
            are safe to clear the SOS alarm for everyone.
          </Text>

          <View style={styles.metaChipRow}>
            <View style={styles.metaChip}>
              <Ionicons name="warning" size={13} color="#DC2626" />
              <Text style={styles.metaChipText}>{sourceLabel}</Text>
            </View>
            <View style={styles.metaChip}>
              <Ionicons name="time-outline" size={13} color="#475569" />
              <Text style={styles.metaChipText}>{elapsedLabel}</Text>
            </View>
          </View>

          <TouchableOpacity
            style={[styles.safeBtn, isResolving && styles.safeBtnDisabled]}
            onPress={onConfirmSafe}
            disabled={isResolving}
            activeOpacity={0.86}
          >
            {isResolving ? (
              <ActivityIndicator size="small" color="#FFFFFF" />
            ) : (
              <Ionicons name="checkmark-circle" size={22} color="#FFFFFF" />
            )}
            <View style={styles.safeBtnTextCol}>
              <Text style={styles.safeBtnTitle}>
                {isResolving ? 'Clearing SOS Alert...' : "Yes, I'm Safe & Okay"}
              </Text>
              <Text style={styles.safeBtnSub}>
                Removes red zone & danger status and notifies family
              </Text>
            </View>
          </TouchableOpacity>

          <TouchableOpacity
            style={styles.keepBtn}
            onPress={onKeepSOSActive}
            disabled={isResolving}
            activeOpacity={0.8}
          >
            <Ionicons name="radio" size={17} color="#B91C1C" />
            <Text style={styles.keepBtnText}>No, Keep SOS Active</Text>
          </TouchableOpacity>
        </Animated.View>
      </Animated.View>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.62)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: Spacing.lg,
  },
  card: {
    width: '100%',
    maxWidth: 370,
    backgroundColor: '#FFFFFF',
    borderRadius: 28,
    paddingHorizontal: 22,
    paddingTop: 26,
    paddingBottom: 20,
    alignItems: 'center',
    overflow: 'hidden',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.28,
    shadowRadius: 28,
    elevation: 18,
  },
  topBand: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 6,
    backgroundColor: '#DC2626',
  },
  iconSection: {
    width: 82,
    height: 82,
    justifyContent: 'center',
    alignItems: 'center',
    marginBottom: 14,
  },
  pulseHalo: {
    position: 'absolute',
    width: 78,
    height: 78,
    borderRadius: 39,
    backgroundColor: 'rgba(220, 38, 38, 0.16)',
  },
  shieldCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: '#DC2626',
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#DC2626',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 10,
    elevation: 6,
  },
  statusPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    marginBottom: 12,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: '#DC2626',
  },
  statusPillText: {
    fontSize: 10.5,
    fontWeight: '800',
    color: '#B91C1C',
    letterSpacing: 0.6,
  },
  title: {
    fontSize: 23,
    fontWeight: '900',
    color: Colors.text,
    textAlign: 'center',
    marginBottom: 8,
    letterSpacing: -0.3,
  },
  subtitle: {
    fontSize: 13.5,
    lineHeight: 20,
    color: '#475569',
    textAlign: 'center',
    marginBottom: 14,
  },
  subtitleBold: {
    fontWeight: '800',
    color: '#B91C1C',
  },
  metaChipRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'center',
    gap: 8,
    marginBottom: 18,
  },
  metaChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
  },
  metaChipText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#334155',
  },
  safeBtn: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#16A34A',
    paddingVertical: 14,
    paddingHorizontal: 16,
    borderRadius: 18,
    marginBottom: 10,
    shadowColor: '#16A34A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.28,
    shadowRadius: 12,
    elevation: 6,
  },
  safeBtnDisabled: {
    opacity: 0.75,
  },
  safeBtnTextCol: {
    flex: 1,
  },
  safeBtnTitle: {
    fontSize: 16,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  safeBtnSub: {
    fontSize: 11.5,
    color: 'rgba(255,255,255,0.88)',
    marginTop: 2,
    fontWeight: '500',
  },
  keepBtn: {
    width: '100%',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    paddingHorizontal: 14,
    borderRadius: 16,
    backgroundColor: '#FFF1F2',
    borderWidth: 1,
    borderColor: '#FECDD3',
  },
  keepBtnText: {
    fontSize: 14,
    fontWeight: '700',
    color: '#B91C1C',
  },
});
