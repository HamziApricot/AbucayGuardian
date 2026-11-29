import React, { useRef, useState, useEffect, useMemo, useImperativeHandle, forwardRef } from 'react';
import { StyleSheet, View, Text, TouchableOpacity, Alert, NativeModules, Animated, Easing } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { getTrackingStatus } from '../utils/tracking';
import { fetchAndCacheSafetyPOIs, INITIAL_SAFETY_GEOJSON } from '../services/SafetyPOIService';
import type { FamilyMember3D, FamilyMap3DHandle, FamilyMap3DProps } from './FamilyMap3D';
import { formatAtHomeDuration } from '../services/HomeService';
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

// Dynamically obtain MapLibre components if linked
const getMapLibre = () => {
  try {
    return require('@maplibre/maplibre-react-native');
  } catch (e) {
    return null;
  }
};

const isValidCoord = (lng: unknown, lat: unknown): lng is number =>
  typeof lng === 'number' &&
  typeof lat === 'number' &&
  Number.isFinite(lng) &&
  Number.isFinite(lat) &&
  Math.abs(lng) <= 180 &&
  Math.abs(lat) <= 90;

const SAFETY_ICONS = {
  school: require('../../assets/icons/school-pin.png'),
  hospital: require('../../assets/icons/hospital-pin.png'),
  police: require('../../assets/icons/police-pin.png'),
  fire_station: require('../../assets/icons/fire-pin.png'),
  evacuation: require('../../assets/icons/evacuation-pin.png'),
};

const SATELLITE_TILE_URLS = [
  'https://mt0.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
  'https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
  'https://mt2.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
  'https://mt3.google.com/vt/lyrs=y&x={x}&y={y}&z={z}',
];
const AUTO_SATELLITE_ON_ZOOM = 17.4;
const AUTO_SATELLITE_OFF_ZOOM = 17.0;
const STATUS_PILL_SHOW_ZOOM = 14.8;
const STATUS_PILL_HIDE_ZOOM = 14.2;

export const OPENFREEMAP_STYLES = {
  liberty: 'https://tiles.openfreemap.org/styles/liberty',
  bright: 'https://tiles.openfreemap.org/styles/bright',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};

const SafetyMarkersOverlay: React.FC<{ centerLat?: number; centerLng?: number; MapLibre: any }> = ({
  centerLat,
  centerLng,
  MapLibre,
}) => {
  const { Images, GeoJSONSource, Layer } = MapLibre;
  const [safetyGeoJSON, setSafetyGeoJSON] = useState<GeoJSON.FeatureCollection>(INITIAL_SAFETY_GEOJSON);

  useEffect(() => {
    const lat = centerLat ?? 14.7275;
    const lng = centerLng ?? 120.5378;
    const bbox: [number, number, number, number] = [
      lat - 0.08,
      lng - 0.08,
      lat + 0.08,
      lng + 0.08,
    ];
    fetchAndCacheSafetyPOIs(bbox).then(setSafetyGeoJSON).catch(() => {});
  }, [centerLat, centerLng]);

  return (
    <>
      <Images images={SAFETY_ICONS} />
      <GeoJSONSource
        id="safety-pois-source"
        data={safetyGeoJSON}
        cluster={true}
        clusterRadius={40}
        clusterMaxZoom={14}
        onPress={(event: any) => {
          event?.stopPropagation?.();
          const features = event?.nativeEvent?.features ?? event?.features;
          const feature = features?.[0];
          if (!feature) return;
          const props = feature.properties;
          if (props?.cluster) return;

          const typeLabel = props?.type || (props?.category ? props.category.toUpperCase() : 'Safety Location');
          const details = [
            `Type: ${typeLabel}`,
            props?.address ? `Location: ${props.address}` : null,
            props?.phone ? `Emergency Contact: ${props.phone}` : null,
          ].filter(Boolean).join('\n');

          Alert.alert(props?.name ?? 'Safety Location', details);
        }}
      >
        <Layer
          id="safety-poi-halo"
          type="circle"
          source="safety-pois-source"
          beforeId="family-homes-layer"
          filter={['!', ['has', 'point_count']]}
          paint={{
            'circle-radius': 16,
            'circle-color': [
              'match',
              ['get', 'category'],
              'evacuation', '#16A34A',
              'hospital', '#DC2626',
              'fire_station', '#EA580C',
              'police', '#1D4ED8',
              'school', '#7C3AED',
              '#475569',
            ],
            'circle-stroke-width': 2,
            'circle-stroke-color': '#FFFFFF',
          }}
        />
        <Layer
          id="safety-poi-symbols"
          type="symbol"
          source="safety-pois-source"
          beforeId="family-homes-layer"
          filter={['!', ['has', 'point_count']]}
          layout={{
            'icon-image': ['get', 'category'],
            'icon-size': 0.5,
            'icon-allow-overlap': true,
            'icon-ignore-placement': true,
            'icon-pitch-alignment': 'viewport',
            'text-field': ['get', 'name'],
            'text-font': ['Noto Sans Regular'],
            'text-size': 11,
            'text-offset': [0, 1.8],
            'text-anchor': 'top',
            'text-optional': true,
          }}
          paint={{
            'text-color': '#0F172A',
            'text-halo-color': '#FFFFFF',
            'text-halo-width': 1.5,
          }}
        />
        <Layer
          id="safety-poi-clusters"
          type="circle"
          source="safety-pois-source"
          beforeId="family-homes-layer"
          filter={['has', 'point_count']}
          paint={{
            'circle-color': '#0D1F4E',
            'circle-radius': [
              'step',
              ['get', 'point_count'],
              16,
              10,
              20,
              50,
              26,
            ],
            'circle-stroke-width': 2,
            'circle-stroke-color': '#FFFFFF',
          }}
        />
        <Layer
          id="safety-poi-cluster-count"
          type="symbol"
          source="safety-pois-source"
          beforeId="family-homes-layer"
          filter={['has', 'point_count']}
          layout={{
            'text-field': '{point_count_abbreviated}',
            'text-font': ['Noto Sans Bold'],
            'text-size': 11,
            'text-allow-overlap': true,
            'text-ignore-placement': true,
          }}
          paint={{
            'text-color': '#FFFFFF',
          }}
        />
      </GeoJSONSource>
    </>
  );
};

/**
 * Generates an approximate geodesic polygon around [lng, lat] in meters
 * so ground danger zones scale with map distance rather than marker screen size.
 */
function createGeodesicCirclePolygon(
  lng: number,
  lat: number,
  radiusMeters: number,
  steps: number = 48
): GeoJSON.Polygon {
  const latRad = (lat * Math.PI) / 180;
  const dLat = radiusMeters / 111320;
  const dLng = radiusMeters / (111320 * Math.max(0.01, Math.cos(latRad)));
  const ring: number[][] = [];
  for (let i = 0; i <= steps; i++) {
    const angle = (i / steps) * 2 * Math.PI;
    ring.push([lng + dLng * Math.cos(angle), lat + dLat * Math.sin(angle)]);
  }
  return { type: 'Polygon', coordinates: [ring] };
}

interface MarkerBitmapNative {
  renderMemberPin: (params: {
    memberId: string;
    avatarUrl: string | null;
    initials: string;
    isSelf: boolean;
    isSOS: boolean;
    isSelected: boolean;
    ringColor: string;
    statusColor: string;
    batteryPct: number | null;
    batteryColor: string;
    isCharging: boolean;
    atHome: boolean;
    badgeKind?: string;
    badgeColor?: string;
  }) => Promise<{ iconId: string; uri: string; scale: number; hasAvatar: boolean; inStyle?: boolean }>;
  renderCompassBeam: (
    colorHex: string
  ) => Promise<{ iconId: string; uri: string; scale: number; inStyle?: boolean }>;
  renderHomePin: (params: {
    homeId: string;
    label: string;
    isSelf: boolean;
    accentColor: string;
  }) => Promise<{ iconId: string; uri: string; scale: number; inStyle?: boolean }>;
  renderPlacePin?: (params: {
    placeId: string;
    category: string;
    label: string;
    accentColor: string;
  }) => Promise<{ iconId: string; uri: string; scale: number; inStyle?: boolean }>;
  syncCachedIcons: (iconIds: string[]) => Promise<number>;
}

const NativeMarkerBitmap = NativeModules?.MarkerBitmap as MarkerBitmapNative | undefined;

