import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Animated, DeviceEventEmitter, StyleSheet, Text, TouchableOpacity, Vibration, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import { useAuth } from '../context/AuthContext';
import { getPresetForCategory, PLACES_UPDATED_EVENT } from '../services/PlaceService';
import { HOME_UPDATED_EVENT } from '../services/HomeService';
import {
  FAMILY_MEMBER_ACTIVITY_EVENT,
  recordIncomingMemberActivity,
  startGlobalFamilyActivityMonitor,
  type MemberActivitySnapshot,
} from '../services/ActivityTelemetryService';
import { syncCircleGeofences } from '../services/GeofenceMonitorService';
import { formatFromAgo } from '../utils/tracking';

export const GlobalPlaceActivityPopup: React.FC<{
  onLocateMember?: (userId: string) => void;
}> = ({ onLocateMember }) => {
  const { user } = useAuth();
  const insets = useSafeAreaInsets();
  const [banner, setBanner] = useState<MemberActivitySnapshot | null>(null);
  const translateY = useRef(new Animated.Value(-140)).current;
  const opacity = useRef(new Animated.Value(0)).current;
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dedupeRef = useRef<Set<string>>(new Set());

  const dismiss = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current);
    Animated.parallel([
      Animated.timing(translateY, { toValue: -140, duration: 220, useNativeDriver: true }),
      Animated.timing(opacity, { toValue: 0, duration: 190, useNativeDriver: true }),
    ]).start(({ finished }) => {
      if (finished) setBanner(null);
    });
  }, [translateY, opacity]);

  const showPopup = useCallback(
    (snap: MemberActivitySnapshot) => {
      if (!snap || snap.kind !== 'place' || !snap.placeLabel || snap.userId === user?.id) return;
      const key = `${snap.userId}:${snap.placeId || snap.placeLabel}:${snap.eventType}:${Math.floor(
        snap.timestampMs / (3 * 60_000)
      )}`;
      if (dedupeRef.current.has(key)) return;
      dedupeRef.current.add(key);

      if (timerRef.current) clearTimeout(timerRef.current);
      translateY.setValue(-140);
      opacity.setValue(0);
      setBanner(snap);
      Vibration.vibrate([0, 180, 90, 180]);

      Animated.parallel([
        Animated.spring(translateY, { toValue: 0, damping: 16, stiffness: 190, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 220, useNativeDriver: true }),
      ]).start();

      timerRef.current = setTimeout(dismiss, 9000);
    },
    [user?.id, translateY, opacity, dismiss]
  );

  useEffect(() => {
    if (!user?.id) return;

    const stopMonitor = startGlobalFamilyActivityMonitor(user.id);
    syncCircleGeofences(user.id);

    const homeSub = DeviceEventEmitter.addListener(HOME_UPDATED_EVENT, () => syncCircleGeofences(user.id));
    const placeSub = DeviceEventEmitter.addListener(PLACES_UPDATED_EVENT, () => syncCircleGeofences(user.id));
    const actSub = DeviceEventEmitter.addListener(FAMILY_MEMBER_ACTIVITY_EVENT, async (payload: any) => {
      const map = await recordIncomingMemberActivity(payload).catch(() => null);
      const snap = payload?.user_id && map ? map[payload.user_id] : null;
      if (snap) showPopup(snap);
    });

    return () => {
      stopMonitor();
      homeSub.remove();
      placeSub.remove();
      actSub.remove();
    };
  }, [user?.id, showPopup]);

  if (!banner) return null;
  const preset = getPresetForCategory(banner.placeCategory || 'other');

  return (
    <Animated.View
      style={[
        styles.card,
        { top: insets.top + 12, opacity, transform: [{ translateY }] },
      ]}
    >
      <View style={[styles.iconWrap, { backgroundColor: preset.color }]}>
        <Ionicons name={preset.icon as any} size={20} color="#FFFFFF" />
      </View>
      <View style={styles.textCol}>
        <Text style={styles.title} numberOfLines={1}>
          {banner.memberName || 'Family Member'}{' '}
          {banner.eventType === 'left' ? 'left' : 'arrived at'} {banner.placeLabel}
        </Text>
        <Text style={styles.sub} numberOfLines={1}>
          {formatFromAgo(new Date(banner.timestampMs).toISOString())} • Circle Place Alert
        </Text>
      </View>
      {onLocateMember && (
        <TouchableOpacity
          style={styles.locateBtn}
          onPress={() => {
            onLocateMember(banner.userId);
            dismiss();
          }}
        >
          <Text style={styles.locateText}>Locate</Text>
        </TouchableOpacity>
      )}
      <TouchableOpacity onPress={dismiss} style={styles.closeBtn}>
        <Ionicons name="close" size={16} color="#64748B" />
      </TouchableOpacity>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  card: {
    position: 'absolute',
    left: 16,
    right: 16,
    zIndex: 10050,
    backgroundColor: '#FFFFFF',
    borderRadius: 18,
    padding: 12,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.2,
    shadowRadius: 12,
    elevation: 14,
  },
  iconWrap: { width: 38, height: 38, borderRadius: 12, alignItems: 'center', justifyContent: 'center' },
  textCol: { flex: 1 },
  title: { fontSize: 13.5, fontWeight: '800', color: '#0F172A' },
  sub: { fontSize: 11.5, fontWeight: '600', color: '#64748B', marginTop: 2 },
  locateBtn: { backgroundColor: '#EEF2FF', paddingHorizontal: 11, paddingVertical: 6, borderRadius: 999 },
  locateText: { color: '#4F46E5', fontSize: 12, fontWeight: '800' },
  closeBtn: { padding: 4 },
});
