import React, { useRef, useState, useEffect, useImperativeHandle, forwardRef, useMemo } from 'react';
import { StyleSheet, View, Text, TouchableOpacity, Alert, Platform, Animated, Easing } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { HeadingBeamSvg, AvatarPinHub, BatteryPinStack } from './MarkerVisuals';
import MapView, { Marker, Polyline, Circle, UrlTile } from './Map';
import { getTrackingStatus, formatSinceClockTime } from '../utils/tracking';
import { fetchAndCacheSafetyPOIs, INITIAL_SAFETY_GEOJSON } from '../services/SafetyPOIService';
import { Colors } from '../constants/theme';
import type { FamilyMember3D, FamilyMap3DHandle, FamilyMap3DProps } from './FamilyMap3D';
import { formatAtHomeDuration } from '../services/HomeService';
import { useAdaptiveMemberCoordinates } from '../utils/smoothLocation';
import { MapLayerPickerModal, type MapLayerMode } from './MapLayerPickerModal';
import { WindParticleOverlay } from './WindParticleOverlay';
import { WeatherHUD, type WeatherDisplayMode } from './WeatherHUD';
import {
  fetchRainViewerFrames,
  fetchPointForecast,
  getRainViewerTileUrl,
  getCurrentHourIndex,
  type RainViewerData,
  type PointForecast,
} from '../services/WeatherService';

const POI_CONFIG: Record<string, { color: string; icon: keyof typeof Ionicons.glyphMap; label: string }> = {
  evacuation: { color: '#16A34A', icon: 'shield-checkmark', label: 'Evacuation Shelter' },
  hospital: { color: '#DC2626', icon: 'medkit', label: 'Hospital / Clinic' },
  fire_station: { color: '#EA580C', icon: 'flame', label: 'Fire Station' },
  police: { color: '#1D4ED8', icon: 'shield', label: 'Police Station' },
  school: { color: '#7C3AED', icon: 'school', label: 'School / Campus' },
};

/**
 * Premium Animated Family Marker with:
 * 1. Tactile spring drop-in & fade entrance when appearing
 * 2. Smooth scale and white name box expansion when focused
 * 3. Continuous radar pulse wave for active members
 * 4. Automatic tracksViewChanges freeze for 60fps buttery zoom & pan
 */
const FlatHeadingIndicator: React.FC<{
  heading: number;
  markerColor: string;
  isSelf: boolean;
  isSOS?: boolean;
  gradId?: string;
}> = React.memo(({ heading, markerColor, isSelf, isSOS = false, gradId = 'flat' }) => {
  const beamColor = isSOS ? '#EF4444' : isSelf ? '#2563EB' : markerColor;
  const safeId = gradId.replace(/[^a-zA-Z0-9_-]/g, '') || 'flat';

  return (
    <View
      style={[
        styles.flatHeadingContainer,
        Platform.OS === 'ios' ? { transform: [{ rotate: `${heading}deg` }] } : undefined,
      ]}
      pointerEvents="none"
    >
      <HeadingBeamSvg color={beamColor} gradientId={`expo-heading-${safeId}`} />
    </View>
  );
});

/**
 * Animated concentric radar ripples rendered at ground zero of a family member in distress.
 */
const AnimatedDangerRadar: React.FC = React.memo(() => {
  const wave1 = useRef(new Animated.Value(0)).current;
  const wave2 = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const makeAnim = (val: Animated.Value, delay: number) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(delay),
          Animated.timing(val, {
            toValue: 1,
            duration: 1800,
            easing: Easing.out(Easing.ease),
            useNativeDriver: false,
          }),
          Animated.timing(val, {
            toValue: 0,
            duration: 0,
            useNativeDriver: false,
          }),
        ])
      );

    const a1 = makeAnim(wave1, 0);
    const a2 = makeAnim(wave2, 900);
    a1.start();
    a2.start();

    return () => {
      a1.stop();
      a2.stop();
    };
  }, []);

  return (
    <View style={styles.dangerRadarContainer} pointerEvents="none">
      <Animated.View
        style={[
          styles.dangerRadarWave,
          {
            transform: [
              {
                scale: wave1.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.6, 3.4],
                }),
              },
            ],
            opacity: wave1.interpolate({
              inputRange: [0, 0.6, 1],
              outputRange: [0.85, 0.4, 0],
            }),
          },
        ]}
      />
      <Animated.View
        style={[
          styles.dangerRadarWave,
          {
            transform: [
              {
                scale: wave2.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.6, 3.4],
                }),
              },
            ],
            opacity: wave2.interpolate({
              inputRange: [0, 0.6, 1],
              outputRange: [0.85, 0.4, 0],
            }),
          },
        ]}
      />
      <View style={styles.dangerRadarCenterDot} />
    </View>
  );
});