function getMemberVisualSpec(
  member: FamilyMember3D,
  activeSelectedId: string | null,
  navigationRoute?: FamilyMap3DProps['navigationRoute']
) {
  const isSelf = member.relationship === 'You';
  const isTarget = Boolean(
    navigationRoute &&
      (member.id === navigationRoute.targetMemberId || member.name === navigationRoute.label)
  );
  const isNavigating = Boolean(navigationRoute);
  const isSelected = member.id === activeSelectedId || isTarget || (isNavigating && isSelf);
  const isSOS = Boolean(member.isSOS);
  const status = getTrackingStatus(member.lastUpdated, true);
  const statusColor = isSOS ? '#DC2626' : member.speed > 1 ? '#22C55E' : status.color;
  const markerColor = isSelf ? '#2563EB' : isTarget ? '#10B981' : (member.color || '#2176AE');
  const effectiveMarkerColor = isSOS ? '#DC2626' : markerColor;
  const ringColor = isSOS ? '#DC2626' : isSelf && isNavigating ? '#2563EB' : effectiveMarkerColor;
  const beamColor = isSOS ? '#EF4444' : isSelf ? '#2563EB' : effectiveMarkerColor;

  const rawBattery = Number(member.batteryLevel);
  const batteryPct =
    member.batteryLevel != null && Number.isFinite(rawBattery) && rawBattery >= 0
      ? Math.min(100, Math.max(0, Math.round(rawBattery > 1 ? rawBattery : rawBattery * 100)))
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

  const initials =
    (member.name || '?')
      .trim()
      .split(/\s+/)
      .map((part) => part[0] || '')
      .join('')
      .slice(0, 2)
      .toUpperCase() || '?';

  return {
    isSelf,
    isTarget,
    isSelected,
    isSOS,
    status,
    statusColor,
    markerColor,
    effectiveMarkerColor,
    ringColor,
    beamColor,
    batteryPct,
    isCharging,
    batteryColor,
    batteryHealthStr,
    initials,
  };
}

/**
 * Interpolates live GPS updates over 420ms so markers glide cleanly on location fixes
 * while OpenGL SymbolLayer keeps pan/zoom/rotation locked 1:1 to the map surface.
 */
function useSmoothMemberCoordinates(members: FamilyMember3D[]): Record<string, [number, number]> {
  const [coords, setCoords] = useState<Record<string, [number, number]>>(() => {
    const initial: Record<string, [number, number]> = {};
    for (const m of members) {
      if (isValidCoord(m.longitude, m.latitude)) {
        initial[m.id] = [m.longitude, m.latitude];
      }
    }
    return initial;
  });
  const currentRef = useRef<Record<string, [number, number]>>({});
  const animRef = useRef<
    Record<string, { startLng: number; startLat: number; targetLng: number; targetLat: number; startMs: number }>
  >({});
  const rafRef = useRef<number>(0);

  useEffect(() => {
    const now = Date.now();
    let needsImmediateSync = false;
    let hasActiveTween = false;

    for (const m of members) {
      if (!isValidCoord(m.longitude, m.latitude)) continue;
      const existing = currentRef.current[m.id];
      const targetLng = m.longitude;
      const targetLat = m.latitude;

      if (!existing) {
        currentRef.current[m.id] = [targetLng, targetLat];
        needsImmediateSync = true;
        continue;
      }

      const dLng = targetLng - existing[0];
      const dLat = targetLat - existing[1];
      if (Math.abs(dLng) < 1e-7 && Math.abs(dLat) < 1e-7) continue;

      if (Math.abs(dLng) > 0.05 || Math.abs(dLat) > 0.05) {
        delete animRef.current[m.id];
        currentRef.current[m.id] = [targetLng, targetLat];
        needsImmediateSync = true;
      } else {
        animRef.current[m.id] = {
          startLng: existing[0],
          startLat: existing[1],
          targetLng,
          targetLat,
          startMs: now,
        };
        hasActiveTween = true;
      }
    }

    if (needsImmediateSync) {
      setCoords({ ...currentRef.current });
    }

    if (!hasActiveTween && Object.keys(animRef.current).length === 0) {
      return;
    }

    const durationMs = 420;
    const tick = () => {
      const tNow = Date.now();
      let stillAnimating = false;
      const entries = Object.entries(animRef.current);

      for (const [id, anim] of entries) {
        const progress = Math.min(1, (tNow - anim.startMs) / durationMs);
        const eased = 1 - Math.pow(1 - progress, 3);
        currentRef.current[id] = [
          anim.startLng + (anim.targetLng - anim.startLng) * eased,
          anim.startLat + (anim.targetLat - anim.startLat) * eased,
        ];
        if (progress < 1) {
          stillAnimating = true;
        } else {
          delete animRef.current[id];
        }
      }

      setCoords({ ...currentRef.current });
      if (stillAnimating) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        rafRef.current = 0;
      }
    };

    if (!rafRef.current) {
      rafRef.current = requestAnimationFrame(tick);
    }

    return () => {
      if (rafRef.current) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = 0;
      }
    };
  }, [members]);

  return coords;
}

/**
 * Text-only ViewAnnotation callout (zero <Image> children, guarded by positive onLayout
 * dimensions and ready styleLoadedTick to prevent Frame-0 Android bitmap snapshot crashes).
 */
const MemberCalloutAnnotation: React.FC<{
  member: FamilyMember3D;
  lngLat: [number, number];
  spec: ReturnType<typeof getMemberVisualSpec>;
  nowMs: number;
  onPress: () => void;
  Annotation: any;
  isViewAnnotation: boolean;
  styleLoadedTick: number;
  isZoomedIn: boolean;
}> = ({ member, lngLat, spec, nowMs, onPress, Annotation, isViewAnnotation, styleLoadedTick, isZoomedIn }) => {
  const annotationRef = useRef<any>(null);
  const [hasLayout, setHasLayout] = useState(false);
  const [layoutSig, setLayoutSig] = useState('');
  const lastRefreshMsRef = useRef<number>(0);

  const { isSOS, isSelf, isTarget, isSelected, markerColor, effectiveMarkerColor, batteryPct, isCharging, batteryHealthStr, status } = spec;
  const isExpanded = isSelected || isSOS;
  const atHomeLabel =
    member.isAtHome && !isSOS
      ? formatAtHomeDuration(member.atHomeSinceMs ?? nowMs, nowMs)
      : null;
  const displayStatusLabel = member.statusLabel || atHomeLabel;
  const statusAccent = member.badgeColor || (member.isAtHome ? '#4F46E5' : markerColor);
  const statusIonicon = member.statusIcon || (member.isAtHome ? 'home' : 'checkmark-circle');

  const shouldShowCallout = isExpanded || (isZoomedIn && Boolean(displayStatusLabel));
  const [renderPill, setRenderPill] = useState(shouldShowCallout);
  const [showExpandedCard, setShowExpandedCard] = useState(isExpanded);

  // Initialize to 1 when already visible on mount so MapLibre never captures a faded snapshot
  const pillAnim = useRef(new Animated.Value(shouldShowCallout ? 1 : 0)).current;
  const expandAnim = useRef(new Animated.Value(isExpanded ? 1 : 0)).current;
  const prevShouldShowRef = useRef(shouldShowCallout);

  const requestBitmapRefresh = React.useCallback((force: boolean = false) => {
    if (!isViewAnnotation) return;
    const now = Date.now();
    if (!force && now - lastRefreshMsRef.current < 32) return;
    lastRefreshMsRef.current = now;
    try {
      annotationRef.current?.refresh?.();
    } catch {}
  }, [isViewAnnotation]);

  // Forward animation ticks to MapLibre's ViewAnnotation bitmap texture
  useEffect(() => {
    if (!isViewAnnotation) return;
    const id1 = pillAnim.addListener(() => requestBitmapRefresh(false));
    const id2 = expandAnim.addListener(() => requestBitmapRefresh(false));
    return () => {
      pillAnim.removeListener(id1);
      expandAnim.removeListener(id2);
    };
  }, [isViewAnnotation, pillAnim, expandAnim, requestBitmapRefresh]);

  // 1. Enter & exit animation
  useEffect(() => {
    const wasShowing = prevShouldShowRef.current;
    prevShouldShowRef.current = shouldShowCallout;

    if (shouldShowCallout) {
      if (!renderPill) {
        pillAnim.setValue(0.05);
        setRenderPill(true);
      } else if (!wasShowing) {
        pillAnim.setValue(0.05);
      }
      pillAnim.stopAnimation();
      Animated.spring(pillAnim, {
        toValue: 1,
        damping: 16,
        stiffness: 210,
        mass: 0.85,
        useNativeDriver: false,
      }).start(() => {
        requestBitmapRefresh(true);
      });
    } else if (renderPill) {
      pillAnim.stopAnimation();
      Animated.timing(pillAnim, {
        toValue: 0,
        duration: 220,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: false,
      }).start(({ finished }) => {
        if (finished) {
          setRenderPill(false);
          setHasLayout(false);
        }
      });
    }
  }, [shouldShowCallout, renderPill, pillAnim, requestBitmapRefresh]);

  // 2. Smooth morph between compact pill and expanded selected/SOS card
  useEffect(() => {
    if (isExpanded) {
      setShowExpandedCard(true);
      expandAnim.stopAnimation();
      Animated.spring(expandAnim, {
        toValue: 1,
        damping: 16,
        stiffness: 220,
        mass: 0.85,
        useNativeDriver: false,
      }).start(() => {
        requestBitmapRefresh(true);
      });
    } else if (showExpandedCard) {
      expandAnim.stopAnimation();
      Animated.timing(expandAnim, {
        toValue: 0,
        duration: 200,
        easing: Easing.inOut(Easing.cubic),
        useNativeDriver: false,
      }).start(({ finished }) => {
        if (finished) {
          setShowExpandedCard(false);
          requestBitmapRefresh(true);
        }
      });
    }
  }, [isExpanded, showExpandedCard, expandAnim, requestBitmapRefresh]);

  useEffect(() => {
    if (!isViewAnnotation || !hasLayout || styleLoadedTick === 0) return;
    const timerId = setTimeout(() => {
      requestBitmapRefresh(true);
    }, 45);
    return () => clearTimeout(timerId);
  }, [
    isViewAnnotation,
    hasLayout,
    layoutSig,
    styleLoadedTick,
    showExpandedCard,
    isSOS,
    isSelf,
    isTarget,
    displayStatusLabel,
    statusAccent,
    statusIonicon,
    member.statusSubLabel,
    member.name,
    member.speed,
    member.accuracy,
    batteryPct,
    isCharging,
    status.isActive,
    status.fromAgo,
    renderPill,
    requestBitmapRefresh,
  ]);

  if (!renderPill) {
    return null;
  }

  return (
    <Annotation
      ref={isViewAnnotation ? annotationRef : undefined}
      id={`callout-${member.id}`}
      lngLat={lngLat}
      anchor="bottom"
      offset={[0, batteryPct !== null ? -86 : -72]}
      onPress={onPress}
    >
      <Animated.View
        collapsable={false}
        style={[
          styles.markerContainer,
          {
            opacity: pillAnim,
            transform: [
              {
                scale: pillAnim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.8, 1],
                }),
              },
              {
                translateY: pillAnim.interpolate({
                  inputRange: [0, 1],
                  outputRange: [10, 0],
                }),
              },
            ],
          },
        ]}
        onLayout={(e) => {
          const { width, height } = e.nativeEvent.layout;
          if (width > 0 && height > 0) {
            if (!hasLayout) setHasLayout(true);
            const sig = `${Math.round(width)}x${Math.round(height)}`;
            if (sig !== layoutSig) setLayoutSig(sig);
          }
        }}
      >
        {showExpandedCard ? (
          <Animated.View
            style={[
              styles.infoBadge,
              styles.infoBadgeSelected,
              {
                borderLeftColor: isSOS ? '#DC2626' : markerColor,
                borderLeftWidth: 3.5,
                transform: [
                  {
                    scale: expandAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [0.9, 1],
                    }),
                  },
                ],
              },
            ]}
          >
            <View style={styles.markerTitleRow}>
              <View style={[styles.markerTitleDot, { backgroundColor: effectiveMarkerColor }]} />
              <Text style={[styles.memberName, isSOS && { color: '#DC2626', fontWeight: '800' }]} numberOfLines={1}>
                {isSOS ? `🚨 ${member.name} (IN DANGER!)` : isSelf ? 'You (Live)' : isTarget ? `${member.name} (Destination)` : member.name}
              </Text>
            </View>
            {displayStatusLabel && !isSOS && (
              <View style={[styles.atHomeExpandedPill, { backgroundColor: `${statusAccent}16`, borderColor: `${statusAccent}44` }]}>
                <View style={[styles.atHomeMiniIcon, { backgroundColor: statusAccent }]}>
                  <Ionicons name={statusIonicon as any} size={9.5} color="#FFFFFF" />
                </View>
                <Text style={[styles.atHomeExpandedText, { color: statusAccent }]} numberOfLines={1}>
                  {displayStatusLabel}
                  {member.statusSubLabel ? ` • ${member.statusSubLabel}` : ''}
                </Text>
              </View>
            )}
            {(isSOS || isSelf || status.isActive || member.statusKind !== 'offline' || batteryPct !== null) && (
              <Text style={[styles.metaText, isSOS && { color: '#B91C1C', fontWeight: '700' }]}>
                {isSOS
                  ? `🚨 SOS DISTRESS ACTIVE • ±${Math.round(member.accuracy || 5)}m${batteryPct !== null ? ` • ${isCharging ? '⚡' : '🔋'} ${batteryPct}% (${batteryHealthStr})` : ''}`
                  : isSelf
                  ? `${member.speed > 1 ? `${Math.round(member.speed * 3.6)} km/h • ` : ''}Live GPS${batteryPct !== null ? ` • ${isCharging ? '⚡' : '🔋'} ${batteryPct}% ${batteryHealthStr}` : ''} • ±${Math.round(member.accuracy || 5)}m`
                  : status.isActive
                    ? `${member.speed > 1 ? `Moving ${Math.round(member.speed * 3.6)} km/h` : 'Stationary'}${batteryPct !== null ? ` • ${isCharging ? '⚡' : '🔋'} ${batteryPct}% ${batteryHealthStr}` : ''} • ±${Math.round(member.accuracy || 5)}m`
                    : member.statusKind === 'offline'
                      ? (batteryPct !== null ? `${isCharging ? '⚡' : '🔋'} ${batteryPct}%` : `Offline • ${status.fromAgo}`)
                      : `Offline • ${status.fromAgo}${batteryPct !== null ? ` • ${isCharging ? '⚡' : ''}${batteryPct}%` : ''}`}
              </Text>
            )}
          </Animated.View>
        ) : (
          <View style={[styles.atHomeBubble, { borderColor: `${statusAccent}66` }]}>
            <View style={[styles.atHomeMiniIcon, { backgroundColor: statusAccent }]}>
              <Ionicons name={statusIonicon as any} size={10} color="#FFFFFF" />
            </View>
            <Text style={[styles.atHomeBubbleText, { color: '#0F172A' }]} numberOfLines={1}>
              {displayStatusLabel}
            </Text>
          </View>
        )}
        <View
          style={[
            styles.nameBoxPointer,
            isSOS && { borderTopColor: '#DC2626' },
          ]}
        />
      </Animated.View>
    </Annotation>
  );
};