const AnimatedFamilyMarker: React.FC<{
  member: FamilyMember3D;
  isSelected: boolean;
  isSelf: boolean;
  isTarget: boolean;
  isNavigating: boolean;
  markerColor: string;
  status: any;
  isZoomedIn: boolean;
  onPress: () => void;
}> = ({
  member,
  isSelected,
  isSelf,
  isTarget,
  isNavigating,
  markerColor,
  status,
  isZoomedIn,
  onPress,
}) => {
  const isSOS = Boolean(member.isSOS);

  // 1. Marker Entrance Drop-In Animation (useNativeDriver: false so react-native-maps renders into Bitmap on Android)
  const markerScale = useRef(new Animated.Value(0.88)).current;
  const markerOpacity = useRef(new Animated.Value(1)).current;
  const markerTranslateY = useRef(new Animated.Value(-10)).current;

  // 2. Avatar Selection Scale Animation
  const avatarScale = useRef(new Animated.Value(isSOS ? 1.25 : isSelected ? 1.15 : 1)).current;

  // 3. Name Box Expansion & Collapse Animation (both in and out)
  const isExpanded = isSelected || isSOS;
  const hasAmbientStatus = Boolean(member.isAtHome && !isSOS) || Boolean(member.statusLabel);
  const shouldShowPill = isExpanded || (isZoomedIn && hasAmbientStatus);

  const [renderPill, setRenderPill] = useState(shouldShowPill);
  const [showExpandedCard, setShowExpandedCard] = useState(isExpanded);
  const pillZoomAnim = useRef(new Animated.Value(shouldShowPill ? 1 : 0)).current;
  const expandAnim = useRef(new Animated.Value(isExpanded ? 1 : 0)).current;
  const prevShouldShowRef = useRef(shouldShowPill);

  // 4. Critical: tracksViewChanges must be true during animations so Google Maps paints every frame!
  const [tracksViewChanges, setTracksViewChanges] = useState(true);

  // Entrance drop-in bounce animation
  useEffect(() => {
    setTracksViewChanges(true);
    Animated.parallel([
      Animated.spring(markerScale, {
        toValue: 1,
        friction: 5,
        tension: 55,
        useNativeDriver: false,
      }),
      Animated.timing(markerOpacity, {
        toValue: 1,
        duration: 280,
        useNativeDriver: false,
      }),
      Animated.spring(markerTranslateY, {
        toValue: 0,
        friction: 5.5,
        tension: 60,
        useNativeDriver: false,
      }),
    ]).start(() => {
      setTimeout(() => setTracksViewChanges(false), 200);
    });
  }, []);

  // 1. Enter & exit pill animation
  useEffect(() => {
    const wasShowing = prevShouldShowRef.current;
    prevShouldShowRef.current = shouldShowPill;
    setTracksViewChanges(true);

    if (shouldShowPill) {
      if (!wasShowing) {
        pillZoomAnim.setValue(0.05);
        setRenderPill(true);
      }
      pillZoomAnim.stopAnimation();
      Animated.spring(pillZoomAnim, {
        toValue: 1,
        damping: 15,
        stiffness: 200,
        mass: 0.85,
        useNativeDriver: false,
      }).start(() => {
        setTimeout(() => setTracksViewChanges(false), 80);
      });
    } else {
      pillZoomAnim.stopAnimation();
      Animated.timing(pillZoomAnim, {
        toValue: 0,
        duration: 220,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: false,
      }).start(({ finished }) => {
        if (finished) setRenderPill(false);
        setTimeout(() => setTracksViewChanges(false), 80);
      });
    }
  }, [shouldShowPill, pillZoomAnim]);

  // 2. Smooth avatar & card expand/collapse transition
  useEffect(() => {
    setTracksViewChanges(true);

    if (isExpanded) {
      setShowExpandedCard(true);
      expandAnim.stopAnimation();
      Animated.parallel([
        Animated.spring(avatarScale, {
          toValue: isSOS ? 1.25 : 1.15,
          friction: 6,
          tension: 70,
          useNativeDriver: false,
        }),
        Animated.spring(expandAnim, {
          toValue: 1,
          damping: 16,
          stiffness: 210,
          mass: 0.85,
          useNativeDriver: false,
        }),
      ]).start(() => {
        setTimeout(() => setTracksViewChanges(false), 80);
      });
    } else {
      expandAnim.stopAnimation();
      Animated.parallel([
        Animated.spring(avatarScale, {
          toValue: 1,
          friction: 6,
          tension: 70,
          useNativeDriver: false,
        }),
        Animated.timing(expandAnim, {
          toValue: 0,
          duration: 200,
          easing: Easing.inOut(Easing.cubic),
          useNativeDriver: false,
        }),
      ]).start(({ finished }) => {
        if (finished) setShowExpandedCard(false);
        setTimeout(() => setTracksViewChanges(false), 80);
      });
    }
  }, [isExpanded, isSOS, avatarScale, expandAnim]);

  // Live battery health calculations
  const batteryPct =
    member.batteryLevel != null && member.batteryLevel >= 0
      ? Math.round(member.batteryLevel > 1 ? member.batteryLevel : member.batteryLevel * 100)
      : null;
  const isCharging = Boolean(member.isCharging);
  const batteryColor = isCharging
    ? '#059669'
    : batteryPct != null && batteryPct <= 20
    ? '#DC2626'
    : batteryPct != null && batteryPct <= 50
    ? '#D97706'
    : '#16A34A';
  const batteryHealthStr = isCharging
    ? 'Charging'
    : batteryPct != null && batteryPct <= 15
    ? 'Critical'
    : batteryPct != null && batteryPct <= 25
    ? 'Low'
    : batteryPct != null && batteryPct <= 50
    ? 'Fair'
    : 'Good';

  // When speed, battery, charging, heading, or SOS status update, unfreeze tracksViewChanges
  useEffect(() => {
    setTracksViewChanges(true);
    const timer = setTimeout(() => {
      setTracksViewChanges(false);
    }, 1200); // Give Android Google Maps enough time to decode remote avatar images
    return () => clearTimeout(timer);
  }, [
    member.avatarUrl,
    member.speed,
    member.batteryLevel,
    member.isCharging,
    member.lowPowerMode,
    member.heading,
    member.accuracy,
    status.isActive,
    member.isSOS,
  ]);

  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!member.isAtHome && !member.statusLabel) return;
    const interval = setInterval(() => {
      setNowMs(Date.now());
      setTracksViewChanges(true);
      setTimeout(() => setTracksViewChanges(false), 150);
    }, 30_000);
    return () => clearInterval(interval);
  }, [member.isAtHome, member.statusLabel]);

  const isBadgeOpen = renderPill;
  const atHomeLabel =
    member.isAtHome && !isSOS
      ? formatAtHomeDuration(member.atHomeSinceMs ?? nowMs, nowMs)
      : null;
  const displayStatusLabel = member.statusLabel || atHomeLabel;
  const statusAccent = member.badgeColor || (member.isAtHome ? '#4F46E5' : markerColor);
  const statusIonicon = member.statusIcon || (member.isAtHome ? 'home' : 'checkmark-circle');

  return (
    <Marker
      coordinate={{ latitude: member.latitude, longitude: member.longitude }}
      anchor={{ x: 0.5, y: 0.5 }}
      zIndex={isSOS ? 999 : isSelf ? 400 : isTarget ? 380 : isSelected ? 350 : 300}
      onPress={onPress}
      tracksViewChanges={tracksViewChanges}
    >
      <Animated.View
        style={[
          styles.markerContainer,
          {
            opacity: markerOpacity,
            transform: [
              { scale: markerScale },
              { translateY: markerTranslateY },
            ],
          },
        ]}
      >
        {/* Animated Info Pill (Crisp White Name Box or At-Home Dialogue) */}
        {isBadgeOpen && (
          <Animated.View
            style={{
              alignItems: 'center',
              opacity: pillZoomAnim,
              transform: [
                {
                  scale: pillZoomAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [0.78, 1],
                  }),
                },
                {
                  translateY: pillZoomAnim.interpolate({
                    inputRange: [0, 1],
                    outputRange: [8, 0],
                  }),
                },
              ],
            }}
          >
            <Animated.View
              style={[
                styles.infoBadge,
                styles.infoBadgeSelected,
                {
                  borderLeftColor: isSOS ? '#DC2626' : member.isAtHome ? '#4F46E5' : markerColor,
                  borderLeftWidth: 3.5,
                  transform: showExpandedCard
                    ? [
                        {
                          scale: expandAnim.interpolate({
                            inputRange: [0, 1],
                            outputRange: [0.9, 1],
                          }),
                        },
                      ]
                    : undefined,
                },
                isSOS && styles.infoBadgeDanger,
              ]}
            >
              {showExpandedCard ? (
                <>
                  <View style={styles.markerTitleRow}>
                    <View style={[styles.markerTitleDot, { backgroundColor: isSOS ? '#DC2626' : markerColor }]} />
                    <Text style={[styles.memberName, isSOS && styles.memberNameDanger]} numberOfLines={1}>
                      {isSOS ? `🚨 ${member.name} (IN DANGER!)` : isSelf ? 'You (Live)' : isTarget ? `${member.name} (Destination)` : member.name}
                    </Text>
                  </View>
                  {displayStatusLabel && !isSOS && (
                    <View style={styles.atHomePillRow}>
                      <Ionicons name={statusIonicon as any} size={10} color={statusAccent} />
                      <Text style={[styles.atHomePillText, { color: statusAccent }]}>{displayStatusLabel}</Text>
                    </View>
                  )}
                  {(isSOS || isSelf || status.isActive || member.statusKind !== 'offline' || batteryPct !== null || (member.statusArrivedAtMs ?? member.atHomeSinceMs) != null) && (
                    <Text style={[styles.metaText, isSOS && styles.metaTextDanger]}>
                      {isSOS
                        ? `🚨 SOS DISTRESS ACTIVE • ±${Math.round(member.accuracy || 5)}m${batteryPct !== null ? ` • ${isCharging ? '⚡' : '🔋'} ${batteryPct}% (${batteryHealthStr})` : ''}`
                        : (member.statusArrivedAtMs ?? member.atHomeSinceMs) != null
                          ? formatSinceClockTime((member.statusArrivedAtMs ?? member.atHomeSinceMs)!)
                          : isSelf
                          ? `${member.speed > 1 ? `${Math.round(member.speed * 3.6)} km/h • ` : ''}Live GPS${batteryPct !== null ? ` • ${isCharging ? '⚡' : '🔋'} ${batteryPct}% ${batteryHealthStr}` : ''} • ±${Math.round(member.accuracy || 5)}m`
                          : status.isActive
                            ? `${member.speed > 1 ? `Moving ${Math.round(member.speed * 3.6)} km/h` : 'Stationary'}${batteryPct !== null ? ` • ${isCharging ? '⚡' : '🔋'} ${batteryPct}% ${batteryHealthStr}` : ''} • ±${Math.round(member.accuracy || 5)}m`
                            : member.statusKind === 'offline'
                              ? (batteryPct !== null ? `${isCharging ? '⚡' : '🔋'} ${batteryPct}%` : `Offline • ${status.fromAgo}`)
                              : `Offline • ${status.fromAgo}${batteryPct !== null ? ` • ${isCharging ? '⚡' : ''}${batteryPct}%` : ''}`}
                    </Text>
                  )}
                </>
              ) : (
                <View style={styles.atHomePillRow}>
                  <Ionicons name={statusIonicon as any} size={11} color={statusAccent} />
                  <Text style={[styles.atHomePillText, { color: statusAccent }]}>{displayStatusLabel}</Text>
                </View>
              )}
            </Animated.View>

            {/* Downward Pointer Triangle */}
            <View
              style={[
                styles.nameBoxPointer,
                isSOS && styles.nameBoxPointerDanger,
              ]}
            />
          </Animated.View>
        )}

        {/* Triple-Ring Porcelain-Bezel Avatar Hub */}
        <AvatarPinHub
          avatarUrl={member.avatarUrl}
          name={member.name}
          isSelf={isSelf}
          isSOS={isSOS}
          isSelected={isSelected}
          ringColor={isSOS ? '#DC2626' : isSelf && isNavigating ? '#2563EB' : markerColor}
          statusColor={member.speed > 1 ? '#22C55E' : status.color}
          avatarScale={avatarScale}
        />

        {/* Bottom Stack: Live Battery Pill + Curved Teardrop Pin Tip */}
        <BatteryPinStack
          batteryPct={batteryPct}
          isCharging={isCharging}
          batteryColor={batteryColor}
          ringColor={isSOS ? '#DC2626' : isSelf && isNavigating ? '#2563EB' : markerColor}
          marginTop={-7}
        />
      </Animated.View>
    </Marker>
  );
};