export const FamilyMapNative3D = forwardRef<FamilyMap3DHandle, FamilyMap3DProps>(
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
    const MapLibre = useMemo(() => getMapLibre(), []);
    const cameraRef = useRef<any>(null);
    const isMarkerTappedRef = useRef(false);
    const isMountedRef = useRef(true);

    const [is3DMode, setIs3DMode] = useState<boolean>(true);
    const [mapMode, setMapMode] = useState<MapLayerMode>('auto');
    const [showLayerMenu, setShowLayerMenu] = useState<boolean>(false);
    const [isAutoSatellite, setIsAutoSatellite] = useState<boolean>(false);
    const [showStatusPills, setShowStatusPills] = useState<boolean>(true);
    const [nowMs, setNowMs] = useState<number>(() => Date.now());
    const [mapBearing, setMapBearing] = useState<number>(0);
    const [internalSelectedId, setInternalSelectedId] = useState<string | null>(null);

    const isControlled = controlledWeatherVisible !== undefined;
    const [internalWeatherVisible, setInternalWeatherVisible] = useState<boolean>(initialWeatherVisible);
    const [internalWeatherMode, setInternalWeatherMode] = useState<WeatherDisplayMode>('both');
    const [radarData, setRadarData] = useState<RainViewerData | null>(null);
    const [activeFrameIndex, setActiveFrameIndex] = useState<number>(0);
    const [pointForecast, setPointForecast] = useState<PointForecast | null>(null);
    const [selectedHourIndex, setSelectedHourIndex] = useState<number>(0);
    const [isLoadingWeather, setIsLoadingWeather] = useState<boolean>(false);
    const [isCameraMoving, setIsCameraMoving] = useState<boolean>(false);
    const [styleLoadedTick, setStyleLoadedTick] = useState<number>(0);
    const lastEmittedBearingRef = useRef<number>(-17.6);

    const [markerSprites, setMarkerSprites] = useState<{
      readyIcons: Record<string, true>;
      pinIconByMember: Record<string, string>;
      compassIconByColor: Record<string, string>;
      homeIconByUser: Record<string, string>;
      placeIconById: Record<string, string>;
    }>({
      readyIcons: {},
      pinIconByMember: {},
      compassIconByColor: {},
      homeIconByUser: {},
      placeIconById: {},
    });
    const [retryEpoch, setRetryEpoch] = useState<number>(0);

    // Track committed vs in-flight signatures separately so live GPS ticks never orphan avatar fetches
    const committedPinSigRef = useRef<Record<string, string>>({});
    const inFlightPinSigRef = useRef<Record<string, string>>({});
    const hasInitialPinRef = useRef<Record<string, boolean>>({});
    const knownIconsRef = useRef<Set<string>>(new Set());
    const requestedCompassRef = useRef<Set<string>>(new Set());
    const homeSigRef = useRef<Record<string, string>>({});
    const placeSigRef = useRef<Record<string, string>>({});
    const avatarRetryCountRef = useRef<Record<string, number>>({});
    const retryTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);

    useEffect(() => {
      const hasHomeMember = members.some((m) => m.isAtHome);
      if (!hasHomeMember) return;
      setNowMs(Date.now());
      const interval = setInterval(() => setNowMs(Date.now()), 30_000);
      return () => clearInterval(interval);
    }, [members]);

    useEffect(() => {
      isMountedRef.current = true;
      return () => {
        isMountedRef.current = false;
        retryTimersRef.current.forEach(clearTimeout);
        retryTimersRef.current = [];
      };
    }, []);

    const isWeatherVisible = isControlled ? Boolean(controlledWeatherVisible) : internalWeatherVisible;
    const weatherMode = controlledWeatherMode ?? internalWeatherMode;
    const activeSelectedId = propSelectedId !== undefined ? propSelectedId : internalSelectedId;
    const smoothCoords = useSmoothMemberCoordinates(members);

    const firstValidMember = useMemo(
      () => members.find((m) => isValidCoord(m.longitude, m.latitude)),
      [members]
    );
    const centerLng = firstValidMember?.longitude ?? 120.5378;
    const centerLat = firstValidMember?.latitude ?? 14.7275;

    useEffect(() => {
      if (!MapLibre || isControlled || !isWeatherVisible) return;
      let isActive = true;
      setIsLoadingWeather(true);

      Promise.all([
        fetchRainViewerFrames(),
        fetchPointForecast(centerLat, centerLng),
      ])
        .then(([rvData, fcData]) => {
          if (!isActive) return;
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
          console.warn('[FamilyMapNative3D] Weather load error:', err);
          if (isActive) setIsLoadingWeather(false);
        });

      return () => {
        isActive = false;
      };
    }, [MapLibre, isControlled, isWeatherVisible, centerLat, centerLng]);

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

    const displayedMembers = useMemo(() => {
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
        return list;
      }

      return members;
    }, [members, activeSelectedId, navigationRoute]);

    // Eagerly render native marker pins (with avatars) and compass beams for ALL family members on mount
    useEffect(() => {
      if (!NativeMarkerBitmap) {
        console.warn('[FamilyMapNative3D] MarkerBitmap native module unavailable. Rebuild Android native app.');
        return;
      }

      for (const member of members) {
        const spec = getMemberVisualSpec(member, activeSelectedId, navigationRoute);
        const resolvedBadgeKind =
          member.badgeKind || (spec.isSOS ? 'sos' : member.isAtHome ? 'home' : spec.status.isActive ? 'active' : 'offline');
        const resolvedBadgeColor =
          member.badgeColor || (spec.isSOS ? '#DC2626' : member.isAtHome ? '#4F46E5' : spec.status.isActive ? '#16A34A' : '#64748B');
        const fullSig = [
          member.avatarUrl ?? '',
          spec.initials,
          spec.isSelf,
          spec.isSOS,
          spec.isSelected,
          spec.ringColor,
          spec.statusColor,
          spec.batteryPct ?? -1,
          spec.batteryColor,
          spec.isCharging,
          Boolean(member.isAtHome),
          resolvedBadgeKind,
          resolvedBadgeColor,
          retryEpoch,
        ].join('|');

        const alreadyCommitted = committedPinSigRef.current[member.id] === fullSig;
        const alreadyInFlight = inFlightPinSigRef.current[member.id] === fullSig;

        if (!alreadyCommitted && !alreadyInFlight) {
          inFlightPinSigRef.current[member.id] = fullSig;

          // Paint instant initials fallback while remote avatar downloads
          if (member.avatarUrl && !hasInitialPinRef.current[member.id]) {
            hasInitialPinRef.current[member.id] = true;
            NativeMarkerBitmap.renderMemberPin({
              memberId: member.id,
              avatarUrl: null,
              initials: spec.initials,
              isSelf: spec.isSelf,
              isSOS: spec.isSOS,
              isSelected: spec.isSelected,
              ringColor: spec.ringColor,
              statusColor: spec.statusColor,
              batteryPct: spec.batteryPct,
              batteryColor: spec.batteryColor,
              isCharging: spec.isCharging,
              atHome: Boolean(member.isAtHome),
              badgeKind: resolvedBadgeKind,
              badgeColor: resolvedBadgeColor,
            })
              .then((res) => {
                if (!isMountedRef.current) return;
                knownIconsRef.current.add(res.iconId);
                setMarkerSprites((prev) => {
                  if (prev.pinIconByMember[member.id]) return prev;
                  return {
                    ...prev,
                    readyIcons: { ...prev.readyIcons, [res.iconId]: true },
                    pinIconByMember: { ...prev.pinIconByMember, [member.id]: res.iconId },
                  };
                });
              })
              .catch(() => {});
          }

          NativeMarkerBitmap.renderMemberPin({
            memberId: member.id,
            avatarUrl: member.avatarUrl ?? null,
            initials: spec.initials,
            isSelf: spec.isSelf,
            isSOS: spec.isSOS,
            isSelected: spec.isSelected,
            ringColor: spec.ringColor,
            statusColor: spec.statusColor,
            batteryPct: spec.batteryPct,
            batteryColor: spec.batteryColor,
            isCharging: spec.isCharging,
            atHome: Boolean(member.isAtHome),
            badgeKind: resolvedBadgeKind,
            badgeColor: resolvedBadgeColor,
          })
            .then((res) => {
              if (!isMountedRef.current) return;
              if (inFlightPinSigRef.current[member.id] === fullSig) {
                delete inFlightPinSigRef.current[member.id];
              }
              committedPinSigRef.current[member.id] = fullSig;
              hasInitialPinRef.current[member.id] = true;
              knownIconsRef.current.add(res.iconId);

              setMarkerSprites((prev) => ({
                ...prev,
                readyIcons: { ...prev.readyIcons, [res.iconId]: true },
                pinIconByMember: { ...prev.pinIconByMember, [member.id]: res.iconId },
              }));

              if (member.avatarUrl && !res.hasAvatar) {
                const tries = avatarRetryCountRef.current[member.id] ?? 0;
                if (tries < 2) {
                  avatarRetryCountRef.current[member.id] = tries + 1;
                  const t = setTimeout(() => {
                    if (isMountedRef.current) setRetryEpoch((e) => e + 1);
                  }, 2500);
                  retryTimersRef.current.push(t);
                }
              } else if (res.hasAvatar) {
                avatarRetryCountRef.current[member.id] = 0;
              }
            })
            .catch(() => {
              if (inFlightPinSigRef.current[member.id] === fullSig) {
                delete inFlightPinSigRef.current[member.id];
              }
            });
        }

        if (!requestedCompassRef.current.has(spec.beamColor)) {
          requestedCompassRef.current.add(spec.beamColor);
          NativeMarkerBitmap.renderCompassBeam(spec.beamColor)
            .then((res) => {
              if (!isMountedRef.current) return;
              knownIconsRef.current.add(res.iconId);
              setMarkerSprites((prev) => ({
                ...prev,
                readyIcons: { ...prev.readyIcons, [res.iconId]: true },
                compassIconByColor: { ...prev.compassIconByColor, [spec.beamColor]: res.iconId },
              }));
            })
            .catch(() => {
              requestedCompassRef.current.delete(spec.beamColor);
            });
        }
      }
    }, [members, activeSelectedId, navigationRoute, retryEpoch]);

    // Pre-render shared family Home pins for all members in the circle
    useEffect(() => {
      if (!NativeMarkerBitmap?.renderHomePin || familyHomes.length === 0) return;

      for (const home of familyHomes) {
        if (!isValidCoord(home.longitude, home.latitude)) continue;
        const accentColor = home.color || (home.isSelf ? '#4F46E5' : '#0D9488');
        const sig = `${home.userId}|${home.label}|${Boolean(home.isSelf)}|${accentColor}`;
        if (homeSigRef.current[home.userId] === sig) continue;
        homeSigRef.current[home.userId] = sig;

        NativeMarkerBitmap.renderHomePin({
          homeId: home.userId,
          label: home.label,
          isSelf: Boolean(home.isSelf),
          accentColor,
        })
          .then((res) => {
            if (!isMountedRef.current) return;
            knownIconsRef.current.add(res.iconId);
            setMarkerSprites((prev) => ({
              ...prev,
              readyIcons: { ...prev.readyIcons, [res.iconId]: true },
              homeIconByUser: { ...prev.homeIconByUser, [home.userId]: res.iconId },
            }));
          })
          .catch(() => {
            if (homeSigRef.current[home.userId] === sig) {
              delete homeSigRef.current[home.userId];
            }
          });
      }
    }, [familyHomes]);

    // Pre-render native sprites for user Saved Places (school, work, hospital, custom, etc.)
    useEffect(() => {
      if (!NativeMarkerBitmap?.renderPlacePin || savedPlaces.length === 0) return;

      for (const place of savedPlaces) {
        if (!isValidCoord(place.longitude, place.latitude)) continue;
        const accentColor = place.color || '#7C3AED';
        const sig = `${place.id}|${place.category}|${place.label}|${accentColor}`;
        if (placeSigRef.current[place.id] === sig) continue;
        placeSigRef.current[place.id] = sig;

        NativeMarkerBitmap.renderPlacePin({
          placeId: place.id,
          category: place.category,
          label: place.label,
          accentColor,
        })
          .then((res) => {
            if (!isMountedRef.current) return;
            knownIconsRef.current.add(res.iconId);
            setMarkerSprites((prev) => ({
              ...prev,
              readyIcons: { ...prev.readyIcons, [res.iconId]: true },
              placeIconById: { ...prev.placeIconById, [place.id]: res.iconId },
            }));
          })
          .catch(() => {
            if (placeSigRef.current[place.id] === sig) {
              delete placeSigRef.current[place.id];
            }
          });
      }
    }, [savedPlaces]);

    const sosAreaGeoJSON = useMemo(() => {
      const features: GeoJSON.Feature[] = [];
      for (const m of displayedMembers) {
        if (!m.isSOS) continue;
        const coord = smoothCoords[m.id] ?? [m.longitude, m.latitude];
        if (!isValidCoord(coord[0], coord[1])) continue;
        features.push(
          {
            type: 'Feature',
            id: `sos-outer-${m.id}`,
            properties: { ring: 'outer' },
            geometry: createGeodesicCirclePolygon(coord[0], coord[1], 120),
          },
          {
            type: 'Feature',
            id: `sos-inner-${m.id}`,
            properties: { ring: 'inner' },
            geometry: createGeodesicCirclePolygon(coord[0], coord[1], 45),
          }
        );
      }
      return { type: 'FeatureCollection' as const, features };
    }, [displayedMembers, smoothCoords]);

    const memberGroundHalosGeoJSON = useMemo(() => {
      return {
        type: 'FeatureCollection' as const,
        features: displayedMembers
          .filter((m) => {
            if (m.isSOS || m.id !== activeSelectedId) return false;
            const coord = smoothCoords[m.id] ?? [m.longitude, m.latitude];
            return isValidCoord(coord[0], coord[1]);
          })
          .map((m) => ({
            type: 'Feature' as const,
            id: `ground-halo-${m.id}`,
            properties: {
              color: m.relationship === 'You' ? '#2563EB' : (m.color || '#10B981'),
            },
            geometry: {
              type: 'Point' as const,
              coordinates: smoothCoords[m.id] ?? [m.longitude, m.latitude],
            },
          })),
      };
    }, [displayedMembers, activeSelectedId, smoothCoords]);

    const memberCompassGeoJSON = useMemo(() => {
      const features: GeoJSON.Feature[] = [];
      if (styleLoadedTick === 0) return { type: 'FeatureCollection' as const, features };
      for (const m of displayedMembers) {
        if (m.heading == null || !Number.isFinite(m.heading)) continue;
        const spec = getMemberVisualSpec(m, activeSelectedId, navigationRoute);
        const compassIcon = markerSprites.compassIconByColor[spec.beamColor];
        if (!compassIcon || !markerSprites.readyIcons[compassIcon]) continue;
        const coord = smoothCoords[m.id] ?? [m.longitude, m.latitude];
        if (!isValidCoord(coord[0], coord[1])) continue;
        features.push({
          type: 'Feature',
          id: `compass-${m.id}`,
          properties: {
            memberId: m.id,
            compassIcon,
            heading: ((m.heading % 360) + 360) % 360,
            sortKey: spec.isSOS ? 300 : spec.isSelected ? 200 : 100,
          },
          geometry: { type: 'Point', coordinates: coord },
        });
      }
      return { type: 'FeatureCollection' as const, features };
    }, [displayedMembers, activeSelectedId, navigationRoute, markerSprites.compassIconByColor, markerSprites.readyIcons, styleLoadedTick, smoothCoords]);

    const memberPinsGeoJSON = useMemo(() => {
      const features: GeoJSON.Feature[] = [];
      if (styleLoadedTick === 0) return { type: 'FeatureCollection' as const, features };
      for (const m of displayedMembers) {
        const spec = getMemberVisualSpec(m, activeSelectedId, navigationRoute);
        const pinIcon = markerSprites.pinIconByMember[m.id];
        if (!pinIcon || !markerSprites.readyIcons[pinIcon]) continue;
        const coord = smoothCoords[m.id] ?? [m.longitude, m.latitude];
        if (!isValidCoord(coord[0], coord[1])) continue;
        features.push({
          type: 'Feature',
          id: `pin-${m.id}`,
          properties: {
            memberId: m.id,
            pinIcon,
            sortKey: spec.isSOS ? 300 : spec.isSelected ? 200 : 100,
          },
          geometry: { type: 'Point', coordinates: coord },
        });
      }
      return { type: 'FeatureCollection' as const, features };
    }, [displayedMembers, activeSelectedId, navigationRoute, markerSprites.pinIconByMember, markerSprites.readyIcons, styleLoadedTick, smoothCoords]);

    const familyHomeZonesGeoJSON = useMemo(() => {
      const features: GeoJSON.Feature[] = [];
      for (const h of familyHomes) {
        if (!isValidCoord(h.longitude, h.latitude)) continue;
        features.push({
          type: 'Feature',
          id: `home-zone-${h.userId}`,
          properties: {
            color: h.color || (h.isSelf ? '#4F46E5' : '#0D9488'),
          },
          geometry: createGeodesicCirclePolygon(h.longitude, h.latitude, h.radiusMeters ?? 85),
        });
      }
      return { type: 'FeatureCollection' as const, features };
    }, [familyHomes]);

    const familyHomePinsGeoJSON = useMemo(() => {
      const features: GeoJSON.Feature[] = [];
      if (styleLoadedTick === 0) return { type: 'FeatureCollection' as const, features };
      for (const h of familyHomes) {
        if (!isValidCoord(h.longitude, h.latitude)) continue;
        const homeIcon = markerSprites.homeIconByUser[h.userId];
        if (!homeIcon || !markerSprites.readyIcons[homeIcon]) continue;
        features.push({
          type: 'Feature',
          id: `home-pin-${h.userId}`,
          properties: {
            userId: h.userId,
            homeIcon,
            sortKey: h.isSelf ? 90 : 80,
          },
          geometry: { type: 'Point', coordinates: [h.longitude, h.latitude] },
        });
      }
      return { type: 'FeatureCollection' as const, features };
    }, [familyHomes, markerSprites.homeIconByUser, markerSprites.readyIcons, styleLoadedTick]);

    const savedPlaceZonesGeoJSON = useMemo(() => {
      const features: GeoJSON.Feature[] = [];
      for (const p of savedPlaces) {
        if (!isValidCoord(p.longitude, p.latitude)) continue;
        features.push({
          type: 'Feature',
          id: `place-zone-${p.id}`,
          properties: {
            color: p.color || '#7C3AED',
          },
          geometry: createGeodesicCirclePolygon(p.longitude, p.latitude, p.radiusMeters ?? 85),
        });
      }
      return { type: 'FeatureCollection' as const, features };
    }, [savedPlaces]);

    const savedPlacePinsGeoJSON = useMemo(() => {
      const features: GeoJSON.Feature[] = [];
      if (styleLoadedTick === 0) return { type: 'FeatureCollection' as const, features };
      for (const p of savedPlaces) {
        if (!isValidCoord(p.longitude, p.latitude)) continue;
        const placeIcon = markerSprites.placeIconById[p.id];
        if (!placeIcon || !markerSprites.readyIcons[placeIcon]) continue;
        features.push({
          type: 'Feature',
          id: `place-pin-${p.id}`,
          properties: {
            placeId: p.id,
            placeIcon,
            sortKey: 85,
          },
          geometry: { type: 'Point', coordinates: [p.longitude, p.latitude] },
        });
      }
      return { type: 'FeatureCollection' as const, features };
    }, [savedPlaces, markerSprites.placeIconById, markerSprites.readyIcons, styleLoadedTick]);

    const routeGeoJSON = useMemo(() => {
      return {
        type: 'FeatureCollection' as const,
        features: displayedMembers
          .filter((m) => m.routeHistory && m.routeHistory.length > 1)
          .map((m) => ({
            type: 'Feature' as const,
            id: `route-${m.id}`,
            properties: {
              memberId: m.id,
              color: m.color || (m.isOnline ? '#2563EB' : '#64748B'),
            },
            geometry: {
              type: 'LineString' as const,
              coordinates: m.routeHistory!,
            },
          })),
      };
    }, [displayedMembers]);

    const navigationRouteGeoJSON = useMemo(() => {
      if (!navigationRoute) return null;
      const coords =
        navigationRoute.coordinates && navigationRoute.coordinates.length > 0
          ? navigationRoute.coordinates.map((c) => [c.longitude, c.latitude])
          : [
              [navigationRoute.from.longitude, navigationRoute.from.latitude],
              [navigationRoute.to.longitude, navigationRoute.to.latitude],
            ];

      return {
        type: 'FeatureCollection' as const,
        features: [
          {
            type: 'Feature' as const,
            id: 'active-navigation-route',
            properties: {
              color: navigationRoute.isOffline ? '#F59E0B' : '#10B981',
            },
            geometry: { type: 'LineString' as const, coordinates: coords },
          },
        ],
      };
    }, [navigationRoute]);

    const handleFocusOnMember = (member: FamilyMember3D) => {
      isMarkerTappedRef.current = true;
      setTimeout(() => {
        isMarkerTappedRef.current = false;
      }, 350);

      setInternalSelectedId(member.id);
      onSelectMember?.(member);
      if (isValidCoord(member.longitude, member.latitude)) {
        cameraRef.current?.flyTo({
          center: [member.longitude, member.latitude],
          zoom: 18,
          pitch: is3DMode ? 55 : 0,
          bearing: -17.6,
          duration: 1000,
        });
      }
    };

    const handleMapPress = () => {
      if (isMarkerTappedRef.current) return;
      onMapInteraction?.();
      if (activeSelectedId) {
        setInternalSelectedId(null);
        onCancelFocus?.();
        onSelectMember?.(null);
        cameraRef.current?.easeTo({ zoom: 15, duration: 600 });
      }
    };

    useImperativeHandle(ref, () => ({
      focusOnMember: (memberId: string) => {
        const member = members.find((m) => m.id === memberId);
        if (member) handleFocusOnMember(member);
      },
      focusOnCoordinates: (latitude: number, longitude: number, memberId?: string) => {
        if (memberId) {
          setInternalSelectedId(memberId);
          const member = members.find((m) => m.id === memberId);
          if (member) onSelectMember?.(member);
        }
        if (isValidCoord(longitude, latitude)) {
          cameraRef.current?.flyTo({
            center: [longitude, latitude],
            zoom: 18,
            pitch: is3DMode ? 55 : 0,
            bearing: -17.6,
            duration: 1000,
          });
        }
      },
      flyTo: (options) => {
        cameraRef.current?.flyTo(options);
      },
      animateToRegion: (region, duration = 1000) => {
        cameraRef.current?.flyTo({
          center: [region.longitude, region.latitude],
          zoom: 18,
          pitch: is3DMode ? 55 : 0,
          bearing: is3DMode ? -17.6 : 0,
          duration,
        });
      },
    }), [members, is3DMode, onSelectMember]);

    if (!MapLibre) {
      return null;
    }

    const { Map, Camera, VectorSource, GeoJSONSource, Layer, Marker, ViewAnnotation, Images, RasterSource } = MapLibre;
    const AnnotationComponent = ViewAnnotation || Marker;
    const isUsingViewAnnotation = Boolean(ViewAnnotation);

    const toggle3DCamera = () => {
      const next3D = !is3DMode;
      setIs3DMode(next3D);
      cameraRef.current?.easeTo({
        center: [centerLng, centerLat],
        pitch: next3D ? 55 : 0,
        bearing: next3D ? -17.6 : 0,
        duration: 600,
      });
    };

    const isSatelliteActive =
      mapMode === 'satellite' || (mapMode === 'auto' && isAutoSatellite);
    const baseVectorStyleUrl = OPENFREEMAP_STYLES.liberty;

    const handleZoomChangeEvent = (e: any) => {
      const z =
        e?.nativeEvent?.zoom ??
        e?.properties?.zoomLevel ??
        e?.nativeEvent?.properties?.zoomLevel;
      if (typeof z !== 'number' || !Number.isFinite(z)) return;
      setIsAutoSatellite((prev) => {
        if (!prev && z >= AUTO_SATELLITE_ON_ZOOM) return true;
        if (prev && z < AUTO_SATELLITE_OFF_ZOOM) return false;
        return prev;
      });
      setShowStatusPills((prev) => {
        if (!prev && z >= STATUS_PILL_SHOW_ZOOM) return true;
        if (prev && z < STATUS_PILL_HIDE_ZOOM) return false;
        return prev;
      });
    };

    return (
      <View style={styles.container} onTouchStart={() => onMapInteraction?.()}>
        <Map
          style={styles.map}
          mapStyle={baseVectorStyleUrl}
          onPress={handleMapPress}
          onDidFinishLoadingStyle={() => {
            const ids = Array.from(knownIconsRef.current);
            if (NativeMarkerBitmap?.syncCachedIcons && ids.length > 0) {
              NativeMarkerBitmap.syncCachedIcons(ids)
                .catch(() => 0)
                .finally(() => {
                  if (isMountedRef.current) setStyleLoadedTick((t) => t + 1);
                });
            } else {
              setStyleLoadedTick((t) => t + 1);
            }
          }}
          onRegionWillChange={(e: any) => {
            setIsCameraMoving(true);
            if (e.nativeEvent?.userInteraction) onMapInteraction?.();
          }}
          onRegionIsChanging={(e: any) => {
            if (e.nativeEvent?.userInteraction) onMapInteraction?.();
            handleZoomChangeEvent(e);
            const heading = e.properties?.heading ?? e.nativeEvent?.properties?.heading ?? e.nativeEvent?.bearing;
            if (
              typeof heading === 'number' &&
              Number.isFinite(heading) &&
              Math.abs(heading - lastEmittedBearingRef.current) >= 2
            ) {
              lastEmittedBearingRef.current = heading;
              setMapBearing(heading);
            }
          }}
          onRegionDidChange={(e: any) => {
            setIsCameraMoving(false);
            handleZoomChangeEvent(e);
            const rawCenter =
              e?.nativeEvent?.center ??
              e?.properties?.center ??
              e?.nativeEvent?.properties?.center ??
              e?.geometry?.coordinates;
            if (
              Array.isArray(rawCenter) &&
              rawCenter.length >= 2 &&
              isValidCoord(rawCenter[0], rawCenter[1])
            ) {
              onCameraCenterChange?.(rawCenter[1], rawCenter[0]);
            }
            const heading = e.properties?.heading ?? e.nativeEvent?.properties?.heading ?? e.nativeEvent?.bearing;
            if (typeof heading === 'number' && Number.isFinite(heading)) {
              lastEmittedBearingRef.current = heading;
              setMapBearing(heading);
            }
          }}
        >
          <Camera
            ref={cameraRef}
            initialViewState={{
              center: [centerLng, centerLat],
              zoom: 16,
              pitch: 55,
              bearing: -17.6,
            }}
          />

          {/* Auto-Satellite Imagery on High Zoom (Life360-style) or Manual Satellite Theme */}
          {styleLoadedTick > 0 && RasterSource && (
            <RasterSource
              id="esri-satellite-source"
              tiles={SATELLITE_TILE_URLS}
              tileSize={256}
              maxzoom={20}
              attribution="Satellite Imagery"
            >
              <Layer
                id="esri-satellite-layer"
                type="raster"
                beforeId="3d-buildings-extrusion"
                layout={{
                  visibility: isSatelliteActive ? 'visible' : 'none',
                }}
                paint={{
                  'raster-opacity': 1,
                  'raster-fade-duration': 180,
                }}
              />
            </RasterSource>
          )}

          {styleLoadedTick > 0 &&
            isWeatherVisible &&
            (weatherMode === 'both' || weatherMode === 'radar') &&
            activeTileUrl &&
            RasterSource && (
              <RasterSource
                id="rainviewer-source"
                tiles={[activeTileUrl]}
                tileSize={512}
                maxzoom={7}
                attribution="Weather data by RainViewer"
              >
                <Layer
                  id="rainviewer-layer"
                  type="raster"
                  beforeId="3d-buildings-extrusion"
                  paint={{
                    'raster-opacity': 0.68,
                    'raster-fade-duration': 300,
                  }}
                />
              </RasterSource>
            )}

          <VectorSource id="openfreemap-planet" url="https://tiles.openfreemap.org/planet">
            <Layer
              id="3d-buildings-extrusion"
              type="fill-extrusion"
              source="openfreemap-planet"
              source-layer="building"
              minzoom={15}
              filter={['!=', ['get', 'hide_3d'], true]}
              layout={{
                visibility: isSatelliteActive ? 'none' : 'visible',
              }}
              paint={{
                'fill-extrusion-color': [
                  'interpolate',
                  ['linear'],
                  ['get', 'render_height'],
                  0,
                  '#E2E8F0',
                  100,
                  '#CBD5E1',
                  250,
                  '#94A3B8',
                ],
                'fill-extrusion-height': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  15,
                  0,
                  15.5,
                  ['get', 'render_height'],
                ],
                'fill-extrusion-base': [
                  'interpolate',
                  ['linear'],
                  ['zoom'],
                  15,
                  0,
                  15.5,
                  ['get', 'render_min_height'],
                ],
                'fill-extrusion-opacity': isSatelliteActive ? 0.35 : 0.85,
                'fill-extrusion-vertical-gradient': true,
              }}
            />
          </VectorSource>

          {navigationRouteGeoJSON && (
            <GeoJSONSource id="nav-route-source" data={navigationRouteGeoJSON}>
              <Layer
                id="nav-route-line-casing"
                type="line"
                source="nav-route-source"
                layout={{ 'line-cap': 'round', 'line-join': 'round' }}
                paint={{
                  'line-color': '#064E3B',
                  'line-width': 7,
                  'line-opacity': 0.8,
                }}
              />
              <Layer
                id="nav-route-line"
                type="line"
                source="nav-route-source"
                layout={{ 'line-cap': 'round', 'line-join': 'round' }}
                paint={{
                  'line-color': ['get', 'color'],
                  'line-width': 4.5,
                  'line-opacity': 1,
                }}
              />
            </GeoJSONSource>
          )}

          <GeoJSONSource id="family-routes" data={routeGeoJSON}>
            <Layer
              id="family-route-lines"
              type="line"
              source="family-routes"
              layout={{ 'line-cap': 'round', 'line-join': 'round' }}
              paint={{
                'line-color': ['get', 'color'],
                'line-width': 4,
                'line-opacity': 0.8,
              }}
            />
          </GeoJSONSource>

          {styleLoadedTick > 0 && showSafetyPOIs && (
            <SafetyMarkersOverlay centerLat={centerLat} centerLng={centerLng} MapLibre={MapLibre} />
          )}

          <GeoJSONSource id="sos-danger-areas" data={sosAreaGeoJSON}>
            <Layer
              id="sos-danger-outer-fill"
              type="fill"
              source="sos-danger-areas"
              filter={['==', ['get', 'ring'], 'outer']}
              paint={{ 'fill-color': '#EF4444', 'fill-opacity': 0.16 }}
            />
            <Layer
              id="sos-danger-outer-stroke"
              type="line"
              source="sos-danger-areas"
              filter={['==', ['get', 'ring'], 'outer']}
              paint={{ 'line-color': '#DC2626', 'line-width': 2.5, 'line-opacity': 0.78 }}
            />
            <Layer
              id="sos-danger-inner-fill"
              type="fill"
              source="sos-danger-areas"
              filter={['==', ['get', 'ring'], 'inner']}
              paint={{ 'fill-color': '#DC2626', 'fill-opacity': 0.25 }}
            />
            <Layer
              id="sos-danger-inner-stroke"
              type="line"
              source="sos-danger-areas"
              filter={['==', ['get', 'ring'], 'inner']}
              paint={{ 'line-color': '#991B1B', 'line-width': 1.8, 'line-opacity': 0.85 }}
            />
          </GeoJSONSource>

          <GeoJSONSource id="member-ground-halos" data={memberGroundHalosGeoJSON}>
            <Layer
              id="member-ground-halo-outer"
              type="circle"
              source="member-ground-halos"
              paint={{
                'circle-radius': 22,
                'circle-color': ['get', 'color'],
                'circle-opacity': 0.14,
                'circle-stroke-width': 1.5,
                'circle-stroke-color': ['get', 'color'],
                'circle-stroke-opacity': 0.45,
                'circle-pitch-alignment': 'map',
              }}
            />
          </GeoJSONSource>

          <GeoJSONSource id="family-home-zones" data={familyHomeZonesGeoJSON}>
            <Layer
              id="family-home-zones-fill"
              type="fill"
              source="family-home-zones"
              paint={{ 'fill-color': ['get', 'color'], 'fill-opacity': 0.12 }}
            />
            <Layer
              id="family-home-zones-stroke"
              type="line"
              source="family-home-zones"
              paint={{ 'line-color': ['get', 'color'], 'line-width': 1.8, 'line-opacity': 0.55 }}
            />
          </GeoJSONSource>

          <GeoJSONSource id="saved-place-zones" data={savedPlaceZonesGeoJSON}>
            <Layer
              id="saved-place-zones-fill"
              type="fill"
              source="saved-place-zones"
              paint={{ 'fill-color': ['get', 'color'], 'fill-opacity': 0.12 }}
            />
            <Layer
              id="saved-place-zones-stroke"
              type="line"
              source="saved-place-zones"
              paint={{ 'line-color': ['get', 'color'], 'line-width': 1.8, 'line-opacity': 0.55 }}
            />
          </GeoJSONSource>

          <GeoJSONSource
            id="family-homes-source"
            data={familyHomePinsGeoJSON}
            hitbox={{ top: 20, right: 20, bottom: 20, left: 20 }}
            onPress={(event: any) => {
              event?.stopPropagation?.();
              const features = event?.nativeEvent?.features ?? event?.features;
              const userId = features?.[0]?.properties?.userId;
              if (!userId) return;
              const tappedHome = familyHomes.find((h) => h.userId === userId);
              if (!tappedHome) return;
              cameraRef.current?.flyTo({
                center: [tappedHome.longitude, tappedHome.latitude],
                zoom: 18,
                pitch: is3DMode ? 55 : 0,
                bearing: -17.6,
                duration: 900,
              });
              if (onPressHome) {
                onPressHome(tappedHome);
              } else {
                Alert.alert(
                  `🏠 ${tappedHome.label}`,
                  tappedHome.address || `${tappedHome.latitude.toFixed(5)}, ${tappedHome.longitude.toFixed(5)}`
                );
              }
            }}
          >
            <Layer
              id="family-homes-layer"
              type="symbol"
              source="family-homes-source"
              beforeId="family-compass-layer"
              layout={{
                'icon-image': ['get', 'homeIcon'],
                'icon-anchor': 'bottom',
                'icon-rotation-alignment': 'viewport',
                'icon-pitch-alignment': 'viewport',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'symbol-sort-key': ['get', 'sortKey'],
              }}
            />
          </GeoJSONSource>

          <GeoJSONSource
            id="saved-places-source"
            data={savedPlacePinsGeoJSON}
            hitbox={{ top: 20, right: 20, bottom: 20, left: 20 }}
            onPress={(event: any) => {
              event?.stopPropagation?.();
              const features = event?.nativeEvent?.features ?? event?.features;
              const placeId = features?.[0]?.properties?.placeId;
              if (!placeId) return;
              const tappedPlace = savedPlaces.find((p) => p.id === placeId);
              if (!tappedPlace) return;
              cameraRef.current?.flyTo({
                center: [tappedPlace.longitude, tappedPlace.latitude],
                zoom: 18,
                pitch: is3DMode ? 55 : 0,
                bearing: -17.6,
                duration: 900,
              });
              if (onPressPlace) {
                onPressPlace(tappedPlace);
              } else {
                Alert.alert(
                  tappedPlace.label,
                  tappedPlace.address || `${tappedPlace.latitude.toFixed(5)}, ${tappedPlace.longitude.toFixed(5)}`
                );
              }
            }}
          >
            <Layer
              id="saved-places-layer"
              type="symbol"
              source="saved-places-source"
              beforeId="family-compass-layer"
              layout={{
                'icon-image': ['get', 'placeIcon'],
                'icon-anchor': 'bottom',
                'icon-rotation-alignment': 'viewport',
                'icon-pitch-alignment': 'viewport',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'symbol-sort-key': ['get', 'sortKey'],
              }}
            />
          </GeoJSONSource>

          <GeoJSONSource id="family-compass-source" data={memberCompassGeoJSON}>
            <Layer
              id="family-compass-layer"
              type="symbol"
              source="family-compass-source"
              beforeId="family-pins-layer"
              layout={{
                'icon-image': ['get', 'compassIcon'],
                'icon-rotate': ['get', 'heading'],
                'icon-rotation-alignment': 'map',
                'icon-pitch-alignment': 'map',
                'icon-anchor': 'center',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'symbol-sort-key': ['get', 'sortKey'],
              }}
            />
          </GeoJSONSource>

          <GeoJSONSource
            id="family-pins-source"
            data={memberPinsGeoJSON}
            hitbox={{ top: 22, right: 22, bottom: 22, left: 22 }}
            onPress={(event: any) => {
              event?.stopPropagation?.();
              const features = event?.nativeEvent?.features ?? event?.features;
              const memberId = features?.[0]?.properties?.memberId;
              if (!memberId) return;
              const tapped = displayedMembers.find((m) => m.id === memberId);
              if (tapped) handleFocusOnMember(tapped);
            }}
          >
            <Layer
              id="family-pins-layer"
              type="symbol"
              source="family-pins-source"
              layout={{
                'icon-image': ['get', 'pinIcon'],
                'icon-anchor': 'bottom',
                'icon-rotation-alignment': 'viewport',
                'icon-pitch-alignment': 'viewport',
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'symbol-z-order': 'source',
                'symbol-sort-key': ['get', 'sortKey'],
              }}
            />
          </GeoJSONSource>

          {styleLoadedTick > 0 &&
            displayedMembers.map((member) => {
              const spec = getMemberVisualSpec(member, activeSelectedId, navigationRoute);
              if (!spec.isSelected && !spec.isSOS && !member.isAtHome && !member.statusLabel) return null;
              const coord = smoothCoords[member.id] ?? [member.longitude, member.latitude];
              if (!isValidCoord(coord[0], coord[1])) return null;
              return (
                <MemberCalloutAnnotation
                  key={`callout-${member.id}`}
                  member={member}
                  lngLat={coord}
                  spec={spec}
                  nowMs={nowMs}
                  onPress={() => handleFocusOnMember(member)}
                  Annotation={AnnotationComponent}
                  isViewAnnotation={isUsingViewAnnotation}
                  styleLoadedTick={styleLoadedTick}
                  isZoomedIn={showStatusPills}
                />
              );
            })}
        </Map>

        {isWeatherVisible && (weatherMode === 'both' || weatherMode === 'wind') && (
          <WindParticleOverlay
            windSpeedMs={currentWindSpeedMs}
            windDirectionDeg={currentWindDirectionDeg}
            isActive={isWeatherVisible}
            isPaused={isCameraMoving}
            mapBearing={mapBearing}
          />
        )}

        <View style={styles.controlsPanel}>
          <TouchableOpacity
            style={styles.controlButton}
            onPress={() => {
              onMapInteraction?.();
              toggle3DCamera();
            }}
          >
            <Text style={styles.controlText}>{is3DMode ? '3D' : '2D'}</Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[
              styles.controlButton,
              styles.layerControlButton,
              (showLayerMenu || isSatelliteActive) && styles.controlButtonActive,
            ]}
            onPress={() => {
              onMapInteraction?.();
              setShowLayerMenu(true);
            }}
            activeOpacity={0.85}
          >
            <Ionicons
              name="layers"
              size={18}
              color={isSatelliteActive ? '#38BDF8' : '#FFFFFF'}
            />
            <Text style={[styles.layerControlTag, isSatelliteActive && { color: '#38BDF8' }]}>
              {mapMode === 'auto' ? 'AUTO' : mapMode === 'satellite' ? 'SAT' : 'STREET'}
            </Text>
          </TouchableOpacity>

          <TouchableOpacity
            style={[styles.controlButton, styles.weatherControlButton, isWeatherVisible && styles.controlButtonActive]}
            onPress={() => {
              onMapInteraction?.();
              if (controlledOnToggleWeather) {
                controlledOnToggleWeather();
              } else {
                setInternalWeatherVisible((prev) => !prev);
              }
            }}
          >
            <Ionicons
              name={isWeatherVisible ? 'rainy' : 'cloud-outline'}
              size={16}
              color={isWeatherVisible ? '#38BDF8' : '#FFFFFF'}
            />
            <Text
              style={[styles.controlText, styles.weatherControlText, isWeatherVisible && { color: '#38BDF8' }]}
              numberOfLines={1}
            >
              {isWeatherVisible ? 'WEATHER' : 'RADAR'}
            </Text>
          </TouchableOpacity>
        </View>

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
          onSelectMode={(mode) => setMapMode(mode)}
          onClose={() => setShowLayerMenu(false)}
        />
      </View>
    );
  }
);

export default FamilyMapNative3D;

const styles = StyleSheet.create({
  container: { flex: 1 },
  map: { flex: 1 },
  markerContainer: { alignItems: 'center' },
  infoBadge: {
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 12,
    marginBottom: 2,
    alignItems: 'center',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 8,
    elevation: 7,
    borderWidth: 1,
    borderColor: '#E2E8F0',
  },
  infoBadgeSelected: {
    backgroundColor: '#FFFFFF',
    borderColor: '#CBD5E1',
    shadowOpacity: 0.22,
    shadowRadius: 10,
    elevation: 8,
  },
  nameBoxPointer: {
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
    marginTop: -2,
    marginBottom: 2,
  },
  markerTitleRow: { flexDirection: 'row', alignItems: 'center', gap: 5 },
  markerTitleDot: { width: 6.5, height: 6.5, borderRadius: 3.25 },
  memberName: { color: '#0F172A', fontSize: 12.5, fontWeight: '800', letterSpacing: 0.1 },
  metaText: { color: '#64748B', fontSize: 10, fontWeight: '600', marginTop: 2 },
  atHomeExpandedPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#EEF2FF',
    borderRadius: 9,
    paddingHorizontal: 7,
    paddingVertical: 3,
    marginTop: 4,
    borderWidth: 1,
    borderColor: '#C7D2FE',
  },
  atHomeExpandedText: {
    color: '#312E81',
    fontSize: 10.5,
    fontWeight: '800',
  },
  atHomeBubble: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#FFFFFF',
    paddingHorizontal: 10,
    paddingVertical: 5.5,
    borderRadius: 15,
    marginBottom: 2,
    borderWidth: 1.5,
    borderColor: '#C7D2FE',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 8,
    elevation: 7,
  },
  atHomeMiniIcon: {
    width: 17,
    height: 17,
    borderRadius: 8.5,
    backgroundColor: '#4F46E5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  atHomeBubbleText: {
    color: '#312E81',
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.1,
  },
  controlsPanel: { position: 'absolute', top: 54, right: 16, gap: 10 },
  controlButton: {
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 14,
    alignItems: 'center',
    minWidth: 54,
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.28,
    shadowRadius: 6,
    elevation: 6,
  },
  layerControlButton: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    gap: 2,
  },
  layerControlTag: {
    color: '#E2E8F0',
    fontSize: 8.5,
    fontWeight: '800',
    letterSpacing: 0.5,
  },
  controlButtonActive: {
    backgroundColor: 'rgba(15, 23, 42, 0.95)',
    borderWidth: 1.5,
    borderColor: '#38BDF8',
  },
  weatherControlButton: {
    minWidth: 62,
    paddingHorizontal: 6,
    paddingVertical: 8,
    gap: 3,
  },
  weatherControlText: {
    fontSize: 9.5,
    fontWeight: '800',
    letterSpacing: 0.3,
  },
  controlText: { color: '#FFFFFF', fontWeight: '700', fontSize: 12 },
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
  memberChipActive: { backgroundColor: '#2563EB' },
  chipDot: { width: 8, height: 8, borderRadius: 4 },
  chipText: { color: '#FFFFFF', fontSize: 12, fontWeight: '600' },
});