export const FamilyMapExpo = forwardRef<FamilyMap3DHandle, FamilyMap3DProps>(
  (
    {
      members,
      familyHomes = [],
      onPressHome,
      savedPlaces = [],
      onPressPlace,
      onCameraCenterChange,
      selectedMemberId: propSelectedId,
      onSelectMember,
      onCancelFocus,
      showMemberStrip = false,
      onMapInteraction,
      showSafetyPOIs = true,
      navigationRoute,
      initialWeatherVisible = false,
      isWeatherVisible: controlledWeatherVisible,
      onToggleWeather: controlledOnToggleWeather,
      weatherMode: controlledWeatherMode,
      activeTileUrl: controlledActiveTileUrl,
      windSpeedMs: controlledWindSpeedMs,
      windDirectionDeg: controlledWindDirectionDeg,
      weatherBottomOffset,
    },
    ref
  ) => {
    const mapRef = useRef<any>(null);
    const isMarkerTappedRef = useRef(false);
    const [mapMode, setMapMode] = useState<MapLayerMode>('auto');
    const [showLayerMenu, setShowLayerMenu] = useState(false);
    const [isAutoSatellite, setIsAutoSatellite] = useState<boolean>(false);
    const [showStatusPills, setShowStatusPills] = useState<boolean>(true);
    const smoothCoords = useAdaptiveMemberCoordinates(members);
    const [internalSelectedId, setInternalSelectedId] = useState<string | null>(
      members[0]?.id ?? null
    );
    const [safetyGeoJSON, setSafetyGeoJSON] = useState<GeoJSON.FeatureCollection>(INITIAL_SAFETY_GEOJSON);

    // Weather state (controlled from parent screen or internal fallback)
    const isControlled = controlledWeatherVisible !== undefined;
    const [internalWeatherVisible, setInternalWeatherVisible] = useState<boolean>(initialWeatherVisible);
    const [internalWeatherMode, setInternalWeatherMode] = useState<WeatherDisplayMode>('both');
    const [radarData, setRadarData] = useState<RainViewerData | null>(null);
    const [activeFrameIndex, setActiveFrameIndex] = useState<number>(0);
    const [pointForecast, setPointForecast] = useState<PointForecast | null>(null);
    const [selectedHourIndex, setSelectedHourIndex] = useState<number>(0);
    const [isLoadingWeather, setIsLoadingWeather] = useState<boolean>(false);
    const [isCameraMoving, setIsCameraMoving] = useState<boolean>(false);

    const isWeatherVisible = isControlled ? Boolean(controlledWeatherVisible) : internalWeatherVisible;
    const weatherMode = controlledWeatherMode ?? internalWeatherMode;

    const activeSelectedId = propSelectedId !== undefined ? propSelectedId : internalSelectedId;

    const centerLat = members[0]?.latitude ?? 14.7275;
    const centerLng = members[0]?.longitude ?? 120.5378;

    // Filter displayed members:
    // In normal mode: keep all family members on the map so they don't abruptly vanish when focusing!
    // In navigation/route mode: focus on You and the target destination member.
    const displayedMembers = React.useMemo(() => {
      if (navigationRoute) {
        const youMember = members.find((m) => m.relationship === 'You') || members[0];
        const targetMember = navigationRoute.targetMemberId
          ? members.find((m) => m.id === navigationRoute.targetMemberId)
          : members.find((m) => m.id === activeSelectedId);

        const list: FamilyMember3D[] = [];
        if (youMember) list.push(youMember);
        if (targetMember && targetMember.id !== youMember?.id) {
          list.push(targetMember);
        }
        // Always retain any family member in active SOS so distress status is never lost
        members.forEach((m) => {
          if (m.isSOS && !list.some((existing) => existing.id === m.id)) {
            list.push(m);
          }
        });
        return list;
      }

      return members;
    }, [members, navigationRoute]);

    const [dangerPulseRadius, setDangerPulseRadius] = useState(60);

    // Smoothly expand and pulse danger radius when any family member is in SOS distress
    useEffect(() => {
      const hasSOS = displayedMembers.some((m) => m.isSOS);
      if (!hasSOS) return;

      let expanding = true;
      const interval = setInterval(() => {
        setDangerPulseRadius((prev) => {
          if (prev >= 92) expanding = false;
          if (prev <= 42) expanding = true;
          return expanding ? prev + 3 : prev - 3;
        });
      }, 55);

      return () => clearInterval(interval);
    }, [displayedMembers]);

    // Load safety POIs around user area
    useEffect(() => {
      if (!showSafetyPOIs) return;
      const bbox: [number, number, number, number] = [
        centerLat - 0.08,
        centerLng - 0.08,
        centerLat + 0.08,
        centerLng + 0.08,
      ];
      fetchAndCacheSafetyPOIs(bbox)
        .then(setSafetyGeoJSON)
        .catch((err) => console.warn('[SafetyPOIService] Load error:', err));
    }, [centerLat, centerLng, showSafetyPOIs]);

    // Load weather data on demand or when center changes (only when not controlled from parent)
    useEffect(() => {
      if (isControlled || !isWeatherVisible) return;
      let isMounted = true;
      setIsLoadingWeather(true);

      Promise.all([
        fetchRainViewerFrames(),
        fetchPointForecast(centerLat, centerLng),
      ])
        .then(([rvData, fcData]) => {
          if (!isMounted) return;
          setRadarData(rvData);
          if (rvData.frames.length > 0) {
            setActiveFrameIndex(rvData.frames.length - 1);
          }
          if (fcData) {
            setPointForecast(fcData);
            setSelectedHourIndex(getCurrentHourIndex(fcData.hourly));
          }
          setIsLoadingWeather(false);
        })
        .catch((err) => {
          console.warn('[FamilyMapExpo] Weather load error:', err);
          if (isMounted) setIsLoadingWeather(false);
        });

      return () => {
        isMounted = false;
      };
    }, [isControlled, isWeatherVisible, centerLat, centerLng]);

    const activeTileUrl = useMemo(() => {
      if (controlledActiveTileUrl !== undefined) return controlledActiveTileUrl;
      if (!radarData || !radarData.frames || radarData.frames.length === 0) return null;
      const frame = radarData.frames[activeFrameIndex] || radarData.frames[radarData.frames.length - 1];
      if (!frame) return null;
      return getRainViewerTileUrl(radarData.host, frame.path, 512, 2, 1, 1);
    }, [controlledActiveTileUrl, radarData, activeFrameIndex]);

    const currentWindSpeedMs = useMemo(() => {
      if (controlledWindSpeedMs !== undefined) return controlledWindSpeedMs;
      if (!pointForecast?.hourly?.wind_speed_10m) return 3.5;
      const speedKmh = pointForecast.hourly.wind_speed_10m[selectedHourIndex] ?? 12;
      return speedKmh / 3.6;
    }, [controlledWindSpeedMs, pointForecast, selectedHourIndex]);

    const currentWindDirectionDeg = useMemo(() => {
      if (controlledWindDirectionDeg !== undefined) return controlledWindDirectionDeg;
      if (!pointForecast?.hourly?.wind_direction_10m) return 45;
      return pointForecast.hourly.wind_direction_10m[selectedHourIndex] ?? 45;
    }, [controlledWindDirectionDeg, pointForecast, selectedHourIndex]);

    const handleFocusOnMember = (member: FamilyMember3D) => {
      isMarkerTappedRef.current = true;
      setTimeout(() => {
        isMarkerTappedRef.current = false;
      }, 350);

      setInternalSelectedId(member.id);
      onSelectMember?.(member);
      // Smooth cinematic zoom directly on the focused member
      mapRef.current?.animateToRegion({
        latitude: member.latitude,
        longitude: member.longitude,
        latitudeDelta: 0.005,
        longitudeDelta: 0.005,
      }, 850);
    };

    const handleMapPress = (e?: any) => {
      if (isMarkerTappedRef.current) return;

      onMapInteraction?.();

      // If a member is focused, tapping elsewhere on the map cancels focus and smoothly zooms to overview
      if (activeSelectedId) {
        setInternalSelectedId(null);
        onCancelFocus?.();
        onSelectMember?.(null);

        mapRef.current?.animateToRegion({
          latitude: e?.nativeEvent?.coordinate?.latitude ?? centerLat,
          longitude: e?.nativeEvent?.coordinate?.longitude ?? centerLng,
          latitudeDelta: 0.018,
          longitudeDelta: 0.018,
        }, 850);
      }
    };

    useImperativeHandle(ref, () => ({
      focusOnMember: (memberId: string) => {
        const member = members.find((m) => m.id === memberId);
        if (member) {
          handleFocusOnMember(member);
        }
      },
      focusOnCoordinates: (latitude: number, longitude: number, memberId?: string) => {
        if (memberId) {
          setInternalSelectedId(memberId);
          const member = members.find((m) => m.id === memberId);
          if (member) {
            onSelectMember?.(member);
          }
        }
        // Smooth cinematic zoom directly on the coordinates
        mapRef.current?.animateToRegion({
          latitude,
          longitude,
          latitudeDelta: 0.005,
          longitudeDelta: 0.005,
        }, 850);
      },
      flyTo: (options) => {
        const [lng, lat] = options.center;
        mapRef.current?.animateToRegion({
          latitude: lat,
          longitude: lng,
          latitudeDelta: 0.005,
          longitudeDelta: 0.005,
        }, options.duration ?? 850);
      },
      animateToRegion: (region, duration = 850) => {
        mapRef.current?.animateToRegion({
          latitude: region.latitude,
          longitude: region.longitude,
          latitudeDelta: region.latitudeDelta ?? 0.005,
          longitudeDelta: region.longitudeDelta ?? 0.005,
        }, duration);
      },
    }), [members, onSelectMember]);

    const effectiveMapType =
      mapMode === 'satellite' || (mapMode === 'auto' && isAutoSatellite)
        ? 'hybrid'
        : 'standard';

    return (
      <View style={styles.container} onTouchStart={() => onMapInteraction?.()}>
        <MapView
          ref={mapRef}
          style={styles.map}
          mapType={effectiveMapType}
          initialRegion={{
            latitude: centerLat,
            longitude: centerLng,
            latitudeDelta: 0.02,
            longitudeDelta: 0.02,
          }}
          onPanDrag={() => onMapInteraction?.()}
          onPress={handleMapPress}
          onRegionChange={() => setIsCameraMoving(true)}
          onRegionChangeComplete={(region: any) => {
            setIsCameraMoving(false);
            if (
              typeof region?.latitude === 'number' &&
              typeof region?.longitude === 'number' &&
              Number.isFinite(region.latitude) &&
              Number.isFinite(region.longitude)
            ) {
              onCameraCenterChange?.(region.latitude, region.longitude);
            }
            if (region?.longitudeDelta && region.longitudeDelta > 0) {
              const approxZoom = Math.log(360 / region.longitudeDelta) / Math.LN2;
              setIsAutoSatellite((prev) => {
                if (!prev && approxZoom >= 17.4) return true;
                if (prev && approxZoom < 17.0) return false;
                return prev;
              });
              setShowStatusPills((prev) => {
                if (!prev && approxZoom >= 11.5) return true;
                if (prev && approxZoom < 10.8) return false;
                return prev;
              });
            }
          }}
          showsCompass={false}
          showsMyLocationButton={false}
        >
          {/* RainViewer Live Precipitation Radar Overlay (Below annotations & markers) */}
          {isWeatherVisible && (weatherMode === 'both' || weatherMode === 'radar') && activeTileUrl && (
            <UrlTile
              urlTemplate={activeTileUrl}
              zIndex={1}
              opacity={0.68}
              maximumZ={7}
            />
          )}

          {/* Active Turn-by-Turn Navigation Route (Real Road Curves / Offline Vector) */}
          {navigationRoute && (
            <>
              {/* Outer Casing / Glow */}
              <Polyline
                coordinates={
                  navigationRoute.coordinates && navigationRoute.coordinates.length > 0
                    ? navigationRoute.coordinates
                    : [navigationRoute.from, navigationRoute.to]
                }
                strokeColor="rgba(6, 78, 59, 0.8)"
                strokeWidth={7}
                zIndex={100}
              />
              {/* Inner High-Visibility Neon Route */}
              <Polyline
                coordinates={
                  navigationRoute.coordinates && navigationRoute.coordinates.length > 0
                    ? navigationRoute.coordinates
                    : [navigationRoute.from, navigationRoute.to]
                }
                strokeColor={navigationRoute.isOffline ? '#F59E0B' : '#10B981'}
                strokeWidth={4.5}
                lineDashPattern={navigationRoute.isOffline ? [10, 6] : undefined}
                zIndex={101}
              />
              {/* Destination Flag Marker */}
              <Marker
                coordinate={navigationRoute.to}
                anchor={{ x: 0.5, y: 0.5 }}
                zIndex={102}
              >
                <View
                  style={{
                    backgroundColor: navigationRoute.isOffline ? '#D97706' : '#10B981',
                    paddingHorizontal: 8,
                    paddingVertical: 4,
                    borderRadius: 12,
                    borderWidth: 2,
                    borderColor: '#FFFFFF',
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 4,
                  }}
                >
                  <Ionicons name="flag" size={13} color="#FFFFFF" />
                  <Text style={{ color: '#FFFFFF', fontSize: 11, fontWeight: '700' }}>
                    {navigationRoute.label || 'Destination'}
                  </Text>
                </View>
              </Marker>
            </>
          )}

          {/* 1. Historical Route Trails */}
          {displayedMembers.map((m) => {
            if (!m.routeHistory || m.routeHistory.length < 2) return null;
            const coords = m.routeHistory.map(([lng, lat]) => ({
              latitude: lat,
              longitude: lng,
            }));
            return (
              <Polyline
                key={`route-${m.id}`}
                coordinates={coords}
                strokeColor={m.color || '#2563EB'}
                strokeWidth={3.5}
              />
            );
          })}

          {/* 2. Safety & Evacuation POIs */}
          {showSafetyPOIs &&
            safetyGeoJSON.features.map((feature: any) => {
              const coords = feature.geometry?.coordinates;
              if (!coords || coords.length < 2) return null;
              const [lon, lat] = coords;
              const { id, name, category, phone } = feature.properties || {};
              const conf = POI_CONFIG[category] || POI_CONFIG.school;

              return (
                <Marker
                  key={`poi-${id}`}
                  coordinate={{ latitude: lat, longitude: lon }}
                  anchor={{ x: 0.5, y: 0.5 }}
                  zIndex={20}
                  tracksViewChanges={false}
                  onPress={() => {
                    isMarkerTappedRef.current = true;
                    setTimeout(() => {
                      isMarkerTappedRef.current = false;
                    }, 350);

                    const props = feature.properties || {};
                    const typeLabel = props.type || conf.label;
                    const details = [
                      `Type: ${typeLabel}`,
                      props.address ? `Location: ${props.address}` : null,
                      props.phone ? `Emergency Contact: ${props.phone}` : null,
                    ].filter(Boolean).join('\n');

                    Alert.alert(
                      props.name || conf.label,
                      details
                    );
                  }}
                >
                  <View style={[styles.poiBadge, { backgroundColor: conf.color }]}>
                    <Ionicons name={conf.icon} size={13} color="#FFFFFF" />
                  </View>
                </Marker>
              );
            })}

          {/* 3. Family Member Markers with Smooth Animation */}
          {displayedMembers.map((member) => {
            const isSelf = member.relationship === 'You';
            const isTarget = navigationRoute && (member.id === navigationRoute.targetMemberId || member.name === navigationRoute.label);
            const isNavigating = Boolean(navigationRoute);
            const isSelected = member.id === activeSelectedId || isTarget || (isNavigating && isSelf);
            const rawStatus = getTrackingStatus(member.lastUpdated, true);
            const status = {
              ...rawStatus,
              isActive: Boolean(member.isOnline),
              color: member.isOnline ? '#22C55E' : '#94A3B8',
            };
            const markerColor = member.isSOS ? '#DC2626' : isSelf ? '#2563EB' : isTarget ? '#10B981' : (member.color || Colors.tracker);
            const [smoothLng, smoothLat] = smoothCoords[member.id] ?? [member.longitude, member.latitude];
            const smoothedMember =
              smoothLat === member.latitude && smoothLng === member.longitude
                ? member
                : { ...member, latitude: smoothLat, longitude: smoothLng };

            return (
              <React.Fragment key={`member-group-${member.id}`}>
                {/* Regular selection accuracy circle */}
                {isSelected && !member.isSOS && (
                  <Circle
                    center={{ latitude: smoothLat, longitude: smoothLng }}
                    radius={Math.max(5, Math.min(member.accuracy || 15, 100))}
                    fillColor={isSelf ? 'rgba(37, 99, 235, 0.12)' : 'rgba(16, 185, 129, 0.12)'}
                    strokeColor={isSelf ? 'rgba(37, 99, 235, 0.35)' : 'rgba(16, 185, 129, 0.35)'}
                    strokeWidth={1}
                    zIndex={90}
                  />
                )}

                {/* Animated Red Danger Zone Circles when member sent an SOS */}
                {member.isSOS && (
                  <>
                    <Circle
                      key={`danger-circle-outer-${member.id}`}
                      center={{ latitude: smoothLat, longitude: smoothLng }}
                      radius={dangerPulseRadius}
                      fillColor="rgba(220, 38, 38, 0.20)"
                      strokeColor="#DC2626"
                      strokeWidth={2.5}
                      zIndex={96}
                    />
                    <Circle
                      key={`danger-circle-inner-${member.id}`}
                      center={{ latitude: smoothLat, longitude: smoothLng }}
                      radius={Math.max(12, Math.round(dangerPulseRadius * 0.45))}
                      fillColor="rgba(239, 68, 68, 0.35)"
                      strokeColor="#991B1B"
                      strokeWidth={1.5}
                      zIndex={97}
                    />
                    <Marker
                      key={`danger-radar-${member.id}`}
                      coordinate={{ latitude: smoothLat, longitude: smoothLng }}
                      anchor={{ x: 0.5, y: 0.5 }}
                      flat={true}
                      zIndex={98}
                      tracksViewChanges={true}
                    >
                      <AnimatedDangerRadar />
                    </Marker>
                  </>
                )}

                {/* Flat Directional Marker: Locked to true ground heading, rotates with map gestures */}
                {member.heading != null && !isNaN(member.heading) && (
                  <Marker
                    key={`flat-heading-${member.id}`}
                    coordinate={{ latitude: smoothLat, longitude: smoothLng }}
                    anchor={{ x: 0.5, y: 0.5 }}
                    flat={true}
                    rotation={member.heading}
                    zIndex={isSelf ? 190 : 140}
                    tracksViewChanges={false}
                  >
                    <FlatHeadingIndicator
                      heading={member.heading}
                      markerColor={markerColor}
                      isSelf={isSelf}
                      isSOS={Boolean(member.isSOS)}
                      gradId={member.id}
                    />
                  </Marker>
                )}

                <AnimatedFamilyMarker
                  key={`animated-marker-${member.id}`}
                  member={smoothedMember}
                  isSelected={Boolean(isSelected)}
                  isSelf={isSelf}
                  isTarget={Boolean(isTarget)}
                  isNavigating={isNavigating}
                  markerColor={markerColor}
                  status={status}
                  isZoomedIn={showStatusPills}
                  onPress={() => handleFocusOnMember(member)}
                />
              </React.Fragment>
            );
          })}

          {/* 4. Shared Family Home Markers */}
          {familyHomes.map((home) => {
            const color = home.color || (home.isSelf ? '#4F46E5' : '#0D9488');
            return (
              <React.Fragment key={`expo-home-${home.userId}`}>
                <Circle
                  center={{ latitude: home.latitude, longitude: home.longitude }}
                  radius={home.radiusMeters ?? 85}
                  fillColor={home.isSelf ? 'rgba(79, 70, 229, 0.12)' : 'rgba(13, 148, 136, 0.12)'}
                  strokeColor={color}
                  strokeWidth={1.5}
                  zIndex={85}
                />
                <Marker
                  coordinate={{ latitude: home.latitude, longitude: home.longitude }}
                  anchor={{ x: 0.5, y: 1 }}
                  zIndex={90}
                  tracksViewChanges={false}
                  onPress={() => {
                    if (onPressHome) {
                      onPressHome(home);
                    } else {
                      Alert.alert(
                        `🏠 ${home.label}`,
                        home.address || `${home.latitude.toFixed(5)}, ${home.longitude.toFixed(5)}`
                      );
                    }
                  }}
                >
                  <View style={styles.homePinWrap}>
                    <View style={[styles.homeBadgeCircle, { borderColor: color, backgroundColor: color }]}>
                      <Ionicons name="home" size={14} color="#FFFFFF" />
                    </View>
                    <View style={[styles.homeLabelPill, { borderColor: color }]}>
                      <Text style={styles.homeLabelText} numberOfLines={1}>
                        {home.label}
                      </Text>
                    </View>
                  </View>
                </Marker>
              </React.Fragment>
            );
          })}

          {/* 5. User Saved Places (School, Work, Hospital, etc.) */}
          {savedPlaces.map((place) => {
            const color = place.color || '#7C3AED';
            const iconName =
              place.category === 'school'
                ? 'school'
                : place.category === 'work'
                ? 'briefcase'
                : place.category === 'hospital'
                ? 'medkit'
                : place.category === 'church'
                ? 'business'
                : place.category === 'home'
                ? 'home'
                : 'bookmark';
            return (
              <React.Fragment key={`expo-place-${place.id}`}>
                <Circle
                  center={{ latitude: place.latitude, longitude: place.longitude }}
                  radius={place.radiusMeters ?? 85}
                  fillColor={`${color}1F`}
                  strokeColor={color}
                  strokeWidth={1.5}
                  zIndex={82}
                />
                <Marker
                  coordinate={{ latitude: place.latitude, longitude: place.longitude }}
                  anchor={{ x: 0.5, y: 1 }}
                  zIndex={88}
                  tracksViewChanges={false}
                  onPress={() => {
                    if (onPressPlace) {
                      onPressPlace(place);
                    } else {
                      Alert.alert(
                        place.label,
                        place.address || `${place.latitude.toFixed(5)}, ${place.longitude.toFixed(5)}`
                      );
                    }
                  }}
                >
                  <View style={styles.homePinWrap}>
                    <View style={[styles.homeBadgeCircle, { borderColor: color, backgroundColor: color }]}>
                      <Ionicons name={iconName as any} size={14} color="#FFFFFF" />
                    </View>
                    <View style={[styles.homeLabelPill, { borderColor: color }]}>
                      <Text style={styles.homeLabelText} numberOfLines={1}>
                        {place.label}
                      </Text>
                    </View>
                  </View>
                </Marker>
              </React.Fragment>
            );
          })}
        </MapView>

        {/* Animated Wind Particle Streamlines Overlay (Windy Signature Look) */}
        {isWeatherVisible && (weatherMode === 'both' || weatherMode === 'wind') && (
          <WindParticleOverlay
            windSpeedMs={currentWindSpeedMs}
            windDirectionDeg={currentWindDirectionDeg}
            isActive={isWeatherVisible}
            isPaused={isCameraMoving}
            mapBearing={0}
          />
        )}

        {/* Floating Controls */}
        <View style={styles.controlsPanel}>
          <TouchableOpacity
            style={styles.controlButton}
            onPress={() => {
              onMapInteraction?.();
              setInternalSelectedId(null);
              const target = members[0];
              if (target) {
                mapRef.current?.animateToRegion({
                  latitude: target.latitude,
                  longitude: target.longitude,
                  latitudeDelta: 0.015,
                  longitudeDelta: 0.015,
                }, 850);
              }
            }}
            activeOpacity={0.8}
          >
            <Ionicons name="locate" size={20} color="#FFFFFF" />
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.controlButton, (showLayerMenu || effectiveMapType === 'hybrid') && styles.controlButtonActive]}
            onPress={() => {
              onMapInteraction?.();
              setShowLayerMenu(true);
            }}
            activeOpacity={0.8}
          >
            <Ionicons name="layers" size={20} color={effectiveMapType === 'hybrid' ? '#38BDF8' : '#FFFFFF'} />
          </TouchableOpacity>

          {/* Live Weather / Radar & Wind Particles Toggle */}
          <TouchableOpacity
            style={[styles.controlButton, isWeatherVisible && styles.controlButtonActive]}
            onPress={() => {
              onMapInteraction?.();
              if (controlledOnToggleWeather) {
                controlledOnToggleWeather();
              } else {
                setInternalWeatherVisible((prev) => !prev);
              }
            }}
            activeOpacity={0.8}
          >
            <Ionicons
              name={isWeatherVisible ? 'rainy' : 'cloud-outline'}
              size={20}
              color={isWeatherVisible ? '#38BDF8' : '#FFFFFF'}
            />
          </TouchableOpacity>
        </View>

        {/* Live Weather Radar HUD (Only rendered internally when NOT controlled by parent screen) */}
        {!isControlled && isWeatherVisible && (
          <WeatherHUD
            forecast={pointForecast}
            radarFrames={radarData?.frames ?? []}
            activeFrameIndex={activeFrameIndex}
            onSelectFrameIndex={setActiveFrameIndex}
            selectedHourIndex={selectedHourIndex}
            onSelectHourIndex={setSelectedHourIndex}
            displayMode={weatherMode}
            onChangeDisplayMode={setInternalWeatherMode}
            onClose={() => setInternalWeatherVisible(false)}
            isLoading={isLoadingWeather}
            bottomOffset={weatherBottomOffset}
          />
        )}

        {/* Optional Member Strip */}
        {showMemberStrip && (
          <View style={styles.familyStrip}>
            {members.map((member) => (
              <TouchableOpacity
                key={member.id}
                style={[
                  styles.memberChip,
                  activeSelectedId === member.id && styles.memberChipActive,
                ]}
                onPress={() => handleFocusOnMember(member)}
              >
                <View
                  style={[
                    styles.chipDot,
                    { backgroundColor: member.isOnline ? '#22C55E' : '#94A3B8' },
                  ]}
                />
                <Text style={styles.chipText}>{member.name}</Text>
              </TouchableOpacity>
            ))}
          </View>
        )}

        <MapLayerPickerModal
          visible={showLayerMenu}
          selectedMode={mapMode}
          isAutoSatelliteActive={isAutoSatellite}
          onSelectMode={setMapMode}
          onClose={() => setShowLayerMenu(false)}
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: { flex: 1 },
  map: { flex: 1 },
  markerContainer: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoBadge: {
    position: 'absolute',
    bottom: 52,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 10,
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.16,
    shadowRadius: 5,
    elevation: 6,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    minWidth: 90,
  },
  infoBadgeSelected: {
    backgroundColor: '#FFFFFF',
    borderColor: '#CBD5E1',
    shadowOpacity: 0.22,
    shadowRadius: 7,
    elevation: 7,
  },
  nameBoxPointer: {
    position: 'absolute',
    bottom: 46,
    width: 0,
    height: 0,
    borderLeftWidth: 6,
    borderRightWidth: 6,
    borderTopWidth: 6,
    borderStyle: 'solid',
    backgroundColor: 'transparent',
    borderLeftColor: 'transparent',
    borderRightColor: 'transparent',
    borderTopColor: '#FFFFFF',
    alignSelf: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
    elevation: 2,
  },
  flatHeadingContainer: {
    width: 184,
    height: 184,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'transparent',
  },
  markerTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  markerTitleDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  memberName: {
    color: '#0F172A',
    fontSize: 11.5,
    fontWeight: '700',
  },
  metaText: {
    color: '#64748B',
    fontSize: 9.5,
    fontWeight: '600',
    marginTop: 1,
  },
  poiBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    justifyContent: 'center',
    alignItems: 'center',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 3,
    elevation: 4,
  },
  controlsPanel: {
    position: 'absolute',
    top: 54,
    right: 16,
    gap: 10,
  },
  controlButton: {
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 3,
    elevation: 4,
  },
  controlButtonActive: {
    backgroundColor: 'rgba(15, 23, 42, 0.95)',
    borderWidth: 1.5,
    borderColor: '#38BDF8',
  },
  familyStrip: {
    position: 'absolute',
    bottom: 32,
    left: 16,
    right: 16,
    flexDirection: 'row',
    gap: 8,
    flexWrap: 'wrap',
  },
  memberChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.85)',
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 20,
    gap: 6,
  },
  memberChipActive: {
    backgroundColor: '#2563EB',
  },
  chipDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  chipText: {
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: '600',
  },
  dangerRadarContainer: {
    width: 100,
    height: 100,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dangerRadarWave: {
    position: 'absolute',
    width: 80,
    height: 80,
    borderRadius: 40,
    borderWidth: 2,
    borderColor: '#DC2626',
    backgroundColor: 'rgba(239, 68, 68, 0.22)',
  },
  dangerRadarCenterDot: {
    width: 14,
    height: 14,
    borderRadius: 7,
    backgroundColor: '#DC2626',
    borderWidth: 2,
    borderColor: '#FFFFFF',
  },
  infoBadgeDanger: {
    backgroundColor: '#FEF2F2',
    borderColor: '#DC2626',
    borderWidth: 1.5,
    borderLeftWidth: 4,
    shadowColor: '#DC2626',
    shadowOpacity: 0.35,
    shadowRadius: 6,
    elevation: 7,
  },
  nameBoxPointerDanger: {
    borderTopColor: '#DC2626',
  },
  memberNameDanger: {
    color: '#DC2626',
    fontWeight: '800',
  },
  metaTextDanger: {
    color: '#B91C1C',
    fontWeight: '700',
  },
  homePinWrap: { alignItems: 'center' },
  homeBadgeCircle: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 2.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  homeLabelPill: {
    marginTop: 2,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 8,
    borderWidth: 1.5,
  },
  homeLabelText: {
    color: '#0F172A',
    fontSize: 10,
    fontWeight: '800',
  },
  atHomePillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    marginTop: 2,
  },
  atHomePillText: {
    color: '#312E81',
    fontSize: 10,
    fontWeight: '800',
  },
});

