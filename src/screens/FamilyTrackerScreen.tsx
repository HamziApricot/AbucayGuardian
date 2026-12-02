import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
    View, Text, StyleSheet, TouchableOpacity, ActivityIndicator,
    FlatList, Image, Animated, PanResponder, Linking, Vibration, Platform, DeviceEventEmitter,
} from 'react-native';
import { useFocusEffect, useRoute } from '@react-navigation/native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { useAlert } from '../context/AlertContext';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { getDeviceBatteryLevel, getDevicePowerState, subscribeToBatteryHealth } from '../services/batteryService';
import { Colors, Spacing, BorderRadius } from '../constants/theme';
import { supabase } from '../lib/supabase';
import { useAuth } from '../context/AuthContext';
import { useFamily } from '../context/FamilyContext';
import { smartMotionEngine } from '../services/SmartMotionEngine';
import { FamilyMember, TrackerLocation } from '../types';
import { LocationTrackingService, getBackgroundGeolocation } from '../services/LocationTrackingService';
import { checkBatteryOptimizations } from '../services/batteryOptimization';
import { startBackgroundLocationTracking } from '../services/BackgroundLocationTask';
import { FamilyMap3D, type FamilyMember3D, type FamilyMap3DHandle } from '../components/FamilyMap3D';
import { WeatherHUD, type WeatherDisplayMode } from '../components/WeatherHUD';
import {
    fetchRainViewerFrames,
    fetchPointForecast,
    getRainViewerTileUrl,
    getCurrentHourIndex,
    type RainViewerData,
    type PointForecast,
} from '../services/WeatherService';
import { TurnByTurnHUD } from '../components/TurnByTurnHUD';
import {
    getTurnByTurnRoute,
    calculateDistanceMeters,
    formatDistance,
    formatDuration,
    type NavigationRoute,
} from '../services/RoutingService';
import { FamilyActionSheet } from '../components/FamilyActionSheet';
import {
    sendEmergencySMSToFamily,
    sendCheckInSMSToMember,
    sendLoudPingSMSToMember,
} from '../services/EmergencySMSService';
import {
    queueSOSEvent,
    queueLocationUpdate,
    getQueuedLocations,
    clearLocationQueue,
    saveLastKnownLocation,
    getLastKnownLocation,
    saveLastFetchTimestamp,
    getLastFetchTimestamp,
} from '../utils/cache';
import { getTrackingStatus, formatFromAgo } from '../utils/tracking';
import { sendEmergencyPushNotification, scheduleLocalFamilyActivityNotification } from '../services/EmergencyNotificationService';
import { INITIAL_SAFETY_GEOJSON } from '../services/SafetyPOIService';
import { HomeSetupModal } from '../components/HomeSetupModal';
import { SOSSafeCheckInModal } from '../components/SOSSafeCheckInModal';
import {
    getOwnActiveSOSStatus,
    recordOwnActiveSOS,
    resolveOwnActiveSOS,
    getLastOwnSOSResolvedAt,
    extractLatestActiveSOSEvents,
    type ActiveSilentSOSStatus,
} from '../services/SilentSOSService';
import {
    fetchFamilyHomes,
    cachePeerFamilyHome,
    syncHomeDwellMap,
    formatAtHomeDuration,
    reverseGeocodeCoordinates,
    HOME_UPDATED_EVENT,
    type DwellSubject,
    type FamilyHomeMarker,
    type UserHome,
} from '../services/HomeService';
import { AddPlaceModal, type PickedPlaceDraft } from '../components/AddPlaceModal';
import {
    getAllCirclePlaces,
    deleteUserPlace,
    cachePeerSavedPlaces,
    getPresetForCategory,
    PLACES_UPDATED_EVENT,
    type PlaceCategory,
    type SavedPlace,
} from '../services/PlaceService';
import {
    evaluateOwnActivityAndNotify,
    flushPendingActivityQueue,
    notifyPeerActivitiesOnReconnect,
    syncAllPlaceDwellMap,
    getOwnActiveDwellState,
    restoreOwnDwellFromServer,
    getMemberLiveActivityStatus,
    getMemberActivityMap,
    recordIncomingMemberActivity,
    FAMILY_MEMBER_ACTIVITY_EVENT,
    OWN_ACTIVITY_UPDATED_EVENT,
    type MemberActivitySnapshot,
} from '../services/ActivityTelemetryService';
import {
    recordLocationUpdateInterval,
    type LocationUpdateSource,
} from '../services/LocationUpdateResearchService';

/**
 * Calculates bearing angle in degrees (0-360) from coordinate 1 to coordinate 2.
 */
function calculateBearing(lat1: number, lon1: number, lat2: number, lon2: number): number {
    const toRad = (deg: number) => (deg * Math.PI) / 180;
    const toDeg = (rad: number) => (rad * 180) / Math.PI;

    const dLon = toRad(lon2 - lon1);
    const y = Math.sin(dLon) * Math.cos(toRad(lat2));
    const x =
        Math.cos(toRad(lat1)) * Math.sin(toRad(lat2)) -
        Math.sin(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.cos(dLon);
    const brng = toDeg(Math.atan2(y, x));
    return (brng + 360) % 360;
}

export interface ActiveSOSDanger {
    id: string;
    userId: string;
    name: string;
    phone?: string | null;
    avatarUrl?: string | null;
    lat: number;
    lng: number;
    battery?: number | null;
    triggeredAt: string;
    relationship?: string;
}

function computeArrivedAtFromHistory(
    historyRows: Array<{ lat: number; lng: number; captured_at: string }>,
    zoneLat: number,
    zoneLng: number,
    radiusMeters: number
): number | null {
    if (!historyRows || historyRows.length === 0) return null;

    // Sort newest -> oldest
    const sorted = [...historyRows].sort(
        (a, b) => Date.parse(b.captured_at) - Date.parse(a.captured_at)
    );

    // Use +35m hysteresis so brief GPS drift does not falsely split a continuous stay
    const exitThresholdMeters = radiusMeters + 35;
    let earliestInsideMs: number | null = null;

    for (const row of sorted) {
        const ts = Date.parse(row.captured_at);
        if (!Number.isFinite(ts)) continue;

        const dist = calculateDistanceMeters(row.lat, row.lng, zoneLat, zoneLng);
        if (dist <= exitThresholdMeters) {
            earliestInsideMs = ts;
        } else if (earliestInsideMs !== null) {
            // Found the exact boundary where the member entered the zone
            break;
        }
    }

    return earliestInsideMs;
}

export default function FamilyTrackerScreen() {
    const { user, userProfile, refreshProfile } = useAuth();
    const insets = useSafeAreaInsets();
    const route = useRoute<any>();
    const lastFocusedParamRef = useRef<string | null>(null);
    const { showAlert, showToast } = useAlert();
    const { isMemberActiveNow } = useFamily();

    useEffect(() => {
        if (!user?.id) return;
        smartMotionEngine.start();
        return () => {
            smartMotionEngine.stop();
        };
    }, [user?.id]);
    const [myLocation, setMyLocation] = useState<{ lat: number; lng: number } | null>(null);
    const [familyLocations, setFamilyLocations] = useState<(FamilyMember & { lat?: number; lng?: number; updated_at?: string; heading?: number | null; is_charging?: boolean; low_power_mode?: boolean })[]>([]);
    const [loading, setLoading] = useState(true);
    const [sharing, setSharing] = useState(false);
    const [userSpeed, setUserSpeed] = useState<number>(0);
    const [userAccuracy, setUserAccuracy] = useState<number>(5);
    const [userBattery, setUserBattery] = useState<number>(1.0);
    const [userIsCharging, setUserIsCharging] = useState<boolean>(false);
    const [userLowPowerMode, setUserLowPowerMode] = useState<boolean>(false);
    const [userHeading, setUserHeading] = useState<number>(0);
    const userBatteryRef = useRef<number>(1.0);
    const userChargingRef = useRef<boolean>(false);
    const userLowPowerRef = useRef<boolean>(false);
    const livePeerPowerRef = useRef<
        Record<string, { isCharging: boolean; lowPowerMode: boolean; receivedAtMs: number }>
    >({});
    const livePeerTimestampRef = useRef<Record<string, string>>({});
    const unplugStreakRef = useRef<number>(0);

    const hasValidCoords = (lat: unknown, lng: unknown): boolean => {
        const nLat = typeof lat === 'string' ? parseFloat(lat) : Number(lat);
        const nLng = typeof lng === 'string' ? parseFloat(lng) : Number(lng);
        return Number.isFinite(nLat) && Number.isFinite(nLng) && (nLat !== 0 || nLng !== 0);
    };

    const lastAcceptedFixRef = useRef<{ timestampMs: number; accuracy: number }>({
        timestampMs: 0,
        accuracy: 999,
    });

    const ingestFilteredSelfLocation = useCallback(
        (
            rawLat: number,
            rawLng: number,
            rawAccuracy: number | null | undefined,
            rawSpeed: number | null | undefined,
            rawHeading: number | null | undefined,
            timestampMs: number
        ) => {
            const acc = typeof rawAccuracy === 'number' && Number.isFinite(rawAccuracy) ? rawAccuracy : 15;

            // Ignore out-of-order OS cached locations
            if (timestampMs > 0 && timestampMs < lastAcceptedFixRef.current.timestampMs) {
                return null;
            }

            // Reject coarse cell/Wi-Fi jumps (>35m) once we already have a solid lock
            const hasExistingFix = Boolean(myLocationRef.current);
            if (hasExistingFix && acc > 35 && lastAcceptedFixRef.current.accuracy <= 25) {
                return null;
            }

            const motion = smartMotionEngine.ingestLocation({
                lat: rawLat,
                lng: rawLng,
                accuracy: acc,
                speedMs: rawSpeed ?? 0,
                timestampMs: timestampMs || Date.now(),
            });

            const coords = { lat: motion.coordinate.lat, lng: motion.coordinate.lng };
            lastAcceptedFixRef.current = {
                timestampMs: timestampMs || Date.now(),
                accuracy: motion.coordinate.accuracy,
            };

            if (rawHeading != null && rawHeading >= 0) {
                const rounded = Math.round(rawHeading);
                userHeadingRef.current = rounded;
                setUserHeading(rounded);
            }

            myLocationRef.current = coords;
            userSpeedRef.current = motion.coordinate.speedMs;
            userAccuracyRef.current = motion.coordinate.accuracy;

            setMyLocation(coords);
            setUserSpeed(motion.coordinate.speedMs);
            setUserAccuracy(motion.coordinate.accuracy);
            setLoading(false);
            saveLastKnownLocation(coords);

            return {
                coords,
                accuracy: motion.coordinate.accuracy,
                speed: motion.coordinate.speedMs,
            };
        },
        []
    );

    const stabilizeOwnPowerState = useCallback(
        (rawIsCharging: boolean, rawLowPower: boolean) => {
            if (rawIsCharging) {
                unplugStreakRef.current = 0;
                userChargingRef.current = true;
                setUserIsCharging(true);
            } else {
                unplugStreakRef.current += 1;
                if (unplugStreakRef.current >= 2) {
                    userChargingRef.current = false;
                    setUserIsCharging(false);
                }
            }
            userLowPowerRef.current = rawLowPower;
            setUserLowPowerMode(rawLowPower);
            return {
                isCharging: userChargingRef.current,
                lowPowerMode: userLowPowerRef.current,
            };
        },
        []
    );
    const myLocationRef = useRef<{ lat: number; lng: number } | null>(null);
    const userSpeedRef = useRef<number>(0);
    const userAccuracyRef = useRef<number>(5);
    const lastDbSyncRef = useRef<{ time: number; lat: number; lng: number; bat: number; charging: boolean }>({
        time: 0,
        lat: 0,
        lng: 0,
        bat: -1,
        charging: false,
    });
    const [userRouteHistory, setUserRouteHistory] = useState<[number, number][]>([]);
    const [selectedMemberId, setSelectedMemberId] = useState<string | null>(null);
    const [sheetMode, setSheetMode] = useState<'expanded' | 'peek' | 'collapsed'>('expanded');
    const isCollapsed = sheetMode !== 'expanded';
    const [cardHeight, setCardHeight] = useState<number>(380);
    const [headerHandleHeight, setHeaderHandleHeight] = useState<number>(48);
    const [safeCheckBottomY, setSafeCheckBottomY] = useState<number>(175);
    const [isDraggingSheet, setIsDraggingSheet] = useState<boolean>(false);
    const [isLocalOnline, setIsLocalOnline] = useState(true);
    const [lastFetchTimestamp, setLastFetchTimestamp] = useState<string | null>(null);
    const wasOnlineRef = useRef(true);
    const [isMarkedSafe, setIsMarkedSafe] = useState(false);
    const [navigationRoute, setNavigationRoute] = useState<NavigationRoute | null>(null);
    const [currentNavStepIndex, setCurrentNavStepIndex] = useState<number>(0);
    const [remainingDistance, setRemainingDistance] = useState<number>(0);
    const userHeadingRef = useRef<number>(0);
    const headingSubRef = useRef<Location.LocationSubscription | null>(null);
    const prevCoordsRef = useRef<{ [userId: string]: { lat: number; lng: number } }>({});
    const sheetTranslateY = useRef(new Animated.Value(0)).current;
    const currentTranslateYRef = useRef<number>(0);
    const dragStartYRef = useRef<number>(0);
    const mapRef = useRef<FamilyMap3DHandle>(null);
    const isTriggeringSOSRef = useRef<boolean>(false);

    // Active Emergency SOS alerts for family members in immediate danger
    const [activeSOSAlerts, setActiveSOSAlerts] = useState<ActiveSOSDanger[]>([]);
    const [familyHomes, setFamilyHomes] = useState<FamilyHomeMarker[]>([]);
    const [homesLoaded, setHomesLoaded] = useState(false);
    const [placesLoaded, setPlacesLoaded] = useState(false);
    const dwellReadyRef = useRef(false);
    const lastSyncedDwellRef = useRef<{ placeId: string; label: string; category: string } | null>(null);
    const [familyLoaded, setFamilyLoaded] = useState(false);
    const [reloadingMembers, setReloadingMembers] = useState(false);
    const [homeDwellMap, setHomeDwellMap] = useState<Record<string, number>>({});
    const [homeNowTick, setHomeNowTick] = useState<number>(() => Date.now());
    const [showHomeModal, setShowHomeModal] = useState(false);
    const [savedPlaces, setSavedPlaces] = useState<SavedPlace[]>([]);
    const [historyRowsByUser, setHistoryRowsByUser] = useState<Record<string, any[]>>({});
    const [ownServerDwell, setOwnServerDwell] = useState<{ placeId: string | null; arrivedAtMs: number } | null>(null);
    const familyHomesRef = useRef<FamilyHomeMarker[]>([]);
    const savedPlacesRef = useRef<SavedPlace[]>([]);
    useEffect(() => { familyHomesRef.current = familyHomes; }, [familyHomes]);
    useEffect(() => { savedPlacesRef.current = savedPlaces; }, [savedPlaces]);
    const [placeDwellMap, setPlaceDwellMap] = useState<
        Record<string, { placeId: string; label: string; category: PlaceCategory; arrivedAtMs: number }>
    >({});
    const [memberActivityMap, setMemberActivityMap] = useState<Record<string, MemberActivitySnapshot>>({});
    const [placeAlertBanner, setPlaceAlertBanner] = useState<MemberActivitySnapshot | null>(null);
    const placeBannerAnim = useRef(new Animated.Value(-140)).current;
    const placeBannerOpacity = useRef(new Animated.Value(0)).current;
    const placeBannerScale = useRef(new Animated.Value(0.94)).current;
    const placeDismissTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const shownPopupKeysRef = useRef<Set<string>>(new Set());

    const dismissMapPlacePopup = useCallback(() => {
        if (placeDismissTimerRef.current) {
            clearTimeout(placeDismissTimerRef.current);
            placeDismissTimerRef.current = null;
        }
        Animated.parallel([
            Animated.timing(placeBannerAnim, {
                toValue: -140,
                duration: 230,
                useNativeDriver: true,
            }),
            Animated.timing(placeBannerOpacity, {
                toValue: 0,
                duration: 200,
                useNativeDriver: true,
            }),
            Animated.timing(placeBannerScale, {
                toValue: 0.94,
                duration: 220,
                useNativeDriver: true,
            }),
        ]).start(({ finished }) => {
            if (finished) {
                setPlaceAlertBanner(null);
            }
        });
    }, [placeBannerAnim, placeBannerOpacity, placeBannerScale]);

    const showMapPlacePopup = useCallback((snap: MemberActivitySnapshot): boolean => {
        if (!snap || snap.kind !== 'place' || !snap.placeLabel) return false;
        const dedupKey = `${snap.userId}:${snap.placeId || snap.placeLabel}:${snap.eventType}:${Math.floor(snap.timestampMs / (4 * 60_000))}`;
        if (shownPopupKeysRef.current.has(dedupKey)) return false;
        shownPopupKeysRef.current.add(dedupKey);

        if (placeDismissTimerRef.current) {
            clearTimeout(placeDismissTimerRef.current);
        }

        placeBannerAnim.stopAnimation();
        placeBannerOpacity.stopAnimation();
        placeBannerScale.stopAnimation();
        placeBannerAnim.setValue(-140);
        placeBannerOpacity.setValue(0);
        placeBannerScale.setValue(0.94);

        setPlaceAlertBanner(snap);
        Vibration.vibrate([0, 180, 90, 180]);

        Animated.parallel([
            Animated.spring(placeBannerAnim, {
                toValue: 0,
                damping: 16,
                stiffness: 190,
                mass: 0.9,
                useNativeDriver: true,
            }),
            Animated.timing(placeBannerOpacity, {
                toValue: 1,
                duration: 220,
                useNativeDriver: true,
            }),
            Animated.spring(placeBannerScale, {
                toValue: 1,
                damping: 16,
                stiffness: 200,
                useNativeDriver: true,
            }),
        ]).start();

        placeDismissTimerRef.current = setTimeout(() => {
            dismissMapPlacePopup();
        }, 9000);
        return true;
    }, [placeBannerAnim, placeBannerOpacity, placeBannerScale, dismissMapPlacePopup]);
    const [showAddPlaceModal, setShowAddPlaceModal] = useState(false);
    const [mapPickDraft, setMapPickDraft] = useState<{ category: PlaceCategory; label: string; radiusMeters: number } | null>(null);
    const [mapCenterCoords, setMapCenterCoords] = useState<{ latitude: number; longitude: number } | null>(null);
    const [mapPickAddress, setMapPickAddress] = useState<string>('Move map to aim pin...');
    const [isResolvingPickAddress, setIsResolvingPickAddress] = useState(false);
    const [pickedDraftForModal, setPickedDraftForModal] = useState<PickedPlaceDraft | null>(null);
    const isLocalOnlineRef = useRef<boolean>(true);
    const [dismissedSOSIds, setDismissedSOSIds] = useState<string[]>([]);
    const [ownActiveSOS, setOwnActiveSOS] = useState<ActiveSilentSOSStatus | null>(null);
    const [showOwnSOSSafeModal, setShowOwnSOSSafeModal] = useState(false);
    const [isResolvingOwnSOS, setIsResolvingOwnSOS] = useState(false);
    const ownSOSDismissedVisitRef = useRef(false);
    const deferOwnSOSModalForAlertRef = useRef(false);
    const dangerBannerAnim = useRef(new Animated.Value(-160)).current;
    const dangerPulseAnim = useRef(new Animated.Value(1)).current;
    const dangerSirenRotate = useRef(new Animated.Value(0)).current;

    // Weather radar & wind streamline state
    const [isWeatherVisible, setIsWeatherVisible] = useState(false);
    const [weatherMode, setWeatherMode] = useState<WeatherDisplayMode>('both');
    const [radarData, setRadarData] = useState<RainViewerData | null>(null);
    const [activeFrameIndex, setActiveFrameIndex] = useState(0);
    const [pointForecast, setPointForecast] = useState<PointForecast | null>(null);
    const [selectedHourIndex, setSelectedHourIndex] = useState(0);
    const [isLoadingWeather, setIsLoadingWeather] = useState(false);

    // Load weather data on demand or when center changes
    useEffect(() => {
        if (!isWeatherVisible) return;
        let isMounted = true;
        setIsLoadingWeather(true);

        const lat = myLocation?.lat ?? 14.7275;
        const lng = myLocation?.lng ?? 120.5378;

        Promise.all([
            fetchRainViewerFrames(),
            fetchPointForecast(lat, lng),
        ]).then(([rvData, fcData]) => {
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
        }).catch((err) => {
            console.warn('[FamilyTrackerScreen] Weather load error:', err);
            if (isMounted) setIsLoadingWeather(false);
        });

        return () => { isMounted = false; };
    }, [isWeatherVisible, myLocation?.lat, myLocation?.lng]);

    const activeTileUrl = React.useMemo(() => {
        if (!radarData || !radarData.frames || radarData.frames.length === 0) return null;
        const frame = radarData.frames[activeFrameIndex] || radarData.frames[radarData.frames.length - 1];
        if (!frame) return null;
        return getRainViewerTileUrl(radarData.host, frame.path, 512, 2, 1, 1);
    }, [radarData, activeFrameIndex]);

    const currentWindSpeedMs = React.useMemo(() => {
        if (!pointForecast?.hourly?.wind_speed_10m) return 3.5;
        const speedKmh = pointForecast.hourly.wind_speed_10m[selectedHourIndex] ?? 12;
        return speedKmh / 3.6;
    }, [pointForecast, selectedHourIndex]);

    const currentWindDirectionDeg = React.useMemo(() => {
        if (!pointForecast?.hourly?.wind_direction_10m) return 45;
        return pointForecast.hourly.wind_direction_10m[selectedHourIndex] ?? 45;
    }, [pointForecast, selectedHourIndex]);

    const toggleWeather = () => {
        setIsWeatherVisible((prev) => {
            const next = !prev;
            if (next) {
                collapseCard(); // Automatically slide bottom sheet down to expose map & radar
            }
            return next;
        });
    };

    const visibleSOSAlert = React.useMemo(() => {
        return activeSOSAlerts.find((a) => !dismissedSOSIds.includes(a.id)) || null;
    }, [activeSOSAlerts, dismissedSOSIds]);

    const [renderedSOSAlert, setRenderedSOSAlert] = useState<ActiveSOSDanger | null>(null);
    const dangerBannerOpacity = useRef(new Animated.Value(0)).current;

    // Animated entrance, exit before unmount, and continuous pulse & siren swing for danger alert banner
    useEffect(() => {
        if (visibleSOSAlert) {
            const isFirstMount = !renderedSOSAlert;
            setRenderedSOSAlert(visibleSOSAlert);
            if (isFirstMount) {
                dangerBannerAnim.setValue(-180);
                dangerBannerOpacity.setValue(0);
            }
            Animated.parallel([
                Animated.spring(dangerBannerAnim, {
                    toValue: 0,
                    tension: 70,
                    friction: 9,
                    useNativeDriver: true,
                }),
                Animated.timing(dangerBannerOpacity, {
                    toValue: 1,
                    duration: 220,
                    useNativeDriver: true,
                }),
            ]).start();

            const pulseLoop = Animated.loop(
                Animated.sequence([
                    Animated.timing(dangerPulseAnim, {
                        toValue: 1.035,
                        duration: 650,
                        useNativeDriver: true,
                    }),
                    Animated.timing(dangerPulseAnim, {
                        toValue: 1.0,
                        duration: 650,
                        useNativeDriver: true,
                    }),
                ])
            );

            const sirenLoop = Animated.loop(
                Animated.sequence([
                    Animated.timing(dangerSirenRotate, {
                        toValue: 1,
                        duration: 250,
                        useNativeDriver: true,
                    }),
                    Animated.timing(dangerSirenRotate, {
                        toValue: -1,
                        duration: 250,
                        useNativeDriver: true,
                    }),
                    Animated.timing(dangerSirenRotate, {
                        toValue: 0,
                        duration: 250,
                        useNativeDriver: true,
                    }),
                ])
            );

            pulseLoop.start();
            sirenLoop.start();

            return () => {
                pulseLoop.stop();
                sirenLoop.stop();
            };
        } else if (renderedSOSAlert) {
            Animated.parallel([
                Animated.timing(dangerBannerAnim, {
                    toValue: -180,
                    duration: 250,
                    useNativeDriver: true,
                }),
                Animated.timing(dangerBannerOpacity, {
                    toValue: 0,
                    duration: 210,
                    useNativeDriver: true,
                }),
            ]).start(({ finished }) => {
                if (finished) setRenderedSOSAlert(null);
            });
        }
    }, [visibleSOSAlert]);

    useEffect(() => {
        const id = sheetTranslateY.addListener(({ value }) => {
            currentTranslateYRef.current = value;
        });
        return () => sheetTranslateY.removeListener(id);
    }, [sheetTranslateY]);

    const collapsedHeight = 54 + Math.max(insets.bottom, 12);
    const peekVisibleHeight = Math.min(
        cardHeight,
        headerHandleHeight + safeCheckBottomY + Math.max(insets.bottom, 12) + 12
    );

    const collapsedSnapY = Math.max(0, cardHeight - collapsedHeight);
    const peekSnapY = Math.max(0, cardHeight - peekVisibleHeight);
    const activeMaxSnapY = selectedMemberId ? peekSnapY : collapsedSnapY;

    const sheetMetricsRef = useRef({
        mode: 'expanded' as 'expanded' | 'peek' | 'collapsed',
        maxSnapY: 0,
        hasSelectedMember: false,
    });
    sheetMetricsRef.current = {
        mode: sheetMode,
        maxSnapY: activeMaxSnapY,
        hasSelectedMember: Boolean(selectedMemberId),
    };

    const snapToSheetMode = useCallback((targetMode: 'expanded' | 'peek' | 'collapsed', customMaxSnapY?: number) => {
        const resolvedMode: 'expanded' | 'peek' | 'collapsed' =
            sheetMetricsRef.current.hasSelectedMember && targetMode === 'collapsed'
                ? 'peek'
                : targetMode;

        setSheetMode(resolvedMode);

        const maxY = customMaxSnapY ?? sheetMetricsRef.current.maxSnapY;
        const toValue = resolvedMode === 'expanded' ? 0 : maxY;

        Animated.spring(sheetTranslateY, {
            toValue,
            useNativeDriver: true,
            tension: 70,
            friction: 11,
        }).start();
    }, [sheetTranslateY]);

    const collapseCard = useCallback(() => {
        snapToSheetMode(selectedMemberId ? 'peek' : 'collapsed');
    }, [selectedMemberId, snapToSheetMode]);

    const expandCard = useCallback(() => {
        snapToSheetMode('expanded');
    }, [snapToSheetMode]);

    const peekMemberSheet = useCallback(() => {
        snapToSheetMode('peek');
    }, [snapToSheetMode]);

    useEffect(() => {
        if (isDraggingSheet) return;
        const targetY = sheetMode === 'expanded' ? 0 : activeMaxSnapY;
        sheetTranslateY.setValue(targetY);
        currentTranslateYRef.current = targetY;
    }, [cardHeight, peekVisibleHeight, activeMaxSnapY, sheetMode, isDraggingSheet, sheetTranslateY]);

    const sheetPanResponder = useRef(
        PanResponder.create({
            onStartShouldSetPanResponder: () => true,
            onMoveShouldSetPanResponder: (_, gestureState) => Math.abs(gestureState.dy) > 3,
            onPanResponderGrant: () => {
                sheetTranslateY.stopAnimation((val) => {
                    currentTranslateYRef.current = val;
                    dragStartYRef.current = val;
                });
                setIsDraggingSheet(true);
            },
            onPanResponderMove: (_, gestureState) => {
                const { maxSnapY } = sheetMetricsRef.current;
                const rawY = dragStartYRef.current + gestureState.dy;

                // Gentle rubber-band resistance at top (0) and bottom (peek / collapsed)
                let clampedY = rawY;
                if (rawY < 0) {
                    clampedY = rawY * 0.18;
                } else if (rawY > maxSnapY) {
                    clampedY = maxSnapY + (rawY - maxSnapY) * 0.18;
                }
                sheetTranslateY.setValue(clampedY);
            },
            onPanResponderRelease: (_, gestureState) => {
                setIsDraggingSheet(false);
                const { mode, maxSnapY, hasSelectedMember } = sheetMetricsRef.current;
                const restMode: 'expanded' | 'peek' | 'collapsed' = hasSelectedMember ? 'peek' : 'collapsed';

                // Tap on the middle gray handle toggles between peek/collapsed and expanded
                if (Math.abs(gestureState.dx) < 6 && Math.abs(gestureState.dy) < 6) {
                    snapToSheetMode(mode === 'expanded' ? restMode : 'expanded', maxSnapY);
                    return;
                }

                const finalY = dragStartYRef.current + gestureState.dy;
                const swipedUp = gestureState.vy < -0.35;
                const swipedDown = gestureState.vy > 0.35;

                if (swipedUp) {
                    snapToSheetMode('expanded', maxSnapY);
                } else if (swipedDown) {
                    snapToSheetMode(restMode, maxSnapY);
                } else {
                    snapToSheetMode(finalY < maxSnapY * 0.5 ? 'expanded' : restMode, maxSnapY);
                }
            },
            onPanResponderTerminate: () => {
                setIsDraggingSheet(false);
                const { mode, maxSnapY, hasSelectedMember } = sheetMetricsRef.current;
                snapToSheetMode(mode === 'expanded' ? 'expanded' : hasSelectedMember ? 'peek' : 'collapsed', maxSnapY);
            },
        })
    ).current;

    const [, setTick] = useState(0);
    // Periodically tick for relative timestamps and poll fresh family locations when online
    useEffect(() => {
        const timer = setInterval(() => {
            setTick((t) => t + 1);
            if (user?.id && isLocalOnlineRef.current) {
                fetchFamilyLocations();
            }
        }, 15000); // Poll every 15s when online so changes appear immediately
        return () => clearInterval(timer);
    }, [user?.id]);

    // Query and subscribe to real-time device battery percentage, charging & low-power health
    useEffect(() => {
        let unsubscribe: (() => void) | null = null;

        const initBattery = async () => {
            try {
                const power = await getDevicePowerState();
                if (power) {
                    setUserBattery(power.level);
                    setUserIsCharging(power.isCharging);
                    setUserLowPowerMode(power.lowPowerMode);
                    userBatteryRef.current = power.level;
                    userChargingRef.current = power.isCharging;
                    userLowPowerRef.current = power.lowPowerMode;
                } else {
                    const level = await getDeviceBatteryLevel();
                    if (level !== null && level >= 0) {
                        setUserBattery(level);
                        userBatteryRef.current = level;
                    }
                }
            } catch (e) {
                console.warn('[Battery] Query error:', e);
            }
        };

        initBattery();

        unsubscribe = subscribeToBatteryHealth((info) => {
            setUserBattery(info.level);
            userBatteryRef.current = info.level;
            const stable = stabilizeOwnPowerState(Boolean(info.isCharging), Boolean(info.lowPowerMode));

            // Immediately broadcast battery health update to family map even when stationary
            if (myLocationRef.current) {
                syncLocationToSupabaseAndFamily(
                    myLocationRef.current,
                    userSpeedRef.current,
                    userAccuracyRef.current,
                    info.level,
                    userHeadingRef.current,
                    stable.isCharging,
                    stable.lowPowerMode,
                    true // force DB sync on battery/charging change
                );
            }
        });

        return () => {
            if (unsubscribe) {
                unsubscribe();
            }
        };
    }, [user?.id]);

    // Unified helper: Broadcasts live location & battery health peer-to-peer and syncs to Supabase
    const syncLocationToSupabaseAndFamily = async (
        coords: { lat: number; lng: number },
        speed: number = 0,
        accuracy: number = 5,
        battery: number = userBatteryRef.current,
        heading: number = userHeadingRef.current,
        isCharging: boolean = userChargingRef.current,
        lowPowerMode: boolean = userLowPowerRef.current,
        forceDbSync: boolean = false,
        updateSource: LocationUpdateSource = 'watch_position'
    ) => {
        if (!user?.id) return;
        const intervalStartMs = Date.now();
        const nowIso = new Date(intervalStartMs).toISOString();
        const nowMs = intervalStartMs;

        // Always save last known coordinates to local storage for instant offline boot
        saveLastKnownLocation(coords);

        // If offline: buffer in local queue so satellite GPS points are NEVER lost
        if (!isLocalOnline) {
            queueLocationUpdate({
                user_id: user.id,
                lat: coords.lat,
                lng: coords.lng,
                accuracy,
                speed,
                battery,
                heading,
            });
            return;
        }

        const ownDwell = await getOwnActiveDwellState(user.id);
        const insideAnyKnownZone =
            familyHomesRef.current.some(
                (h) => calculateDistanceMeters(coords.lat, coords.lng, h.latitude, h.longitude) <= (h.radiusMeters ?? 85) + 45
            ) ||
            savedPlacesRef.current.some(
                (p) => calculateDistanceMeters(coords.lat, coords.lng, p.latitude, p.longitude) <= (p.radiusMeters ?? 85) + 45
            );

        // Never overwrite dwell_* with null if we are still inside a zone or dwell hasn't initialized
        const shouldOmitNullDwell = !ownDwell && (!dwellReadyRef.current || insideAnyKnownZone);

        const prevDwell = lastSyncedDwellRef.current;
        if (ownDwell && prevDwell?.placeId !== ownDwell.placeId) {
            lastSyncedDwellRef.current = {
                placeId: ownDwell.placeId,
                label: ownDwell.label,
                category: ownDwell.category,
            };
            supabase
                .from('place_events')
                .insert({
                    user_id: user.id,
                    place_id: ownDwell.placeId,
                    place_label: ownDwell.label,
                    place_category: ownDwell.category,
                    event_type: 'arrived',
                    lat: coords.lat,
                    lng: coords.lng,
                    occurred_at: new Date(ownDwell.arrivedAtMs).toISOString(),
                })
                .then(() => { }, () => { });
        } else if (!ownDwell && prevDwell && !insideAnyKnownZone && dwellReadyRef.current) {
            lastSyncedDwellRef.current = null;
            supabase
                .from('place_events')
                .insert({
                    user_id: user.id,
                    place_id: prevDwell.placeId,
                    place_label: prevDwell.label,
                    place_category: prevDwell.category,
                    event_type: 'left',
                    lat: coords.lat,
                    lng: coords.lng,
                    occurred_at: nowIso,
                })
                .then(() => { }, () => { });
        }

        const dwellPayload = ownDwell
            ? {
                dwell_place_id: ownDwell.placeId,
                dwell_place_label: ownDwell.label,
                dwell_category: ownDwell.category,
                dwell_arrived_at: new Date(ownDwell.arrivedAtMs).toISOString(),
            }
            : shouldOmitNullDwell
                ? {}
                : {
                    dwell_place_id: null,
                    dwell_place_label: null,
                    dwell_category: null,
                    dwell_arrived_at: null,
                };

        // 1. Peer-to-peer broadcast for instant real-time UI indicator on all circle members' devices (0ms DB latency)
        try {
            const broadcastPayload = {
                type: 'broadcast' as const,
                event: 'location_update',
                payload: {
                    user_id: user.id,
                    lat: coords.lat,
                    lng: coords.lng,
                    accuracy,
                    speed,
                    battery,
                    is_charging: isCharging,
                    low_power_mode: lowPowerMode,
                    heading,
                    updated_at: nowIso,
                    ...dwellPayload,
                },
            };
            await Promise.allSettled([
                supabase.channel('family-live-telemetry').send(broadcastPayload),
                supabase.channel('family-broadcast').send(broadcastPayload),
            ]);
        } catch { }

        // Determine if DB write is needed (moved >= 3m, >= 5s since last DB sync, or battery % / charging changed)
        const lastSync = lastDbSyncRef.current;
        const distMoved = lastSync.time > 0 ? calculateDistanceMeters(lastSync.lat, lastSync.lng, coords.lat, coords.lng) : 999;
        const batPct = Math.round(battery * 100);
        const batChanged = Math.round(lastSync.bat * 100) !== batPct || lastSync.charging !== isCharging;
        const timeElapsed = nowMs - lastSync.time >= 5000;

        if (!forceDbSync && !batChanged && !timeElapsed && distMoved < 3) {
            return;
        }

        lastDbSyncRef.current = {
            time: nowMs,
            lat: coords.lat,
            lng: coords.lng,
            bat: battery,
            charging: isCharging,
        };

        // 2. Upsert to tracker table with graceful column fallback (handles schema variations)
        try {
            const basePayload: any = {
                user_id: user.id,
                lat: coords.lat,
                lng: coords.lng,
                accuracy,
                speed,
                battery,
                updated_at: nowIso,
            };
            const powerPayload = {
                is_charging: isCharging,
                low_power_mode: lowPowerMode,
            };

            // Tier 1: Full payload (heading + power + dwell)
            let res = await supabase.from('tracker').upsert({
                ...basePayload,
                heading,
                ...powerPayload,
                ...dwellPayload,
            }, { onConflict: 'user_id' });

            // Tier 2: Base + dwell (in case heading/power columns differ)
            if (res.error) {
                res = await supabase.from('tracker').upsert({
                    ...basePayload,
                    ...dwellPayload,
                }, { onConflict: 'user_id' });
            }

            // Tier 3: Base payload without extra columns
            if (res.error) {
                res = await supabase.from('tracker').upsert({ ...basePayload, heading }, { onConflict: 'user_id' });
            }
            if (res.error) {
                res = await supabase.from('tracker').upsert({
                    user_id: user.id,
                    lat: coords.lat,
                    lng: coords.lng,
                    updated_at: nowIso,
                }, { onConflict: 'user_id' });
            }
            if (!res.error) {
                const intervalEndMs = Date.now();
                recordLocationUpdateInterval({
                    userId: user.id,
                    source: updateSource,
                    startTimestampMs: intervalStartMs,
                    endTimestampMs: intervalEndMs,
                    newUpdatedAtIso: nowIso,
                    lat: coords.lat,
                    lng: coords.lng,
                    accuracy,
                    speed,
                }).catch(() => { });
            }
        } catch { }

        // 3. Keep users table updated for profile/last-active sync
        try {
            await supabase.from('users').update({
                lat: coords.lat,
                lng: coords.lng,
                updated_at: nowIso,
            }).eq('id', user.id);
        } catch { }

        // 4. Record to location_history with fallback
        try {
            const hRes = await supabase.from('location_history').insert({
                user_id: user.id,
                lat: coords.lat,
                lng: coords.lng,
                speed,
                accuracy,
                battery,
                captured_at: nowIso,
            });
            if (hRes.error) {
                await supabase.from('location_history').insert({
                    user_id: user.id,
                    lat: coords.lat,
                    lng: coords.lng,
                    captured_at: nowIso,
                });
            }
        } catch { }
    };

    // Active sharing heartbeat: even when stationary, refresh our timestamp, battery, charging & low-power state every 20s
    useEffect(() => {
        if (!user?.id || !myLocation) return;

        const heartbeat = setInterval(async () => {
            let freshBattery = userBatteryRef.current;
            let freshCharging = userChargingRef.current;
            let freshLowPower = userLowPowerRef.current;

            try {
                const power = await getDevicePowerState();
                if (power) {
                    freshBattery = power.level;
                    userBatteryRef.current = freshBattery;
                    setUserBattery(freshBattery);
                    const stable = stabilizeOwnPowerState(
                        Boolean(power.isCharging),
                        Boolean(power.lowPowerMode)
                    );
                    freshCharging = stable.isCharging;
                    freshLowPower = stable.lowPowerMode;
                } else {
                    const bLevel = await getDeviceBatteryLevel();
                    if (bLevel !== null && bLevel >= 0) {
                        freshBattery = bLevel;
                        userBatteryRef.current = bLevel;
                        setUserBattery(bLevel);
                    }
                }
            } catch { }

            if (user?.id) {
                await evaluateOwnActivityAndNotify({
                    userId: user.id,
                    senderName: userProfile?.name || user?.user_metadata?.name,
                    lat: myLocation.lat,
                    lng: myLocation.lng,
                    speedMs: userSpeed,
                    accuracyM: userAccuracy,
                }).catch(() => { });
                const ownState = await getOwnActiveDwellState(user.id).catch(() => null);
                if (ownState?.arrivedAtMs) {
                    setOwnServerDwell((prev) =>
                        prev && prev.placeId === ownState.placeId && prev.arrivedAtMs <= ownState.arrivedAtMs
                            ? prev
                            : { placeId: ownState.placeId, arrivedAtMs: ownState.arrivedAtMs }
                    );
                }
            }

            await syncLocationToSupabaseAndFamily(
                myLocation,
                userSpeed,
                userAccuracy,
                freshBattery,
                userHeadingRef.current,
                freshCharging,
                freshLowPower,
                false,
                'heartbeat_20s'
            );
        }, 20000);

        return () => clearInterval(heartbeat);
    }, [user?.id, myLocation?.lat, myLocation?.lng, userAccuracy, userSpeed]);

    const flushQueuedLocations = async () => {
        try {
            const queued = await getQueuedLocations();
            if (queued && queued.length > 0) {
                console.log(`[FamilyTracker] Syncing ${queued.length} offline GPS updates to Supabase...`);
                try {
                    await supabase.from('location_history').insert(queued);
                } catch { }
                await clearLocationQueue();
            }
        } catch (e) {
            console.warn('[FamilyTracker] Flush queued error:', e);
        }
    };

    useEffect(() => {
        // Query initial connection state on mount
        NetInfo.fetch().then((state) => {
            const online = Boolean(state.isConnected);
            isLocalOnlineRef.current = online;
            setIsLocalOnline(online);
            wasOnlineRef.current = online;
        });

        const unsubscribe = NetInfo.addEventListener(async (state) => {
            const currentlyOnline = Boolean(state.isConnected);
            isLocalOnlineRef.current = currentlyOnline;
            setIsLocalOnline(currentlyOnline);

            // User was online, and SUDDENLY went offline!
            if (wasOnlineRef.current && !currentlyOnline) {
                console.log('[FamilyTracker] Suddenly went offline. Reloading cached data & keeping offline GPS tracking active.');
                showToast({
                    message: '📡 Network lost — switched to offline mode. Local GPS tracking remains active.',
                    type: 'warning',
                });

                // Immediately reload the latest cached info
                try {
                    const cachedStr = await AsyncStorage.getItem('@abucay_cached_family_members');
                    if (cachedStr) {
                        const parsed = JSON.parse(cachedStr);
                        if (Array.isArray(parsed) && parsed.length > 0) {
                            setFamilyLocations(parsed);
                        }
                    }
                    const lastTime = await getLastFetchTimestamp();
                    if (lastTime) setLastFetchTimestamp(lastTime);
                } catch (e) { }
            }

            // User was offline, and came BACK online!
            if (!wasOnlineRef.current && currentlyOnline) {
                console.log('[FamilyTracker] Reconnected to internet. Syncing live data...');
                showToast({
                    message: '📶 Connection restored. Syncing live locations...',
                    type: 'success',
                });
                flushPendingActivityQueue(user?.id).catch(() => { });
                fetchFamilyLocations({ notifyCatchup: true });
                flushQueuedLocations();
            }

            wasOnlineRef.current = currentlyOnline;
        });

        return () => unsubscribe();
    }, []);

    const selectedMember = React.useMemo(() => {
        if (selectedMemberId === user?.id) {
            return {
                id: user?.id,
                name: userProfile?.name || 'You',
                avatar_url: userProfile?.avatar_url,
                lat: myLocation?.lat,
                lng: myLocation?.lng,
                updated_at: new Date().toISOString(),
                phone: userProfile?.phone,
                relationship: 'You',
            };
        }
        return familyLocations.find((m) => m.id === selectedMemberId || m.member_user_id === selectedMemberId);
    }, [selectedMemberId, user?.id, userProfile, familyLocations, myLocation]);

    const selectedMemberStatus = React.useMemo(() => {
        if (!selectedMember) return null;
        const isSelf = selectedMember.id === user?.id;
        const raw = getTrackingStatus(selectedMember.updated_at, true);
        const active = isSelf ? isLocalOnline : isMemberActiveNow(selectedMember);
        return { ...raw, isActive: active, color: active ? '#22C55E' : '#94A3B8' };
    }, [selectedMember, user?.id, isLocalOnline, isMemberActiveNow, homeNowTick]);

    const activeCount = React.useMemo(() => {
        const activeFamily = familyLocations.filter((m) => isMemberActiveNow(m)).length;
        return activeFamily + (myLocation ? 1 : 0);
    }, [familyLocations, isMemberActiveNow, myLocation, homeNowTick]);

    const refreshFamilyHomes = React.useCallback(async (peersOverride?: FamilyMember[]) => {
        if (!user?.id) return;
        const sourcePeers = peersOverride ?? familyLocations;
        const peerList = sourcePeers.map((m, idx) => ({
            memberUserId: m.member_user_id,
            name: m.name,
            color: ['#0D9488', '#7C3AED', '#EA580C', '#0284C7', '#D97706'][idx % 5],
        }));
        const homes = await fetchFamilyHomes(
            user.id,
            userProfile?.name || user?.user_metadata?.name || 'You',
            peerList
        );
        setFamilyHomes(homes);
        if (peersOverride || familyLoaded) {
            setHomesLoaded(true);
        }
    }, [user?.id, userProfile?.name, familyLocations, familyLoaded]);

    useEffect(() => {
        refreshFamilyHomes();
    }, [refreshFamilyHomes]);

    useEffect(() => {
        const sub = DeviceEventEmitter.addListener(HOME_UPDATED_EVENT, () => {
            refreshFamilyHomes();
        });
        return () => sub.remove();
    }, [refreshFamilyHomes]);

    const refreshSavedPlaces = useCallback(async () => {
        if (!user?.id) {
            setSavedPlaces([]);
            setPlacesLoaded(true);
            return;
        }
        const peerIds = familyLocations
            .map((m) => m.member_user_id)
            .filter((id): id is string => Boolean(id && id !== user.id));
        const places = await getAllCirclePlaces(user.id, peerIds);
        setSavedPlaces(places);
        setPlacesLoaded(true);
    }, [user?.id, familyLocations]);

    useEffect(() => {
        refreshSavedPlaces();
        getMemberActivityMap().then(setMemberActivityMap).catch(() => { });
        const placeSub = DeviceEventEmitter.addListener(PLACES_UPDATED_EVENT, () => {
            refreshSavedPlaces();
        });
        const ownActSub = DeviceEventEmitter.addListener(OWN_ACTIVITY_UPDATED_EVENT, (snap: MemberActivitySnapshot) => {
            if (!snap?.userId) return;
            setMemberActivityMap((prev) => ({ ...prev, [snap.userId]: snap }));
            if (snap.userId !== user?.id && snap.kind === 'place') {
                showMapPlacePopup(snap);
            }
        });
        const peerActSub = DeviceEventEmitter.addListener(FAMILY_MEMBER_ACTIVITY_EVENT, async (payload: any) => {
            const nextMap = await recordIncomingMemberActivity(payload).catch(() => null);
            if (nextMap) {
                setMemberActivityMap(nextMap);
                const snap = payload?.user_id ? nextMap[payload.user_id] : null;
                if (snap && snap.userId !== user?.id && snap.kind === 'place') {
                    showMapPlacePopup(snap);
                    // System notification is handled by startGlobalFamilyActivityMonitor in App.tsx
                }
            }
        });
        return () => {
            placeSub.remove();
            ownActSub.remove();
            peerActSub.remove();
        };
    }, [refreshSavedPlaces, showMapPlacePopup, user?.id]);

    useEffect(() => {
        if (!mapPickDraft || !mapCenterCoords) return;
        let cancelled = false;
        setIsResolvingPickAddress(true);
        reverseGeocodeCoordinates(mapCenterCoords.latitude, mapCenterCoords.longitude)
            .then((addr) => {
                if (!cancelled) {
                    setMapPickAddress(addr);
                }
            })
            .catch(() => { })
            .finally(() => {
                if (!cancelled) setIsResolvingPickAddress(false);
            });
        return () => {
            cancelled = true;
        };
    }, [mapPickDraft, mapCenterCoords?.latitude, mapCenterCoords?.longitude]);

    const syncOwnActiveSOSOnTracker = useCallback(async (promptIfActive: boolean) => {
        if (!user?.id) {
            setOwnActiveSOS(null);
            setShowOwnSOSSafeModal(false);
            return;
        }
        const status = await getOwnActiveSOSStatus(user.id);
        setOwnActiveSOS(status);
        if (status) {
            setIsMarkedSafe(false);
            setActiveSOSAlerts((prev) => {
                if (prev.some((a) => a.userId === user.id)) return prev;
                return [
                    {
                        id: user.id,
                        userId: user.id,
                        name: userProfile?.name || 'You',
                        phone: userProfile?.phone || null,
                        avatarUrl: userProfile?.avatar_url || null,
                        lat: status.lat || myLocationRef.current?.lat || 0,
                        lng: status.lng || myLocationRef.current?.lng || 0,
                        battery: userBatteryRef.current,
                        triggeredAt: status.triggeredAt || new Date().toISOString(),
                        relationship: 'You',
                    },
                    ...prev,
                ];
            });
            if (promptIfActive && !ownSOSDismissedVisitRef.current && !deferOwnSOSModalForAlertRef.current) {
                setShowOwnSOSSafeModal(true);
            }
        } else {
            setShowOwnSOSSafeModal(false);
            setActiveSOSAlerts((prev) => prev.filter((a) => a.userId !== user.id));
        }
    }, [user?.id, userProfile?.name, userProfile?.phone, userProfile?.avatar_url]);

    useFocusEffect(
        useCallback(() => {
            ownSOSDismissedVisitRef.current = false;
            syncOwnActiveSOSOnTracker(true);
            if (user?.id) {
                fetchFamilyLocations();
            }
        }, [syncOwnActiveSOSOnTracker, user?.id])
    );

    useEffect(() => {
        const targetUserId = route.params?.focusUserId;
        if (!targetUserId || lastFocusedParamRef.current === targetUserId) return;
        const target = familyLocations.find(
            (m) => m.member_user_id === targetUserId || m.id === targetUserId
        );
        if (target && target.lat != null && target.lng != null) {
            lastFocusedParamRef.current = targetUserId;
            focusOnMember(target.lat, target.lng, target.id, target.name, target.updated_at);
        }
    }, [route.params?.focusUserId, familyLocations]);

    useEffect(() => {
        if (!user?.id) return;
        const sub = DeviceEventEmitter.addListener('onOwnSOSChanged', (evt: any) => {
            if (evt?.userId && evt.userId !== user.id) return;
            if (evt?.active) {
                ownSOSDismissedVisitRef.current = false;
                setIsMarkedSafe(false);
                const status = evt.status || {
                    active: true,
                    source: 'manual',
                    triggeredAt: new Date().toISOString(),
                    lat: myLocationRef.current?.lat || 0,
                    lng: myLocationRef.current?.lng || 0,
                };
                setOwnActiveSOS(status);
                setActiveSOSAlerts((prev) => {
                    if (prev.some((a) => a.userId === user.id)) return prev;
                    return [
                        {
                            id: user.id,
                            userId: user.id,
                            name: userProfile?.name || 'You',
                            phone: userProfile?.phone || null,
                            avatarUrl: userProfile?.avatar_url || null,
                            lat: status.lat || myLocationRef.current?.lat || 0,
                            lng: status.lng || myLocationRef.current?.lng || 0,
                            battery: userBatteryRef.current,
                            triggeredAt: status.triggeredAt,
                            relationship: 'You',
                        },
                        ...prev,
                    ];
                });
                if (!deferOwnSOSModalForAlertRef.current) {
                    setShowOwnSOSSafeModal(true);
                }
            } else {
                setOwnActiveSOS(null);
                setShowOwnSOSSafeModal(false);
                setActiveSOSAlerts((prev) => prev.filter((a) => a.userId !== user.id));
                setDismissedSOSIds((prev) => prev.filter((id) => id !== user.id));
            }
        });
        return () => sub.remove();
    }, [user?.id, userProfile?.name, userProfile?.phone, userProfile?.avatar_url]);

    const handleConfirmSafeFromTracker = async () => {
        if (isResolvingOwnSOS || !user?.id) return;
        setIsResolvingOwnSOS(true);
        try {
            await resolveOwnActiveSOS({
                userId: user.id,
                senderName: userProfile?.name || user?.user_metadata?.name,
                lat: myLocation?.lat,
                lng: myLocation?.lng,
            });
            setOwnActiveSOS(null);
            setShowOwnSOSSafeModal(false);
            setIsMarkedSafe(true);
            setActiveSOSAlerts((prev) => prev.filter((a) => a.userId !== user.id));
            setDismissedSOSIds((prev) => prev.filter((id) => id !== user.id));
            showToast({
                message: '✅ Marked Safe! Danger zone & SOS alert cleared for your family.',
                type: 'success',
            });
        } finally {
            setIsResolvingOwnSOS(false);
        }
    };

    const handleKeepSOSActiveFromTracker = () => {
        ownSOSDismissedVisitRef.current = true;
        setShowOwnSOSSafeModal(false);
    };

    useEffect(() => {
        if (!user?.id) return;

        // 1. Immediately load last known user location so map renders instantly offline
        getLastKnownLocation().then((cachedLoc) => {
            if (cachedLoc?.lat && cachedLoc?.lng) {
                myLocationRef.current = cachedLoc;
                setMyLocation(cachedLoc);
                setLoading(false);
            }
        });

        // 2. Immediately load background-cached family members so circle appears with 0ms delay
        AsyncStorage.getItem('@abucay_cached_family_members').then((cached) => {
            if (cached) {
                try {
                    const parsed = JSON.parse(cached);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        setFamilyLocations(parsed);
                        setFamilyLoaded(true);
                        setLoading(false);
                    }
                } catch { }
            }
        });

        // 3. Immediately load last fetch timestamp + pre-hydrate dwell timers from disk so cold launch never flashes <1m
        getLastFetchTimestamp().then((ts) => {
            if (ts) setLastFetchTimestamp(ts);
        });
        AsyncStorage.getItem('@abucay_home_dwell_v1')
            .then((raw) => {
                if (!raw) return;
                const parsed = JSON.parse(raw);
                if (!parsed || typeof parsed !== 'object') return;
                const hydrated: Record<string, number> = {};
                for (const [k, entry] of Object.entries<any>(parsed)) {
                    if (typeof entry?.arrivedAtMs === 'number' && Number.isFinite(entry.arrivedAtMs)) {
                        hydrated[k] = entry.arrivedAtMs;
                    }
                }
                if (Object.keys(hydrated).length > 0) {
                    setHomeDwellMap((prev) => (Object.keys(prev).length > 0 ? prev : hydrated));
                }
            })
            .catch(() => { });
        AsyncStorage.getItem('@abucay_place_dwell_map_v1')
            .then((raw) => {
                if (!raw) return;
                const parsed = JSON.parse(raw);
                if (parsed && typeof parsed === 'object' && Object.keys(parsed).length > 0) {
                    setPlaceDwellMap((prev) => (Object.keys(prev).length > 0 ? prev : parsed));
                }
            })
            .catch(() => { });
        getOwnActiveDwellState(user.id)
            .then((ownState) => {
                if (ownState?.arrivedAtMs) {
                    setOwnServerDwell((prev) =>
                        prev && prev.arrivedAtMs <= ownState.arrivedAtMs
                            ? prev
                            : { placeId: ownState.placeId, arrivedAtMs: ownState.arrivedAtMs }
                    );
                }
            })
            .catch(() => { });

        let locationSub: any = null;

        const startTracking = async () => {
            try {
                const { data } = await supabase
                    .from('tracker')
                    .select('dwell_place_id, dwell_place_label, dwell_category, dwell_arrived_at')
                    .eq('user_id', user.id)
                    .single();
                if (data?.dwell_place_id && data?.dwell_arrived_at) {
                    const parsedMs = Date.parse(data.dwell_arrived_at);
                    if (Number.isFinite(parsedMs) && parsedMs <= Date.now()) {
                        setOwnServerDwell((prev) =>
                            prev && prev.placeId === data.dwell_place_id && prev.arrivedAtMs <= parsedMs
                                ? prev
                                : { placeId: data.dwell_place_id, arrivedAtMs: parsedMs }
                        );
                    }
                    await restoreOwnDwellFromServer(user.id, {
                        placeId: data.dwell_place_id,
                        label: data.dwell_place_label,
                        category: data.dwell_category,
                        arrivedAtIso: data.dwell_arrived_at,
                    });
                } else {
                    const { data: evRows } = await supabase
                        .from('place_events')
                        .select('place_id, place_label, place_category, event_type, occurred_at')
                        .eq('user_id', user.id)
                        .order('occurred_at', { ascending: false })
                        .limit(5);
                    const latestEv = Array.isArray(evRows) ? evRows[0] : null;
                    if (latestEv?.event_type === 'arrived' && latestEv?.occurred_at) {
                        const evMs = Date.parse(latestEv.occurred_at);
                        if (Number.isFinite(evMs) && evMs <= Date.now()) {
                            setOwnServerDwell((prev) =>
                                prev && prev.placeId === latestEv.place_id && prev.arrivedAtMs <= evMs
                                    ? prev
                                    : { placeId: latestEv.place_id, arrivedAtMs: evMs }
                            );
                            await restoreOwnDwellFromServer(user.id, {
                                placeId: latestEv.place_id,
                                label: latestEv.place_label,
                                category: latestEv.place_category as any,
                                arrivedAtIso: latestEv.occurred_at,
                            });
                        }
                    }
                }
            } catch { }
            locationSub = await requestAndTrack();
            // Start persistent background tracking with Foreground Service notification
            await startBackgroundLocationTracking(user.id);
        };

        startTracking();
        fetchFamilyLocations();

        // Initialize background tracking engine and check OEM battery optimization
        let bgLocationSub: any = null;
        try {
            LocationTrackingService.init(user.id);
            checkBatteryOptimizations();

            const bgGeo = getBackgroundGeolocation();
            if (bgGeo && typeof bgGeo.onLocation === 'function') {
                bgLocationSub = bgGeo.onLocation((location: any) => {
                    const { latitude, longitude, accuracy = 10, speed = 0, heading = null } = location.coords;
                    const batteryLevel = location.battery?.level ?? 1;

                    const accepted = ingestFilteredSelfLocation(
                        latitude,
                        longitude,
                        accuracy,
                        speed,
                        heading,
                        location.timestamp ? Date.parse(location.timestamp) : Date.now()
                    );
                    if (!accepted) return;

                    setUserBattery(Math.abs(batteryLevel));
                    setUserRouteHistory((prev) => [
                        ...prev.slice(-100),
                        [accepted.coords.lng, accepted.coords.lat],
                    ]);
                });
            }
        } catch (e) {
            console.log('[LocationTrackingService] Initialized in fallback mode:', e);
        }

        // Subscribe to real-time updates from others (instant in-memory patch from payload.new)
        const trackerSub = supabase
            .channel(`tracker-updates-${user.id}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'tracker' }, (payload) => {
                const row = payload.new as any;
                if (row && row.user_id && row.user_id !== user.id) {
                    let computedHeading = row.heading;
                    if (computedHeading == null && row.lat && row.lng) {
                        const prev = prevCoordsRef.current[row.user_id];
                        if (prev) {
                            const dist = calculateDistanceMeters(prev.lat, prev.lng, row.lat, row.lng);
                            if (dist > 1.5) {
                                computedHeading = Math.round(calculateBearing(prev.lat, prev.lng, row.lat, row.lng));
                            }
                        }
                        prevCoordsRef.current[row.user_id] = { lat: row.lat, lng: row.lng };
                    }
                    setFamilyLocations((prev) => {
                        const matched = prev.some((m) => m.member_user_id === row.user_id);
                        if (!matched) {
                            fetchFamilyLocations();
                            return prev;
                        }
                        return prev.map((m) => {
                            if (m.member_user_id === row.user_id) {
                                const livePower = livePeerPowerRef.current[row.user_id];
                                const hasFreshBroadcast = livePower && Date.now() - livePower.receivedAtMs < 25_000;
                                const nextIsCharging =
                                    typeof row.is_charging === 'boolean'
                                        ? row.is_charging || Boolean(hasFreshBroadcast && livePower.isCharging)
                                        : hasFreshBroadcast
                                            ? livePower.isCharging
                                            : m.is_charging;
                                const nextLowPower =
                                    typeof row.low_power_mode === 'boolean'
                                        ? row.low_power_mode
                                        : hasFreshBroadcast
                                            ? livePower.lowPowerMode
                                            : m.low_power_mode;
                                const incomingTs = row.updated_at ? Date.parse(row.updated_at) : 0;
                                const currentTs = m.updated_at ? Date.parse(m.updated_at) : 0;
                                const isNewerFix = !currentTs || !incomingTs || incomingTs >= currentTs;

                                return {
                                    ...m,
                                    lat: isNewerFix ? (row.lat ?? m.lat) : m.lat,
                                    lng: isNewerFix ? (row.lng ?? m.lng) : m.lng,
                                    accuracy: isNewerFix ? (row.accuracy ?? m.accuracy) : m.accuracy,
                                    speed: isNewerFix ? (row.speed ?? m.speed) : m.speed,
                                    battery: row.battery !== undefined ? row.battery : m.battery,
                                    is_charging: nextIsCharging,
                                    low_power_mode: nextLowPower,
                                    heading: isNewerFix && computedHeading !== undefined ? computedHeading : m.heading,
                                    updated_at: isNewerFix ? (row.updated_at || new Date().toISOString()) : m.updated_at,
                                    dwell_place_id:
                                        row.dwell_place_id != null
                                            ? row.dwell_place_id
                                            : row.dwell_place_id === null && row.dwell_arrived_at === null
                                                ? null
                                                : (m as any).dwell_place_id,
                                    dwell_place_label:
                                        row.dwell_place_label != null
                                            ? row.dwell_place_label
                                            : row.dwell_place_id === null && row.dwell_arrived_at === null
                                                ? null
                                                : (m as any).dwell_place_label,
                                    dwell_category:
                                        row.dwell_category != null
                                            ? row.dwell_category
                                            : row.dwell_place_id === null && row.dwell_arrived_at === null
                                                ? null
                                                : (m as any).dwell_category,
                                    dwell_arrived_at:
                                        row.dwell_arrived_at != null
                                            ? row.dwell_arrived_at
                                            : row.dwell_place_id === null && row.dwell_arrived_at === null
                                                ? null
                                                : (m as any).dwell_arrived_at,
                                };
                            }
                            return m;
                        });
                    });
                } else {
                    fetchFamilyLocations();
                }
            })
            .subscribe();

        const familySub = supabase
            .channel(`family-updates-${user.id}`)
            .on('postgres_changes', {
                event: '*',
                schema: 'public',
                table: 'family_members',
                filter: `user_id=eq.${user.id}`
            }, () => {
                fetchFamilyLocations();
            })
            .subscribe();

        // Users table listener for profile name/phone/avatar updates
        const usersSub = supabase
            .channel(`family-tracker-users-${user.id}`)
            .on('postgres_changes', {
                event: 'UPDATE',
                schema: 'public',
                table: 'users',
            }, () => {
                fetchFamilyLocations();
            })
            .subscribe();

        // Live broadcast listener for instant peer-to-peer coordinates, battery, heading & accuracy
        const broadcastSub = supabase
            .channel('family-broadcast')
            .on('broadcast', { event: 'location_update' }, ({ payload }) => {
                if (!payload || payload.user_id === user.id) return;

                const broadcastUpdatedAt = payload.updated_at || new Date().toISOString();
                const prevLiveTs = livePeerTimestampRef.current[payload.user_id];
                if (!prevLiveTs || Date.parse(broadcastUpdatedAt) >= Date.parse(prevLiveTs)) {
                    livePeerTimestampRef.current[payload.user_id] = broadcastUpdatedAt;
                }

                if (typeof payload.is_charging === 'boolean') {
                    livePeerPowerRef.current[payload.user_id] = {
                        isCharging: payload.is_charging,
                        lowPowerMode: Boolean(payload.low_power_mode),
                        receivedAtMs: Date.now(),
                    };
                }

                let memberHeading = payload.heading;
                if (memberHeading == null && payload.lat && payload.lng) {
                    const prev = prevCoordsRef.current[payload.user_id];
                    if (prev) {
                        const dist = calculateDistanceMeters(prev.lat, prev.lng, payload.lat, payload.lng);
                        if (dist > 1.5) {
                            memberHeading = Math.round(calculateBearing(prev.lat, prev.lng, payload.lat, payload.lng));
                        }
                    }
                    prevCoordsRef.current[payload.user_id] = { lat: payload.lat, lng: payload.lng };
                }

                setFamilyLocations((prev) =>
                    prev.map((m) => {
                        if (m.member_user_id === payload.user_id) {
                            return {
                                ...m,
                                lat: payload.lat ?? m.lat,
                                lng: payload.lng ?? m.lng,
                                accuracy: payload.accuracy ?? m.accuracy,
                                speed: payload.speed ?? m.speed,
                                battery: payload.battery !== undefined ? payload.battery : m.battery,
                                is_charging: payload.is_charging !== undefined ? payload.is_charging : m.is_charging,
                                low_power_mode: payload.low_power_mode !== undefined ? payload.low_power_mode : m.low_power_mode,
                                heading: memberHeading !== undefined ? memberHeading : m.heading,
                                updated_at: payload.updated_at || m.updated_at,
                                dwell_place_id:
                                    payload.dwell_place_id != null
                                        ? payload.dwell_place_id
                                        : payload.dwell_place_id === null && payload.dwell_arrived_at === null
                                            ? null
                                            : (m as any).dwell_place_id,
                                dwell_place_label:
                                    payload.dwell_place_label != null
                                        ? payload.dwell_place_label
                                        : payload.dwell_place_id === null && payload.dwell_arrived_at === null
                                            ? null
                                            : (m as any).dwell_place_label,
                                dwell_category:
                                    payload.dwell_category != null
                                        ? payload.dwell_category
                                        : payload.dwell_place_id === null && payload.dwell_arrived_at === null
                                            ? null
                                            : (m as any).dwell_category,
                                dwell_arrived_at:
                                    payload.dwell_arrived_at != null
                                        ? payload.dwell_arrived_at
                                        : payload.dwell_place_id === null && payload.dwell_arrived_at === null
                                            ? null
                                            : (m as any).dwell_arrived_at,
                            };
                        }
                        return m;
                    })
                );
            })
            .on('broadcast', { event: 'profile_updated' }, ({ payload }) => {
                if (!payload || !payload.user_id) return;
                fetchFamilyLocations();
            })
            .on('broadcast', { event: 'home_updated' }, async ({ payload }) => {
                if (!payload || !payload.userId) return;
                if (payload.userId !== user.id) {
                    await cachePeerFamilyHome(user.id, payload as UserHome);
                }
                refreshFamilyHomes();
            })
            .on('broadcast', { event: 'places_updated' }, async ({ payload }) => {
                if (!payload || !payload.user_id || payload.user_id === user.id) return;
                if (Array.isArray(payload.places)) {
                    await cachePeerSavedPlaces(user.id, payload.user_id, payload.places);
                    refreshSavedPlaces();
                }
            })
            .on('broadcast', { event: 'checkin_reply' }, ({ payload }) => {
                if (!payload || !payload.from_user_id) return;
                fetchFamilyLocations();
            })
            .on('broadcast', { event: 'sos_alert' }, ({ payload }) => {
                if (!payload || !payload.from_user_id) return;
                console.log('[FamilyTracker] Received live SOS broadcast:', payload);

                // Urgent tactile vibration sequence
                try {
                    Vibration.vibrate([0, 500, 200, 500, 200, 500]);
                } catch { }

                const matchedSender = familyLocations.find(
                    (m) => m.member_user_id === payload.from_user_id || m.id === payload.from_user_id
                );
                const rawFromName = typeof payload.from_name === 'string' ? payload.from_name.trim() : '';
                const isGenericName = !rawFromName || /^(a )?family (member|circle)$/i.test(rawFromName);
                const resolvedSenderName = !isGenericName
                    ? rawFromName
                    : (matchedSender?.name || 'Family Member');

                const incomingAlert: ActiveSOSDanger = {
                    id: payload.from_user_id,
                    userId: payload.from_user_id,
                    name: resolvedSenderName,
                    phone: payload.from_phone || matchedSender?.phone || null,
                    avatarUrl: payload.from_avatar || matchedSender?.avatar_url || null,
                    lat: payload.lat,
                    lng: payload.lng,
                    battery: payload.battery !== undefined ? payload.battery : null,
                    triggeredAt: payload.triggered_at || new Date().toISOString(),
                };

                setActiveSOSAlerts((prev) => {
                    const withoutCurrent = prev.filter((a) => a.userId !== payload.from_user_id);
                    return [incomingAlert, ...withoutCurrent];
                });

                // Clear dismissal if a fresh SOS is triggered
                setDismissedSOSIds((prev) => prev.filter((id) => id !== payload.from_user_id));

                if (payload.lat && payload.lng) {
                    setFamilyLocations((prev) =>
                        prev.map((m) => {
                            if ((m.member_user_id && m.member_user_id === payload.from_user_id) || m.id === payload.from_user_id) {
                                return {
                                    ...m,
                                    lat: payload.lat,
                                    lng: payload.lng,
                                    battery: payload.battery !== undefined ? payload.battery : m.battery,
                                    updated_at: new Date().toISOString(),
                                };
                            }
                            return m;
                        })
                    );

                    // Smoothly focus map camera on the family member in distress
                    mapRef.current?.focusOnCoordinates(payload.lat, payload.lng, payload.from_user_id);
                }

                showToast({
                    message: `🚨 ${resolvedSenderName} sent an SOS alert!`,
                    type: 'error',
                });
            })
            .on('broadcast', { event: 'sos_resolved' }, ({ payload }) => {
                if (!payload?.user_id) return;
                setActiveSOSAlerts((prev) => prev.filter((a) => a.userId !== payload.user_id));
                setDismissedSOSIds((prev) => prev.filter((id) => id !== payload.user_id));
                if (payload.user_id === user.id) {
                    setOwnActiveSOS(null);
                    setShowOwnSOSSafeModal(false);
                } else if (payload.sender_name) {
                    showToast({
                        message: `✅ ${payload.sender_name} confirmed they are safe & okay.`,
                        type: 'success',
                    });
                }
            })
            .on('broadcast', { event: 'member_paired' }, ({ payload }) => {
                if (!payload) return;
                if (payload.target_user_id === user.id || payload.paired_by_user_id === user.id) {
                    fetchFamilyLocations();
                }
            })
            .subscribe();

        // Live database listener for active SOS events in sos_events table
        const sosTableSub = supabase
            .channel(`tracker-sos-events-${user.id}`)
            .on('postgres_changes', {
                event: 'INSERT',
                schema: 'public',
                table: 'sos_events',
            }, async (payload) => {
                const newEvt = payload.new as any;
                if (!newEvt || newEvt.status !== 'active') return;
                fetchFamilyLocations();
            })
            .on('postgres_changes', {
                event: 'UPDATE',
                schema: 'public',
                table: 'sos_events',
            }, async (payload) => {
                const updated = payload.new as any;
                if (!updated) return;
                if (updated.status && updated.status !== 'active') {
                    if (updated.user_id) {
                        setActiveSOSAlerts((prev) => prev.filter((a) => a.userId !== updated.user_id));
                        if (updated.user_id === user.id) {
                            setOwnActiveSOS(null);
                            setShowOwnSOSSafeModal(false);
                        }
                    } else {
                        fetchFamilyLocations();
                    }
                }
            })
            .subscribe();

        return () => {
            if (locationSub) locationSub.remove();
            if (headingSubRef.current) {
                headingSubRef.current.remove();
            }
            if (bgLocationSub && typeof bgLocationSub.remove === 'function') {
                bgLocationSub.remove();
            }
            supabase.removeChannel(trackerSub);
            supabase.removeChannel(familySub);
            supabase.removeChannel(usersSub);
            supabase.removeChannel(sosTableSub);
            // Notice: We deliberately do NOT remove 'family-broadcast' here so App.tsx's global emergency listeners stay active
        };
    }, [user?.id]);

    const requestAndTrack = async () => {
        const { status } = await Location.requestForegroundPermissionsAsync();
        if (status !== 'granted') {
            showAlert({
                title: 'Permission Denied',
                message: 'Location permission is required for the Family Tracker.',
                type: 'error'
            });
            setLoading(false);
            return;
        }

        // Request Android High Accuracy provider if available
        if (Platform.OS === 'android') {
            try {
                const isEnabled = await Location.hasServicesEnabledAsync();
                if (!isEnabled) {
                    await Location.enableNetworkProviderAsync();
                }
            } catch (e) {
                console.warn('[Location] Network provider check warning:', e);
            }
        }

        // Initial position with High Precision GPS
        try {
            const loc = await Location.getCurrentPositionAsync({
                accuracy: Location.Accuracy.High,
            });
            const coords = { lat: loc.coords.latitude, lng: loc.coords.longitude };
            const curAcc = Math.round(loc.coords.accuracy ?? 5);
            const curSpeed = Math.max(0, loc.coords.speed ?? 0);

            myLocationRef.current = coords;
            userSpeedRef.current = curSpeed;
            userAccuracyRef.current = curAcc;

            setMyLocation(coords);
            setUserAccuracy(curAcc);
            setUserSpeed(curSpeed);
            setLoading(false);
            saveLastKnownLocation(coords);
            mapRef.current?.animateToRegion?.({
                latitude: coords.lat, longitude: coords.lng, latitudeDelta: 0.02, longitudeDelta: 0.02,
            });

            // Evaluate own place arrival BEFORE initial tracker sync so dwell_arrived_at is preserved
            if (user?.id) {
                await evaluateOwnActivityAndNotify({
                    userId: user.id,
                    senderName: userProfile?.name || user?.user_metadata?.name,
                    lat: coords.lat,
                    lng: coords.lng,
                    speedMs: curSpeed,
                    accuracyM: curAcc,
                }).catch(() => { });
                const ownState = await getOwnActiveDwellState(user.id).catch(() => null);
                if (ownState?.arrivedAtMs) {
                    setOwnServerDwell((prev) =>
                        prev && prev.placeId === ownState.placeId && prev.arrivedAtMs <= ownState.arrivedAtMs
                            ? prev
                            : { placeId: ownState.placeId, arrivedAtMs: ownState.arrivedAtMs }
                    );
                }
            }

            // Sync or buffer coordinates
            await syncLocationToSupabaseAndFamily(
                coords,
                curSpeed,
                curAcc,
                userBatteryRef.current,
                userHeadingRef.current,
                userChargingRef.current,
                userLowPowerRef.current,
                true,
                'initial_fix'
            );
        } catch (posErr) {
            console.warn('[Location] Initial position query offline or waiting for satellite lock:', posErr);
            setLoading(false);
        }

        // Live orientation/compass tracking for the facing indicator
        try {
            headingSubRef.current = await Location.watchHeadingAsync((h) => {
                const heading = h.trueHeading >= 0 ? h.trueHeading : h.magHeading;
                if (typeof heading === 'number' && !isNaN(heading)) {
                    const rounded = Math.round(heading);
                    userHeadingRef.current = rounded;
                    setUserHeading(rounded);
                }
            });
        } catch (e) {
            console.warn('[FamilyTracker] Heading watch error:', e);
        }

        // Continuous real-time tracking (satellite GPS - every 2 seconds even when stationary or micro-moving)
        const subscription = await Location.watchPositionAsync(
            {
                accuracy: Location.Accuracy.High,
                distanceInterval: 3, // Ignore sub-3m stationary jitter at the OS level
                timeInterval: 3000,
            },
            async (newLocation) => {
                const accepted = ingestFilteredSelfLocation(
                    newLocation.coords.latitude,
                    newLocation.coords.longitude,
                    newLocation.coords.accuracy,
                    newLocation.coords.speed,
                    newLocation.coords.heading,
                    newLocation.timestamp || Date.now()
                );
                if (!accepted) return;

                const newCoords = accepted.coords;
                const curAcc = accepted.accuracy;
                const curSpeed = accepted.speed;

                setUserRouteHistory((prev) => [
                    ...prev.slice(-100),
                    [newCoords.lng, newCoords.lat],
                ]);

                // Query fresh device battery & charging state safely
                let curBat = userBatteryRef.current;
                let curCharging = userChargingRef.current;
                let curLowPower = userLowPowerRef.current;
                try {
                    const power = await getDevicePowerState();
                    if (power) {
                        curBat = power.level;
                        userBatteryRef.current = curBat;
                        setUserBattery(curBat);
                        const stable = stabilizeOwnPowerState(
                            Boolean(power.isCharging),
                            Boolean(power.lowPowerMode)
                        );
                        curCharging = stable.isCharging;
                        curLowPower = stable.lowPowerMode;
                    }
                } catch { }

                // Detect place arrival/departure (Home, School, Work, etc.) & walking/transportation transitions BEFORE syncing to tracker
                if (user?.id) {
                    await evaluateOwnActivityAndNotify({
                        userId: user.id,
                        senderName: userProfile?.name || user?.user_metadata?.name,
                        lat: newCoords.lat,
                        lng: newCoords.lng,
                        speedMs: curSpeed,
                        accuracyM: curAcc,
                    }).catch(() => { });
                    const ownState = await getOwnActiveDwellState(user.id).catch(() => null);
                    if (ownState?.arrivedAtMs) {
                        setOwnServerDwell((prev) =>
                            prev && prev.placeId === ownState.placeId && prev.arrivedAtMs <= ownState.arrivedAtMs
                                ? prev
                                : { placeId: ownState.placeId, arrivedAtMs: ownState.arrivedAtMs }
                        );
                    }
                }

                // Automatically sync coordinates, heading, and battery health to Supabase and live family circle
                await syncLocationToSupabaseAndFamily(
                    newCoords,
                    curSpeed,
                    curAcc,
                    curBat,
                    userHeadingRef.current,
                    curCharging,
                    curLowPower
                );

                // If in-map turn-by-turn navigation is active, track live route progression
                setNavigationRoute((currentRoute) => {
                    if (currentRoute) {
                        const distToDest = calculateDistanceMeters(
                            newCoords.lat,
                            newCoords.lng,
                            currentRoute.to.latitude,
                            currentRoute.to.longitude
                        );
                        setRemainingDistance(distToDest);

                        // Trigger arrival when within 30 meters
                        if (distToDest <= 30) {
                            Vibration.vibrate([0, 300, 150, 300, 150, 600]);
                            showToast({
                                message: `🎉 You have arrived at ${currentRoute.label}!`,
                                type: 'success',
                            });
                        }

                        // Auto-advance step if user approaches the next maneuver checkpoint
                        const steps = currentRoute.steps || [];
                        setCurrentNavStepIndex((prevIdx) => {
                            if (prevIdx < steps.length - 1) {
                                const nextStep = steps[prevIdx + 1];
                                if (nextStep && nextStep.location) {
                                    const distToNext = calculateDistanceMeters(
                                        newCoords.lat,
                                        newCoords.lng,
                                        nextStep.location.latitude,
                                        nextStep.location.longitude
                                    );
                                    if (distToNext < 25) {
                                        Vibration.vibrate(80);
                                        return prevIdx + 1;
                                    }
                                }
                            }
                            return prevIdx;
                        });
                    }
                    return currentRoute;
                });
            }
        );

        return subscription;
    };

    const shareLocation = async () => {
        if (!myLocation || !user) return;
        setSharing(true);
        try {
            let freshBat = userBattery;
            try {
                const b = await getDeviceBatteryLevel();
                if (b !== null && b >= 0) {
                    freshBat = b;
                    setUserBattery(b);
                }
            } catch { }

            await syncLocationToSupabaseAndFamily(
                myLocation,
                userSpeed,
                userAccuracy,
                freshBat,
                userHeadingRef.current
            );
        } catch (e) {
            console.warn('[FamilyTracker] Manual share error:', e);
        }
        setSharing(false);
        showToast({
            message: 'Location has been shared with family',
            type: 'success'
        });
    };

    const fetchFamilyLocations = async (options?: { notifyCatchup?: boolean }) => {
        if (!user) return;

        // Read cached members first so network errors or offline timeouts NEVER wipe members/locations
        let cachedMembers: any[] = [];
        try {
            const cachedStr = await AsyncStorage.getItem('@abucay_cached_family_members');
            if (cachedStr) {
                const parsed = JSON.parse(cachedStr);
                if (Array.isArray(parsed)) cachedMembers = parsed;
            }
        } catch { }

        try {
            const net = await NetInfo.fetch().catch(() => null);
            const currentlyOnline = net ? Boolean(net.isConnected) : isLocalOnlineRef.current;
            isLocalOnlineRef.current = currentlyOnline;
            if (!currentlyOnline) {
                setFamilyLocations((prev) => (prev.length > 0 ? prev : cachedMembers));
                const lastTime = await getLastFetchTimestamp();
                if (lastTime) setLastFetchTimestamp(lastTime);
                return;
            }

            // 1. Fetch direct family members (added by this user)
            const { data: directMembers, error: memError } = await supabase
                .from('family_members')
                .select('*, member:users!member_user_id(id, name, phone, avatar_url, lat, lng, updated_at)')
                .eq('user_id', user.id);

            if (memError) {
                console.warn('[FamilyTracker] Fetch direct members error (preserving cache):', memError);
                setFamilyLocations((prev) => (prev.length > 0 ? prev : cachedMembers));
                return;
            }

            let allRawMembers: any[] = (directMembers as any[]) || [];

            // 2. Fetch reciprocal family members (where current user was added by a family member)
            let revError: any = null;
            try {
                const { data: reverseMembers, error: rErr } = await supabase
                    .from('family_members')
                    .select('*, member:users!user_id(id, name, phone, avatar_url, lat, lng, updated_at)')
                    .eq('member_user_id', user.id);

                revError = rErr;
                if (!rErr && reverseMembers && reverseMembers.length > 0) {
                    reverseMembers.forEach((rm: any) => {
                        // The linked family contact is the creator of the row (user_id)
                        const exists = allRawMembers.some(
                            (m: any) => (m.member_user_id === rm.user_id) || (m.user_id === rm.user_id)
                        );
                        if (!exists) {
                            allRawMembers.push({
                                ...rm,
                                member_user_id: rm.user_id,
                                name: rm.member?.name || rm.name,
                                phone: rm.member?.phone || rm.phone,
                                avatar_url: rm.member?.avatar_url || rm.avatar_url,
                                relationship: rm.relationship || 'Family',
                            });
                        }
                    });
                }
            } catch (revErr) {
                revError = revErr;
            }

            if (revError) {
                console.warn('[FamilyTracker] Fetch reciprocal members error (preserving cache):', revError);
                setFamilyLocations((prev) => (prev.length > 0 ? prev : cachedMembers));
                return;
            }

            // Extract all target user IDs
            const memberUserIds = allRawMembers
                .map((m: any) => m.member_user_id)
                .filter((id: any) => Boolean(id) && id !== user.id);

            const allTrackedUserIds = Array.from(new Set([user.id, ...memberUserIds]));

            // Query latest location_history & place_events for ALL tracked users (including self!) even if circle has 0 peers
            const historyMap: { [userId: string]: any } = {};
            const nextHistoryRowsByUser: Record<string, any[]> = {};
            try {
                const { data: histData } = await supabase
                    .from('location_history')
                    .select('user_id, lat, lng, battery, accuracy, speed, captured_at')
                    .in('user_id', allTrackedUserIds)
                    .order('captured_at', { ascending: false })
                    .limit(allTrackedUserIds.length * 80);

                if (histData) {
                    for (const h of histData as any[]) {
                        if (!nextHistoryRowsByUser[h.user_id]) nextHistoryRowsByUser[h.user_id] = [];
                        nextHistoryRowsByUser[h.user_id].push(h);
                        if (!historyMap[h.user_id]) {
                            historyMap[h.user_id] = h;
                        }
                    }
                    setHistoryRowsByUser(nextHistoryRowsByUser);
                }
            } catch (hErr) {
                // Non-blocking
            }

            const activePlaceEventByUser: Record<
                string,
                { place_id: string; place_label: string; place_category: string; arrived_at: string }
            > = {};
            try {
                const { data: eventRows } = await supabase
                    .from('place_events')
                    .select('user_id, place_id, place_label, place_category, event_type, occurred_at')
                    .in('user_id', allTrackedUserIds)
                    .order('occurred_at', { ascending: false })
                    .limit(allTrackedUserIds.length * 10);

                if (eventRows) {
                    const seenUser = new Set<string>();
                    for (const ev of eventRows as any[]) {
                        if (seenUser.has(ev.user_id)) continue;
                        seenUser.add(ev.user_id);
                        if (ev.event_type === 'arrived') {
                            activePlaceEventByUser[ev.user_id] = {
                                place_id: ev.place_id,
                                place_label: ev.place_label,
                                place_category: ev.place_category,
                                arrived_at: ev.occurred_at,
                            };
                        }
                    }
                }
            } catch { }

            const ownEvent = activePlaceEventByUser[user.id];
            if (ownEvent?.arrived_at) {
                const ownEvMs = Date.parse(ownEvent.arrived_at);
                if (Number.isFinite(ownEvMs) && ownEvMs <= Date.now()) {
                    setOwnServerDwell((prev) =>
                        prev && prev.placeId === ownEvent.place_id && prev.arrivedAtMs <= ownEvMs
                            ? prev
                            : { placeId: ownEvent.place_id, arrivedAtMs: ownEvMs }
                    );
                    restoreOwnDwellFromServer(user.id, {
                        placeId: ownEvent.place_id,
                        label: ownEvent.place_label,
                        category: ownEvent.place_category as any,
                        arrivedAtIso: ownEvent.arrived_at,
                    }).catch(() => { });
                }
            }

            if (memberUserIds.length === 0) {
                setFamilyLocations([]);
                setFamilyLoaded(true);
                AsyncStorage.setItem('@abucay_cached_family_members', JSON.stringify([])).catch(() => { });
                return;
            }

            // 3. Query tracker table for real-time coordinates, battery, speed, accuracy, heading
            const { data: locs, error: locsError } = await supabase
                .from('tracker')
                .select('*')
                .in('user_id', allTrackedUserIds);

            if (locsError) {
                console.warn('[FamilyTracker] Fetch tracker error (preserving cached coordinates):', locsError);
            }

            const ownTrackerLoc = locs?.find((l: any) => l.user_id === user.id);
            if (ownTrackerLoc?.dwell_arrived_at) {
                const ownTrkMs = Date.parse(ownTrackerLoc.dwell_arrived_at);
                if (Number.isFinite(ownTrkMs) && ownTrkMs <= Date.now()) {
                    setOwnServerDwell((prev) =>
                        prev && prev.placeId === (ownTrackerLoc.dwell_place_id ?? null) && prev.arrivedAtMs <= ownTrkMs
                            ? prev
                            : { placeId: ownTrackerLoc.dwell_place_id ?? null, arrivedAtMs: ownTrkMs }
                    );
                    if (ownTrackerLoc.dwell_place_id) {
                        restoreOwnDwellFromServer(user.id, {
                            placeId: ownTrackerLoc.dwell_place_id,
                            label: ownTrackerLoc.dwell_place_label,
                            category: ownTrackerLoc.dwell_category,
                            arrivedAtIso: ownTrackerLoc.dwell_arrived_at,
                        }).catch(() => { });
                    }
                }
            }

            // 4. Query users table for fresh live profile name, phone, avatar, lat, lng, updated_at
            let usersData: any[] = [];
            try {
                const { data: uData } = await supabase
                    .from('users')
                    .select('id, name, phone, avatar_url, lat, lng, updated_at')
                    .in('id', memberUserIds);
                if (uData) usersData = uData;
            } catch { }

            // 6. Merge and normalize telemetry & personal info (preserving cached coordinates if offline/partial failure)
            const merged = allRawMembers.map((m: any) => {
                const loc = locs?.find((l: any) => l.user_id === m.member_user_id);
                const liveUser = usersData.find((u: any) => u.id === m.member_user_id) || m.member;
                const hist = historyMap[m.member_user_id];
                const prevCached = cachedMembers.find(
                    (cm: any) =>
                        (m.member_user_id && cm.member_user_id === m.member_user_id) || cm.id === m.id
                );

                // Pick the freshest (lat, lng, updated_at) tuple atomically
                const coordSources = [
                    hasValidCoords(loc?.lat, loc?.lng)
                        ? { lat: Number(loc.lat), lng: Number(loc.lng), ts: Date.parse(loc.updated_at || '') || 0 }
                        : null,
                    hasValidCoords(liveUser?.lat, liveUser?.lng)
                        ? { lat: Number(liveUser.lat), lng: Number(liveUser.lng), ts: Date.parse(liveUser.updated_at || '') || 0 }
                        : null,
                    hasValidCoords(prevCached?.lat, prevCached?.lng)
                        ? { lat: Number(prevCached.lat), lng: Number(prevCached.lng), ts: Date.parse(prevCached.updated_at || '') || 0 }
                        : null,
                ].filter((s): s is { lat: number; lng: number; ts: number } => Boolean(s));

                const freshestSource = coordSources.sort((a, b) => b.ts - a.ts)[0];
                const resolvedLat = freshestSource?.lat ?? m.lat;
                const resolvedLng = freshestSource?.lng ?? m.lng;
                const resolvedUpdatedAt = freshestSource?.ts
                    ? new Date(freshestSource.ts).toISOString()
                    : (loc?.updated_at || liveUser?.updated_at || m.updated_at || prevCached?.updated_at);

                // Battery normalization (guaranteed 0.0 - 1.0 or null)
                const rawBattery = loc?.battery ?? hist?.battery ?? m.battery ?? prevCached?.battery ?? null;
                let resolvedBattery: number | null = null;
                if (rawBattery != null && rawBattery >= 0) {
                    resolvedBattery = rawBattery > 1 ? rawBattery / 100 : rawBattery;
                }

                const resolvedAccuracy = loc?.accuracy ?? hist?.accuracy ?? m.accuracy ?? prevCached?.accuracy ?? 5;
                const resolvedSpeed = loc?.speed ?? hist?.speed ?? m.speed ?? prevCached?.speed ?? 0;
                const resolvedHeading = loc?.heading ?? hist?.heading ?? m.heading ?? prevCached?.heading ?? null;

                const livePower = livePeerPowerRef.current[m.member_user_id];
                const hasFreshBroadcast = livePower && Date.now() - livePower.receivedAtMs < 30_000;
                const resolvedIsCharging = hasFreshBroadcast
                    ? livePower.isCharging
                    : typeof loc?.is_charging === 'boolean'
                        ? loc.is_charging
                        : Boolean(prevCached?.is_charging ?? false);
                const resolvedLowPower = hasFreshBroadcast
                    ? livePower.lowPowerMode
                    : typeof loc?.low_power_mode === 'boolean'
                        ? loc.low_power_mode
                        : Boolean(prevCached?.low_power_mode ?? false);

                const openPlaceEv = activePlaceEventByUser[m.member_user_id];
                const resolvedDwellArrivedAt =
                    loc?.dwell_arrived_at ??
                    openPlaceEv?.arrived_at ??
                    prevCached?.dwell_arrived_at ??
                    null;

                return {
                    ...m,
                    name: liveUser?.name || m.name || prevCached?.name,
                    phone: liveUser?.phone || m.phone || prevCached?.phone,
                    avatar_url: liveUser?.avatar_url || m.avatar_url || prevCached?.avatar_url,
                    lat: resolvedLat,
                    lng: resolvedLng,
                    accuracy: resolvedAccuracy,
                    speed: resolvedSpeed,
                    battery: resolvedBattery,
                    is_charging: resolvedIsCharging,
                    low_power_mode: resolvedLowPower,
                    heading: resolvedHeading,
                    updated_at: resolvedUpdatedAt,
                    relationship: m.relationship || prevCached?.relationship || 'Family',
                    dwell_place_id: loc?.dwell_place_id ?? openPlaceEv?.place_id ?? prevCached?.dwell_place_id ?? null,
                    dwell_place_label: loc?.dwell_place_label ?? openPlaceEv?.place_label ?? prevCached?.dwell_place_label ?? null,
                    dwell_category: loc?.dwell_category ?? openPlaceEv?.place_category ?? prevCached?.dwell_category ?? null,
                    dwell_arrived_at: resolvedDwellArrivedAt,
                };
            });

            // 7. Query recent emergency SOS events from sos_events table (latest state per user within 12h)
            try {
                const lastOwnResolvedAt = await getLastOwnSOSResolvedAt();
                const cutoffIso = new Date(Date.now() - 12 * 60 * 60 * 1000).toISOString();
                const { data: recentSosEvents } = await supabase
                    .from('sos_events')
                    .select('*')
                    .gte('triggered_at', cutoffIso)
                    .order('triggered_at', { ascending: false })
                    .limit(30);

                const activeSosEvents = extractLatestActiveSOSEvents(
                    recentSosEvents || [],
                    user.id,
                    lastOwnResolvedAt
                );

                const freshAlerts: ActiveSOSDanger[] = [];
                if (activeSosEvents.length > 0) {
                    activeSosEvents.forEach((evt: any) => {
                        const isSelf = evt.user_id === user.id;
                        const matchedMember = merged.find(
                            (m: any) => (m.member_user_id && m.member_user_id === evt.user_id) || m.id === evt.user_id
                        );
                        if (isSelf || matchedMember) {
                            freshAlerts.push({
                                id: evt.id || evt.user_id,
                                userId: evt.user_id,
                                name: isSelf ? (userProfile?.name || 'You') : (matchedMember?.name || 'Family Member'),
                                phone: isSelf ? userProfile?.phone : (matchedMember?.phone || null),
                                avatarUrl: isSelf ? userProfile?.avatar_url : (matchedMember?.avatar_url || null),
                                lat: evt.lat || (isSelf ? myLocation?.lat : matchedMember?.lat),
                                lng: evt.lng || (isSelf ? myLocation?.lng : matchedMember?.lng),
                                battery: isSelf ? userBattery : (matchedMember?.battery || null),
                                triggeredAt: evt.triggered_at || new Date().toISOString(),
                                relationship: isSelf ? 'You' : (matchedMember?.relationship || 'Family'),
                            });
                        }
                    });
                }

                // Include own local active SOS even while offline or waiting for DB replication
                const localOwnSos = await getOwnActiveSOSStatus(user.id);
                if (localOwnSos && !freshAlerts.some((a) => a.userId === user.id)) {
                    freshAlerts.unshift({
                        id: user.id,
                        userId: user.id,
                        name: userProfile?.name || 'You',
                        phone: userProfile?.phone || null,
                        avatarUrl: userProfile?.avatar_url || null,
                        lat: localOwnSos.lat || myLocation?.lat || 0,
                        lng: localOwnSos.lng || myLocation?.lng || 0,
                        battery: userBattery,
                        triggeredAt: localOwnSos.triggeredAt || new Date().toISOString(),
                        relationship: 'You',
                    });
                }
                setActiveSOSAlerts(freshAlerts);
            } catch (sosErr) {
                // Non-blocking
            }

            const nowIso = new Date().toISOString();
            setFamilyLocations((prev) =>
                merged.map((nextItem: any) => {
                    const liveInMemory = prev.find(
                        (p) => (nextItem.member_user_id && p.member_user_id === nextItem.member_user_id) || p.id === nextItem.id
                    );
                    if (!liveInMemory) return nextItem;
                    const nextTs = nextItem.updated_at ? Date.parse(nextItem.updated_at) : 0;
                    const memTs = liveInMemory.updated_at ? Date.parse(liveInMemory.updated_at) : 0;
                    if (memTs > nextTs) {
                        return {
                            ...nextItem,
                            lat: liveInMemory.lat ?? nextItem.lat,
                            lng: liveInMemory.lng ?? nextItem.lng,
                            battery: liveInMemory.battery ?? nextItem.battery,
                            is_charging: liveInMemory.is_charging ?? nextItem.is_charging,
                            low_power_mode: liveInMemory.low_power_mode ?? nextItem.low_power_mode,
                            updated_at: liveInMemory.updated_at,
                            dwell_place_id: nextItem.dwell_place_id ?? (liveInMemory as any).dwell_place_id ?? null,
                            dwell_place_label: nextItem.dwell_place_label ?? (liveInMemory as any).dwell_place_label ?? null,
                            dwell_category: nextItem.dwell_category ?? (liveInMemory as any).dwell_category ?? null,
                            dwell_arrived_at: nextItem.dwell_arrived_at ?? (liveInMemory as any).dwell_arrived_at ?? null,
                        };
                    }
                    return {
                        ...nextItem,
                        dwell_place_id: nextItem.dwell_place_id ?? (liveInMemory as any).dwell_place_id ?? null,
                        dwell_place_label: nextItem.dwell_place_label ?? (liveInMemory as any).dwell_place_label ?? null,
                        dwell_category: nextItem.dwell_category ?? (liveInMemory as any).dwell_category ?? null,
                        dwell_arrived_at: nextItem.dwell_arrived_at ?? (liveInMemory as any).dwell_arrived_at ?? null,
                    };
                })
            );
            setFamilyLoaded(true);
            setLastFetchTimestamp(nowIso);
            saveLastFetchTimestamp(nowIso);
            AsyncStorage.setItem('@abucay_cached_family_members', JSON.stringify(merged)).catch(() => { });

            if (options?.notifyCatchup && cachedMembers.length > 0) {
                notifyPeerActivitiesOnReconnect({
                    currentUserId: user.id,
                    previousMembers: cachedMembers,
                    freshMembers: merged,
                    homes: familyHomes,
                    ownPlaces: savedPlaces,
                }).catch(() => { });
            }
        } catch (err) {
            console.warn('[FamilyTracker] fetchFamilyLocations caught error (offline fallback):', err);
            // Restore from disk cache if network fails or offline
            try {
                const cachedStr = await AsyncStorage.getItem('@abucay_cached_family_members');
                if (cachedStr) {
                    const parsed = JSON.parse(cachedStr);
                    if (Array.isArray(parsed) && parsed.length > 0) {
                        setFamilyLocations(parsed);
                    }
                }
                setFamilyLoaded(true);
                const lastTime = await getLastFetchTimestamp();
                if (lastTime) setLastFetchTimestamp(lastTime);
            } catch { }
        }
    };

    const handleReloadMembers = useCallback(async () => {
        if (!user?.id || reloadingMembers) return;
        setReloadingMembers(true);
        try {
            const power = await getDevicePowerState().catch(() => null);
            if (power) {
                setUserBattery(power.level);
                userBatteryRef.current = power.level;
                const stable = stabilizeOwnPowerState(
                    Boolean(power.isCharging),
                    Boolean(power.lowPowerMode)
                );
                if (myLocationRef.current) {
                    await syncLocationToSupabaseAndFamily(
                        myLocationRef.current,
                        userSpeedRef.current,
                        userAccuracyRef.current,
                        power.level,
                        userHeadingRef.current,
                        stable.isCharging,
                        stable.lowPowerMode,
                        true
                    );
                }
            }
            await Promise.all([
                fetchFamilyLocations(),
                refreshFamilyHomes(),
                refreshSavedPlaces(),
            ]);
            setHomeNowTick(Date.now());
            showToast({
                message: isLocalOnlineRef.current
                    ? 'Family statuses & battery levels updated'
                    : 'Reloaded cached family data (Offline)',
                type: 'success',
            });
        } finally {
            setReloadingMembers(false);
        }
    }, [user?.id, reloadingMembers, stabilizeOwnPowerState, refreshFamilyHomes, refreshSavedPlaces, showToast]);

    const focusOnMember = (
        lat?: number | string,
        lng?: number | string,
        memberId?: string,
        name?: string,
        updatedAt?: string | null
    ) => {
        const numLat = typeof lat === 'string' ? parseFloat(lat) : lat;
        const numLng = typeof lng === 'string' ? parseFloat(lng) : lng;

        if (!numLat || !numLng || isNaN(numLat) || isNaN(numLng)) {
            showAlert({
                title: 'Location Missing',
                message: `${name || 'This family member'} has not shared their location yet.`,
                type: 'warning'
            });
            return;
        }

        // If tapping the already focused member, toggle off and show all members with smooth zoom
        if (memberId && memberId === selectedMemberId) {
            setSelectedMemberId(null);
            expandCard();
            if (myLocation) {
                mapRef.current?.animateToRegion?.({
                    latitude: myLocation.lat,
                    longitude: myLocation.lng,
                    latitudeDelta: 0.018,
                    longitudeDelta: 0.018,
                }, 850);
            }
            return;
        }

        const status = getTrackingStatus(updatedAt, true);

        if (memberId) {
            setSelectedMemberId(memberId);
        }
        mapRef.current?.focusOnCoordinates(numLat, numLng, memberId);
        peekMemberSheet();

        if (!status.isActive) {
            showToast({
                message: `${name || 'Member'}'s tracking is inactive (${status.inactiveDuration}). Showing last known location.`,
                type: 'info'
            });
        }
    };

    const MEMBER_COLORS = [Colors.family, Colors.tracker, Colors.hotline, Colors.emergencyPlan];

    // Sort family members:
    // 1. Members in active SOS / danger first
    // 2. Active members next (status.isActive === true)
    // 3. Sort by last active time descending (newest activity first)
    const sortedFamilyMembers = React.useMemo(() => {
        return [...familyLocations].sort((a, b) => {
            const isSOSA = activeSOSAlerts.some((alert) => (a.member_user_id && alert.userId === a.member_user_id) || alert.userId === a.id);
            const isSOSB = activeSOSAlerts.some((alert) => (b.member_user_id && alert.userId === b.member_user_id) || alert.userId === b.id);

            // SOS members strictly first
            if (isSOSA && !isSOSB) return -1;
            if (!isSOSA && isSOSB) return 1;

            const hasLocA = Boolean(a.lat && a.lng);
            const hasLocB = Boolean(b.lat && b.lng);
            const statusA = getTrackingStatus(a.updated_at, hasLocA);
            const statusB = getTrackingStatus(b.updated_at, hasLocB);

            // 1. Active members first
            if (statusA.isActive && !statusB.isActive) return -1;
            if (!statusA.isActive && statusB.isActive) return 1;

            // 2. Members with coordinates before those without
            if (hasLocA && !hasLocB) return -1;
            if (!hasLocA && hasLocB) return 1;

            // 3. Sort by last active time descending (newest update first)
            const timeA = a.updated_at ? new Date(a.updated_at).getTime() : 0;
            const timeB = b.updated_at ? new Date(b.updated_at).getTime() : 0;
            return timeB - timeA;
        });
    }, [familyLocations, activeSOSAlerts]);

    const members3D: FamilyMember3D[] = React.useMemo(() => {
        const list: FamilyMember3D[] = [];
        const isSelfInSOS = activeSOSAlerts.some((a) => a.userId === user?.id);

        if (myLocation && user?.id) {
            list.push({
                id: user.id,
                memberUserId: user.id,
                name: (userProfile?.name || 'You') + (isMarkedSafe ? ' ✓ Safe' : isSelfInSOS ? ' (SOS ACTIVE)' : ''),
                avatarUrl: userProfile?.avatar_url,
                latitude: myLocation.lat,
                longitude: myLocation.lng,
                accuracy: userAccuracy,
                speed: userSpeed,
                batteryLevel: userBattery,
                isCharging: userIsCharging,
                lowPowerMode: userLowPowerMode,
                heading: userHeading,
                isOnline: true,
                lastUpdated: new Date().toISOString(),
                color: isMarkedSafe ? '#16A34A' : isSelfInSOS ? '#DC2626' : Colors.sos,
                routeHistory: userRouteHistory,
                phone: userProfile?.phone,
                relationship: 'You',
                isSOS: isSelfInSOS,
            });
        }

        sortedFamilyMembers.forEach((m, index) => {
            const lat = typeof m.lat === 'string' ? parseFloat(m.lat) : m.lat;
            const lng = typeof m.lng === 'string' ? parseFloat(m.lng) : m.lng;
            if (lat && lng && !isNaN(lat) && !isNaN(lng)) {
                const status = getTrackingStatus(m.updated_at, true);
                const assignedColor = MEMBER_COLORS[index % MEMBER_COLORS.length];
                const matchedSOS = activeSOSAlerts.find(
                    (a) => (m.member_user_id && a.userId === m.member_user_id) || a.userId === m.id
                );
                const isMemberInSOS = Boolean(matchedSOS);

                list.push({
                    id: m.id,
                    memberUserId: m.member_user_id || null,
                    name: m.name,
                    avatarUrl: m.avatar_url,
                    latitude: lat || matchedSOS?.lat || 0,
                    longitude: lng || matchedSOS?.lng || 0,
                    accuracy: m.accuracy ?? 5,
                    speed: m.speed ?? 0,
                    batteryLevel: m.battery != null && m.battery > 0 ? (m.battery > 1 ? m.battery / 100 : m.battery) : (matchedSOS?.battery || null),
                    isCharging: Boolean(m.is_charging),
                    lowPowerMode: Boolean(m.low_power_mode),
                    heading: m.heading != null && !isNaN(m.heading) ? m.heading : null,
                    isOnline: isMemberActiveNow({ id: m.id, member_user_id: m.member_user_id, updated_at: m.updated_at, lat, lng }),
                    lastUpdated: m.updated_at || new Date().toISOString(),
                    color: isMemberInSOS ? '#DC2626' : assignedColor,
                    phone: m.phone,
                    relationship: m.relationship,
                    isSOS: isMemberInSOS,
                });
            }
        });

        return list;
    }, [myLocation, user?.id, userProfile, userAccuracy, userSpeed, userBattery, userIsCharging, userLowPowerMode, userHeading, userRouteHistory, sortedFamilyMembers, isMarkedSafe, activeSOSAlerts, isMemberActiveNow, homeNowTick]);

    useEffect(() => {
        if (!user?.id) {
            setHomeDwellMap({});
            setPlaceDwellMap({});
            return;
        }
        if (!homesLoaded || !placesLoaded) return;
        const subjects: DwellSubject[] = [];
        if (myLocation) {
            subjects.push({
                key: user.id,
                userId: user.id,
                latitude: myLocation.lat,
                longitude: myLocation.lng,
                accuracy: userAccuracy,
                isSelf: true,
                authoritativeArrivedAtMs: ownServerDwell?.arrivedAtMs ?? null,
            });
        }
        for (const m of sortedFamilyMembers) {
            const lat = typeof m.lat === 'string' ? parseFloat(m.lat) : m.lat;
            const lng = typeof m.lng === 'string' ? parseFloat(m.lng) : m.lng;
            if (lat && lng && !isNaN(lat) && !isNaN(lng) && m.member_user_id) {
                const authMs = (m as any).dwell_arrived_at ? Date.parse((m as any).dwell_arrived_at) : NaN;
                subjects.push({
                    key: m.id,
                    userId: m.member_user_id,
                    latitude: lat,
                    longitude: lng,
                    accuracy: typeof (m as any).accuracy === 'number' ? (m as any).accuracy : undefined,
                    lastUpdated: m.updated_at,
                    isSelf: false,
                    authoritativeArrivedAtMs: Number.isFinite(authMs) ? authMs : null,
                });
            }
        }
        if (subjects.length === 0) return;
        syncHomeDwellMap(subjects, familyHomes, { homesReady: homesLoaded })
            .then(setHomeDwellMap)
            .catch(() => { });
        syncAllPlaceDwellMap(subjects, familyHomes, savedPlaces, user.id, { homesReady: homesLoaded })
            .then((res) => {
                setPlaceDwellMap(res.dwellMap);
                const leftEntries = Object.entries(res.recentLeftMap || {});
                for (const [subjectKey, leftInfo] of leftEntries) {
                    if (subjectKey === user.id) continue;
                    const member = sortedFamilyMembers.find((m) => m.id === subjectKey);
                    const targetUserId = member?.member_user_id;
                    if (!targetUserId || targetUserId === user.id) continue;

                    const memberName = (member?.name || 'Family Member').trim();
                    const firstName = memberName.split(/\s+/)[0] || memberName;
                    const lat = typeof member?.lat === 'string' ? parseFloat(member.lat) : member?.lat;
                    const lng = typeof member?.lng === 'string' ? parseFloat(member.lng) : member?.lng;

                    const snap: MemberActivitySnapshot = {
                        userId: targetUserId,
                        memberName,
                        kind: 'place',
                        eventType: 'left',
                        placeId: leftInfo.category === 'home' ? `home:${targetUserId}` : undefined,
                        placeLabel: leftInfo.label,
                        placeCategory: leftInfo.category,
                        timestampMs: leftInfo.leftAtMs,
                        lat: typeof lat === 'number' && Number.isFinite(lat) ? lat : undefined,
                        lng: typeof lng === 'number' && Number.isFinite(lng) ? lng : undefined,
                    };

                    setMemberActivityMap((prev) => ({ ...prev, [targetUserId]: snap }));
                    const newlyShown = showMapPlacePopup(snap);
                    if (newlyShown) {
                        scheduleLocalFamilyActivityNotification({
                            title: `🚶 ${firstName} left ${leftInfo.label}`,
                            body: `${memberName} just left ${leftInfo.label}. Tap to view on map.`,
                            data: {
                                userId: targetUserId,
                                kind: 'place',
                                eventType: 'left',
                                placeLabel: leftInfo.label,
                                lat: snap.lat,
                                lng: snap.lng,
                            },
                        }).catch(() => { });
                    }
                }
                dwellReadyRef.current = true;
            })
            .catch(() => { });
    }, [user?.id, myLocation, userAccuracy, sortedFamilyMembers, familyHomes, homesLoaded, savedPlaces, placesLoaded, ownServerDwell]);

    // Keep clock interval independent so 2s GPS updates never cancel it
    useEffect(() => {
        const t = setInterval(() => setHomeNowTick(Date.now()), 10_000);
        return () => clearInterval(t);
    }, []);

    const zoneArrivalClockRef = useRef<
        Record<string, { zoneId: string; arrivedAtMs: number; lat: number; lng: number; baseRadius: number; outsideStrikes: number }>
    >({});

    const enrichedMembers3D: FamilyMember3D[] = React.useMemo(
        () =>
            members3D.map((m) => {
                // Check ALL circle homes (own Home + any family member's Home) and ALL circle places
                let matchedZone: {
                    id: string;
                    label: string;
                    category: PlaceCategory;
                    color: string;
                    latitude: number;
                    longitude: number;
                    radiusMeters: number;
                } | null = null;
                let bestDist = Infinity;

                const memberTargetUserId = m.memberUserId || m.id;
                const myFirstName = (userProfile?.name || user?.user_metadata?.name || 'My').trim().split(/\s+/)[0] || 'My';

                for (const h of familyHomes) {
                    const baseRadius = h.radiusMeters ?? 85;
                    const radius = baseRadius + Math.min(m.accuracy || 10, 25);
                    const d = calculateDistanceMeters(m.latitude, m.longitude, h.latitude, h.longitude);
                    if (d <= radius && d < bestDist) {
                        bestDist = d;
                        const isMemberOwnHome = h.userId === memberTargetUserId;
                        const homeLabel = isMemberOwnHome
                            ? 'Home'
                            : h.isSelf
                                ? `${myFirstName}'s Home`
                                : h.label && h.label.trim().toLowerCase() !== 'home'
                                    ? h.label
                                    : "Member's Home";
                        matchedZone = {
                            id: `home:${h.userId}`,
                            label: homeLabel,
                            category: 'home',
                            color: '#4F46E5',
                            latitude: h.latitude,
                            longitude: h.longitude,
                            radiusMeters: baseRadius,
                        };
                    }
                }

                for (const p of savedPlaces) {
                    const baseRadius = p.radiusMeters ?? 85;
                    const radius = baseRadius + Math.min(m.accuracy || 10, 25);
                    const d = calculateDistanceMeters(m.latitude, m.longitude, p.latitude, p.longitude);
                    if (d <= radius && d < bestDist) {
                        bestDist = d;
                        matchedZone = {
                            id: p.id,
                            label: p.label,
                            category: p.category,
                            color: p.color || getPresetForCategory(p.category).color,
                            latitude: p.latitude,
                            longitude: p.longitude,
                            radiusMeters: baseRadius,
                        };
                    }
                }

                const existingClock = zoneArrivalClockRef.current[m.id];

                // Sticky exit hysteresis: if already locked inside a zone, stay locked until > baseRadius + 45m
                if (!matchedZone && existingClock) {
                    const distFromLocked = calculateDistanceMeters(
                        m.latitude,
                        m.longitude,
                        existingClock.lat,
                        existingClock.lng
                    );
                    if (distFromLocked <= existingClock.baseRadius + 45 || existingClock.outsideStrikes < 1) {
                        existingClock.outsideStrikes = distFromLocked <= existingClock.baseRadius + 45 ? 0 : existingClock.outsideStrikes + 1;
                        const matchingHome = familyHomes.find((h) => `home:${h.userId}` === existingClock.zoneId);
                        const matchingPlace = savedPlaces.find((p) => p.id === existingClock.zoneId);
                        if (matchingHome) {
                            const isMemberOwnHome = matchingHome.userId === memberTargetUserId;
                            const homeLabel = isMemberOwnHome
                                ? 'Home'
                                : matchingHome.isSelf
                                    ? `${myFirstName}'s Home`
                                    : matchingHome.label && matchingHome.label.trim().toLowerCase() !== 'home'
                                        ? matchingHome.label
                                        : "Member's Home";
                            matchedZone = {
                                id: existingClock.zoneId,
                                label: homeLabel,
                                category: 'home',
                                color: '#4F46E5',
                                latitude: matchingHome.latitude,
                                longitude: matchingHome.longitude,
                                radiusMeters: existingClock.baseRadius,
                            };
                        } else if (matchingPlace) {
                            matchedZone = {
                                id: existingClock.zoneId,
                                label: matchingPlace.label,
                                category: matchingPlace.category,
                                color: matchingPlace.color || getPresetForCategory(matchingPlace.category).color,
                                latitude: matchingPlace.latitude,
                                longitude: matchingPlace.longitude,
                                radiusMeters: existingClock.baseRadius,
                            };
                        }
                    }
                }

                const rawMember = sortedFamilyMembers.find(
                    (fm) => fm.id === m.id || (m.memberUserId && fm.member_user_id === m.memberUserId)
                );

                // If the member's tracker row reports an active dwell place (e.g. in hysteresis margin or unsynced custom place), honor it
                if (!matchedZone && (rawMember as any)?.dwell_place_id && (rawMember as any)?.dwell_place_label && (rawMember as any)?.dwell_arrived_at) {
                    const srvCategory = ((rawMember as any).dwell_category as PlaceCategory) || 'other';
                    matchedZone = {
                        id: String((rawMember as any).dwell_place_id),
                        label: String((rawMember as any).dwell_place_label),
                        category: srvCategory,
                        color: getPresetForCategory(srvCategory).color,
                        latitude: m.latitude,
                        longitude: m.longitude,
                        radiusMeters: 85,
                    };
                }

                const isOwnHomeZone = matchedZone?.id === `home:${memberTargetUserId}`;
                const serverDwellPlaceId = (rawMember as any)?.dwell_place_id ?? null;
                const serverDwellLabel = ((rawMember as any)?.dwell_place_label || '').trim().toLowerCase();
                const serverDwellCategory = (rawMember as any)?.dwell_category ?? null;
                const serverPlaceMatches =
                    !matchedZone ||
                    !serverDwellPlaceId ||
                    serverDwellPlaceId === matchedZone.id ||
                    (Boolean(serverDwellLabel) && serverDwellLabel === matchedZone.label.trim().toLowerCase()) ||
                    (isOwnHomeZone && serverDwellCategory === 'home');
                const parsedServerDwellMs = (rawMember as any)?.dwell_arrived_at
                    ? Date.parse((rawMember as any).dwell_arrived_at)
                    : NaN;
                const serverDwellMs =
                    Number.isFinite(parsedServerDwellMs) && serverPlaceMatches
                        ? Math.min(parsedServerDwellMs, homeNowTick)
                        : NaN;
                const ownDwellMs =
                    m.id === user?.id &&
                        ownServerDwell?.arrivedAtMs &&
                        (!matchedZone || !ownServerDwell.placeId || ownServerDwell.placeId === matchedZone.id)
                        ? Math.min(ownServerDwell.arrivedAtMs, homeNowTick)
                        : null;
                const historyArrivedMs = matchedZone
                    ? computeArrivedAtFromHistory(
                        historyRowsByUser[memberTargetUserId] || [],
                        matchedZone.latitude,
                        matchedZone.longitude,
                        matchedZone.radiusMeters
                    )
                    : null;

                const matchingPlaceDwellMs =
                    placeDwellMap[m.id]?.arrivedAtMs &&
                        (!matchedZone || placeDwellMap[m.id]?.placeId === matchedZone.id)
                        ? placeDwellMap[m.id].arrivedAtMs
                        : null;

                const candidateArrivals = [
                    isOwnHomeZone ? homeDwellMap[m.id] : null,
                    matchingPlaceDwellMs,
                    Number.isFinite(serverDwellMs) ? serverDwellMs : null,
                    ownDwellMs,
                    historyArrivedMs,
                    matchedZone && zoneArrivalClockRef.current[m.id]?.zoneId === matchedZone.id
                        ? zoneArrivalClockRef.current[m.id]?.arrivedAtMs
                        : null,
                ].filter((v): v is number => typeof v === 'number' && Number.isFinite(v) && v > 0);

                let arrivedAtMs: number | null =
                    candidateArrivals.length > 0 ? Math.min(...candidateArrivals) : null;

                if (matchedZone) {
                    const cached = zoneArrivalClockRef.current[m.id];
                    if (arrivedAtMs != null) {
                        zoneArrivalClockRef.current[m.id] = {
                            zoneId: matchedZone.id,
                            arrivedAtMs,
                            lat: matchedZone.latitude,
                            lng: matchedZone.longitude,
                            baseRadius: matchedZone.radiusMeters,
                            outsideStrikes: 0,
                        };
                    } else if (cached && cached.zoneId === matchedZone.id) {
                        arrivedAtMs = cached.arrivedAtMs;
                        cached.outsideStrikes = 0;
                    } else {
                        arrivedAtMs = homeNowTick;
                        zoneArrivalClockRef.current[m.id] = {
                            zoneId: matchedZone.id,
                            arrivedAtMs,
                            lat: matchedZone.latitude,
                            lng: matchedZone.longitude,
                            baseRadius: matchedZone.radiusMeters,
                            outsideStrikes: 0,
                        };
                    }
                } else {
                    delete zoneArrivalClockRef.current[m.id];
                }

                const isOwnHome = matchedZone?.id === `home:${memberTargetUserId}`;
                const isHomeZone = isOwnHome;
                const since = isHomeZone ? arrivedAtMs : homeDwellMap[m.id] ?? null;
                const effectivePlaceDwell =
                    matchedZone && !isHomeZone && arrivedAtMs != null
                        ? {
                            placeId: matchedZone.id,
                            label: matchedZone.label,
                            category: matchedZone.category,
                            arrivedAtMs,
                        }
                        : placeDwellMap[m.id] ?? null;

                const activityKey = m.memberUserId || m.id;
                const recentActivity = memberActivityMap[activityKey] ?? null;
                const liveStatus = getMemberLiveActivityStatus({
                    userId: m.memberUserId || m.id,
                    latitude: m.latitude,
                    longitude: m.longitude,
                    accuracyM: m.accuracy,
                    isSOS: m.isSOS,
                    isOnline: m.isOnline,
                    updatedAt: m.lastUpdated,
                    speedMs: m.speed,
                    homeSinceMs: since,
                    placeDwell: effectivePlaceDwell,
                    recentActivity,
                    nowMs: homeNowTick,
                });

                const fallbackLabel = matchedZone
                    ? isHomeZone
                        ? formatAtHomeDuration(arrivedAtMs ?? homeNowTick, homeNowTick)
                        : `At ${matchedZone.label}`
                    : liveStatus.label;
                const fallbackIcon = matchedZone
                    ? getPresetForCategory(matchedZone.category).icon
                    : liveStatus.ioniconName;

                return {
                    ...m,
                    isAtHome: isHomeZone || Boolean(since),
                    atHomeSinceMs: since,
                    statusKind: matchedZone ? (isHomeZone ? 'at_home' : 'at_place') : liveStatus.kind,
                    statusLabel: liveStatus.label || fallbackLabel,
                    statusSubLabel: liveStatus.subLabel,
                    badgeKind: matchedZone ? (matchedZone.category === 'other' ? 'place' : matchedZone.category) : liveStatus.badgeKind,
                    badgeColor: matchedZone ? matchedZone.color : liveStatus.badgeColor,
                    statusIcon: liveStatus.ioniconName || fallbackIcon,
                    statusArrivedAtMs: arrivedAtMs ?? liveStatus.arrivedAtMs ?? null,
                };
            }),
        [members3D, familyHomes, savedPlaces, sortedFamilyMembers, homeDwellMap, placeDwellMap, memberActivityMap, homeNowTick, historyRowsByUser, ownServerDwell]
    );

    const selectedMember3D = React.useMemo(() => {
        if (!selectedMemberId) return null;
        return enrichedMembers3D.find((m) => m.id === selectedMemberId || m.memberUserId === selectedMemberId) || null;
    }, [selectedMemberId, enrichedMembers3D]);

    // Live Auto-Reroute: Dynamically re-sync route if the target family member is moving
    useEffect(() => {
        if (!navigationRoute?.targetMemberId || !myLocation) return;

        const targetMember = members3D.find((m) => m.id === navigationRoute.targetMemberId);
        if (!targetMember) return;

        const distMoved = calculateDistanceMeters(
            navigationRoute.to.latitude,
            navigationRoute.to.longitude,
            targetMember.latitude,
            targetMember.longitude
        );

        // When member moves by >= 20 meters, recalculate route live to keep up with them
        if (distMoved >= 20) {
            getTurnByTurnRoute(
                { latitude: myLocation.lat, longitude: myLocation.lng },
                { latitude: targetMember.latitude, longitude: targetMember.longitude },
                targetMember.name,
                targetMember.id
            ).then((updated) => {
                setNavigationRoute(updated);
                setRemainingDistance(updated.distance);
            }).catch((err) => {
                console.warn('[Navigation] Dynamic live reroute error:', err);
            });
        }
    }, [members3D, navigationRoute?.targetMemberId, myLocation]);

    const resolveBestCoordinatesForSMS = useCallback(async (): Promise<{ lat: number; lng: number } | null> => {
        // 1. Live in-memory ref (avoids stale React state closures)
        if (myLocationRef.current && hasValidCoords(myLocationRef.current.lat, myLocationRef.current.lng)) {
            return myLocationRef.current;
        }

        // 2. OS hardware last-known position (<50ms, works offline/indoors)
        try {
            const osCached = await Location.getLastKnownPositionAsync({ maxAge: 300_000 });
            if (osCached && hasValidCoords(osCached.coords.latitude, osCached.coords.longitude)) {
                const coords = { lat: osCached.coords.latitude, lng: osCached.coords.longitude };
                myLocationRef.current = coords;
                setMyLocation(coords);
                saveLastKnownLocation(coords);
                return coords;
            }
        } catch {}

        // 3. Fast Balanced fix with a 2.5s timeout so SMS dispatch is never blocked
        try {
            const quickFix = await Promise.race([
                Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced }),
                new Promise<null>((resolve) => setTimeout(() => resolve(null), 2500)),
            ]);
            if (quickFix && hasValidCoords(quickFix.coords.latitude, quickFix.coords.longitude)) {
                const coords = { lat: quickFix.coords.latitude, lng: quickFix.coords.longitude };
                myLocationRef.current = coords;
                setMyLocation(coords);
                saveLastKnownLocation(coords);
                return coords;
            }
        } catch {}

        // 4. Persisted AsyncStorage fallback
        try {
            const stored = await getLastKnownLocation();
            if (stored && hasValidCoords(stored.lat, stored.lng)) {
                myLocationRef.current = stored;
                setMyLocation(stored);
                return stored;
            }
        } catch {}

        return null;
    }, []);

    const handleCheckIn = async (member: FamilyMember3D) => {
        const isSelf = member.memberUserId === user?.id || member.id === user?.id;
        const targetUserId = member.memberUserId || member.id;

        // 1. If self-target, do not trigger an alarm on self
        if (isSelf) {
            showToast({
                message: 'You cannot send a check-in prompt to yourself. Select a family member.',
                type: 'info',
            });
            return;
        }

        const resolvedCoords = await resolveBestCoordinatesForSMS();
        const activeLat = resolvedCoords?.lat;
        const activeLng = resolvedCoords?.lng;

        // 2. Alert member via SMS
        let smsResult: any = null;
        if (member.phone) {
            try {
                smsResult = await sendCheckInSMSToMember({
                    senderName: userProfile?.name || 'Family Member',
                    senderPhone: userProfile?.phone,
                    recipientName: member.name,
                    recipientPhone: member.phone,
                    lat: activeLat,
                    lng: activeLng,
                });
            } catch (smsErr) {
                console.warn('[CheckIn] SMS dispatch error:', smsErr);
            }
        }

        // 3. Broadcast live check-in request and push notification if paired
        if (member.memberUserId) {
            try {
                await supabase.channel('family-broadcast').send({
                    type: 'broadcast',
                    event: 'checkin_request',
                    payload: {
                        from_user_id: user?.id,
                        from_name: userProfile?.name || 'Family Circle',
                        from_avatar: userProfile?.avatar_url,
                        from_phone: userProfile?.phone || null,
                        from_lat: activeLat,
                        from_lng: activeLng,
                        to_member_id: targetUserId,
                        to_user_id: targetUserId,
                        to_row_id: member.id,
                        to_name: member.name,
                        to_phone: member.phone,
                        is_test: false,
                        sent_at: new Date().toISOString(),
                    },
                });
                Vibration.vibrate(60);

                // Dispatch APNs Time-Sensitive push to wake locked screen / closed app
                sendEmergencyPushNotification(
                    [member.memberUserId],
                    '⚠️ EMERGENCY ALERT: ARE YOU SAFE?',
                    `${userProfile?.name || 'Family Circle'} asked: Are you safe? Tap immediately to confirm your status.`,
                    'checkin',
                    userProfile?.name || 'Family Circle',
                    activeLat,
                    activeLng
                ).catch(() => { });
            } catch (e) {
                console.warn('[CheckIn] Send error:', e);
            }
        }

        const methodTag = smsResult?.method === 'supabase-api'
            ? ' (via Cloud SMS - 0 load)'
            : smsResult?.method === 'direct-sms'
                ? ' (via SIM direct SMS)'
                : '';
        showToast({
            message: member.phone
                ? `Safety check & SMS sent to ${member.name}${methodTag}`
                : `Safety check prompt sent to ${member.name}`,
            type: 'success',
        });
    };

    const handleSendSMSCheckIn = async (member: FamilyMember3D) => {
        const resolvedCoords = await resolveBestCoordinatesForSMS();
        sendCheckInSMSToMember({
            senderName: userProfile?.name || 'Family Member',
            senderPhone: userProfile?.phone,
            recipientName: member.name,
            recipientPhone: member.phone || '',
            lat: resolvedCoords?.lat,
            lng: resolvedCoords?.lng,
        });
    };

    const startTurnByTurnNavigation = async (
        toCoords: { latitude: number; longitude: number },
        destinationLabel: string,
        targetMemberId?: string
    ) => {
        if (!myLocation) {
            showToast({ message: 'Getting your current location...', type: 'info' });
            return;
        }

        try {
            showToast({ message: `Calculating route to ${destinationLabel}...`, type: 'info' });
            const route = await getTurnByTurnRoute(
                { latitude: myLocation.lat, longitude: myLocation.lng },
                toCoords,
                destinationLabel,
                targetMemberId
            );

            setNavigationRoute(route);
            setCurrentNavStepIndex(0);
            setRemainingDistance(route.distance);

            // Fit map bounds to show route
            const allLats = (route.coordinates || []).map((c) => c.latitude);
            const allLngs = (route.coordinates || []).map((c) => c.longitude);
            const minLat = Math.min(...allLats, myLocation.lat, toCoords.latitude);
            const maxLat = Math.max(...allLats, myLocation.lat, toCoords.latitude);
            const minLng = Math.min(...allLngs, myLocation.lng, toCoords.longitude);
            const maxLng = Math.max(...allLngs, myLocation.lng, toCoords.longitude);

            mapRef.current?.animateToRegion?.({
                latitude: (minLat + maxLat) / 2,
                longitude: (minLng + maxLng) / 2,
                latitudeDelta: Math.max(0.008, (maxLat - minLat) * 1.5),
                longitudeDelta: Math.max(0.008, (maxLng - minLng) * 1.5),
            }, 800);

            // Collapse card slightly to give full focus to in-map route
            collapseCard();

            showToast({
                message: route.isOffline
                    ? `🧭 Offline Compass Route (${formatDistance(route.distance)})`
                    : `📍 Live Road Navigation (${formatDistance(route.distance)} • ${formatDuration(route.duration)})`,
                type: 'success',
            });
        } catch (e) {
            console.warn('[Navigation] Route error:', e);
            showToast({ message: 'Could not calculate navigation route.', type: 'error' });
        }
    };

    const handleNavigateToMember = (member: FamilyMember3D) => {
        if (!myLocation) {
            showToast({ message: 'Getting your current location...', type: 'info' });
            return;
        }

        showAlert({
            title: `Navigate to ${member.name}`,
            message: `Start in-map turn-by-turn route to ${member.name}? Works online or offline during outages.`,
            type: 'info',
            buttons: [
                {
                    text: `Navigate to ${member.name}`,
                    onPress: () => startTurnByTurnNavigation(
                        { latitude: member.latitude, longitude: member.longitude },
                        member.name,
                        member.id
                    ),
                },
                {
                    text: 'Nearest Evacuation Shelter',
                    onPress: () => handleNavigateToNearestShelter(member),
                },
                { text: 'Cancel', style: 'cancel' },
            ],
        });
    };

    const handleNavigateToNearestShelter = async (member?: FamilyMember3D) => {
        if (!myLocation) {
            showToast({ message: 'Getting your current location...', type: 'info' });
            return;
        }

        try {
            const cachedPois = await AsyncStorage.getItem('OFFLINE_SAFETY_POIS_GEOJSON');
            const geo = cachedPois ? JSON.parse(cachedPois) : INITIAL_SAFETY_GEOJSON;
            const shelters = (geo.features || []).filter(
                (f: any) => f.properties?.category === 'evacuation'
            );

            if (shelters.length > 0) {
                let closest = shelters[0];
                let minDistance = 999999;
                shelters.forEach((s: any) => {
                    const [sLng, sLat] = s.geometry.coordinates;
                    const dist = Math.hypot(sLat - myLocation.lat, sLng - myLocation.lng);
                    if (dist < minDistance) {
                        minDistance = dist;
                        closest = s;
                    }
                });

                const [cLng, cLat] = closest.geometry.coordinates;
                const shelterName = closest.properties?.name || 'Evacuation Center';

                await startTurnByTurnNavigation(
                    { latitude: cLat, longitude: cLng },
                    shelterName
                );
                return;
            }
        } catch (e) {
            console.warn('[Evacuation] Shelter lookup failed:', e);
        }

        showToast({ message: 'No cached evacuation shelters found nearby.', type: 'warning' });
    };

    const handleCallMember = (phone: string, name: string) => {
        if (!phone) {
            showAlert({ title: 'No Phone Number', message: `No phone number on record for ${name}.`, type: 'warning' });
            return;
        }
        Linking.openURL(`tel:${phone}`);
    };

    const handleSendOfflineSMS = async (phone: string, name: string) => {
        if (!phone) {
            showAlert({ title: 'No Phone Number', message: `No phone number on record for ${name}.`, type: 'warning' });
            return;
        }
        const resolvedCoords = await resolveBestCoordinatesForSMS();
        sendLoudPingSMSToMember({
            senderName: userProfile?.name || 'Family Member',
            senderPhone: userProfile?.phone,
            recipientName: name,
            recipientPhone: phone,
            lat: resolvedCoords?.lat,
            lng: resolvedCoords?.lng,
        });
    };

    const handleLoudPing = async (member: FamilyMember3D) => {
        const isSelf = member.memberUserId === user?.id || member.id === user?.id;
        const targetUserId = member.memberUserId || member.id;

        // 1. If self-target, do not trigger a loud ping alarm on self
        if (isSelf) {
            showToast({
                message: 'You cannot trigger a loud ping alarm on yourself. Select a family member.',
                type: 'info',
            });
            return;
        }

        const resolvedCoords = await resolveBestCoordinatesForSMS();
        const activeLat = resolvedCoords?.lat;
        const activeLng = resolvedCoords?.lng;

        // 2. Alert member via SMS
        let smsResult: any = null;
        if (member.phone) {
            try {
                smsResult = await sendLoudPingSMSToMember({
                    senderName: userProfile?.name || 'Family Member',
                    senderPhone: userProfile?.phone,
                    recipientName: member.name,
                    recipientPhone: member.phone,
                    lat: activeLat,
                    lng: activeLng,
                });
            } catch (smsErr) {
                console.warn('[LoudPing] SMS dispatch error:', smsErr);
            }
        }

        // 3. Broadcast live loud ping and push notification if paired
        if (member.memberUserId) {
            try {
                await supabase.channel('family-broadcast').send({
                    type: 'broadcast',
                    event: 'loud_ping',
                    payload: {
                        from_user_id: user?.id,
                        from_name: userProfile?.name || 'Family Circle',
                        from_avatar: userProfile?.avatar_url,
                        from_phone: userProfile?.phone || null,
                        to_member_id: targetUserId,
                        to_user_id: targetUserId,
                        to_row_id: member.id,
                        to_name: member.name,
                        to_phone: member.phone,
                        is_test: false,
                        sent_at: new Date().toISOString(),
                    },
                });
                Vibration.vibrate([0, 500, 200, 500, 200, 1000]);

                // Dispatch APNs Time-Sensitive push to wake locked screen / closed app
                sendEmergencyPushNotification(
                    [member.memberUserId],
                    '🚨 EMERGENCY ALERT (LOUD PING)',
                    `${userProfile?.name || 'Family Circle'} triggered an emergency loud alarm on your phone! Tap to open alert box.`,
                    'loud_ping',
                    userProfile?.name || 'Family Circle'
                ).catch(() => { });
            } catch (e) {
                console.warn('[LoudPing] Error:', e);
            }
        }

        const methodTag = smsResult?.method === 'supabase-api'
            ? ' via Cloud SMS (0 cellular load needed)'
            : smsResult?.method === 'direct-sms'
                ? ' via SIM direct SMS (offline fallback)'
                : '';
        showAlert({
            title: 'Loud Emergency Ping & SMS Sent',
            message: member.phone
                ? `Triggered high-priority alarm sound and sent urgent SMS alert to ${member.name}${methodTag}.`
                : `Triggered high-priority alarm sound on ${member.name}'s phone.`,
            type: 'warning',
            buttons: [
                ...(member.phone ? [{
                    text: 'Re-send SMS',
                    onPress: () => sendLoudPingSMSToMember({
                        senderName: userProfile?.name || 'Family Member',
                        senderPhone: userProfile?.phone,
                        recipientName: member.name,
                        recipientPhone: member.phone || '',
                        lat: activeLat,
                        lng: activeLng,
                    }),
                }] : []),
                { text: 'OK', style: 'cancel' },
            ],
        });
    };

    const handleTriggerSOS = async () => {
        if (!user?.id || isTriggeringSOSRef.current) return;
        isTriggeringSOSRef.current = true;
        Vibration.vibrate([0, 600, 200, 600, 200, 1000]);

        try {
            const resolvedCoords = await resolveBestCoordinatesForSMS();
            const activeLat = resolvedCoords?.lat;
            const activeLng = resolvedCoords?.lng;

            const event = {
                user_id: user.id,
                lat: activeLat,
                lng: activeLng,
                triggered_at: new Date().toISOString(),
                status: 'active',
            };

            deferOwnSOSModalForAlertRef.current = true;
            setIsMarkedSafe(false);
            const activeStatus = await recordOwnActiveSOS(user.id, {
                source: 'manual',
                triggeredAt: event.triggered_at,
                lat: activeLat,
                lng: activeLng,
            });
            setOwnActiveSOS(activeStatus);

            try {
                const { error } = await supabase.from('sos_events').insert(event);
                if (resolvedCoords) {
                    await supabase.from('tracker').upsert({
                        user_id: user.id,
                        lat: resolvedCoords.lat,
                        lng: resolvedCoords.lng,
                        updated_at: new Date().toISOString(),
                    }, { onConflict: 'user_id' });
                }
                if (error) {
                    await queueSOSEvent(event);
                }
            } catch (e) {
                await queueSOSEvent(event);
            }

            // Instant Realtime Peer Broadcast strictly to paired family circle members
            try {
                const targetFamilyUserIds = familyLocations
                    .map((m: any) => m.member_user_id)
                    .filter(Boolean);

                await supabase.channel('family-broadcast').send({
                    type: 'broadcast',
                    event: 'sos_alert',
                    payload: {
                        from_user_id: user.id,
                        from_name: userProfile?.name || 'Family Member',
                        from_avatar: userProfile?.avatar_url || null,
                        from_phone: userProfile?.phone || null,
                        lat: activeLat,
                        lng: activeLng,
                        battery: userBattery,
                        target_family_user_ids: targetFamilyUserIds,
                        triggered_at: new Date().toISOString(),
                    },
                });

                // Dispatch APNs Time-Sensitive push to wake locked screen / closed app
                if (targetFamilyUserIds.length > 0) {
                    sendEmergencyPushNotification(
                        targetFamilyUserIds,
                        '🚨 EMERGENCY SOS ALERT!',
                        `${userProfile?.name || 'A family member'} broadcasted an emergency SOS! Tap to open live distress map.`,
                        'sos',
                        userProfile?.name || 'Family Member',
                        activeLat,
                        activeLng,
                        userBattery
                    ).catch(() => { });
                }
            } catch (e) {
                console.warn('[FamilyTracker] Broadcast SOS error:', e);
            }

            // Dispatch emergency SMS to all family members
            let smsResult: any = null;
            try {
                const customRecipients = familyLocations
                    .map((m: any) => m.phone || m.member?.phone)
                    .filter(Boolean);
                const customRecipientNames = familyLocations
                    .map((m: any) => m.name || m.member?.name || 'Family Member')
                    .filter(Boolean);

                smsResult = await sendEmergencySMSToFamily({
                    senderName: userProfile?.name || 'Family Member',
                    senderPhone: userProfile?.phone,
                    senderId: user.id,
                    lat: activeLat,
                    lng: activeLng,
                    battery: userBattery,
                    customRecipients: customRecipients.length > 0 ? customRecipients : undefined,
                    customRecipientNames: customRecipientNames.length > 0 ? customRecipientNames : undefined,
                });
            } catch (smsErr) {
                console.warn('[FamilyTracker] SMS dispatch error:', smsErr);
            }

            const smsMethodTag = smsResult?.method === 'supabase-api'
                ? ' (via SMS Gateway Webhook - 0 load needed)'
                : smsResult?.method === 'direct-sms'
                    ? ' (via SIM direct SMS fallback)'
                    : '';
            const smsRecipientText = smsResult?.recipientNames?.length > 0
                ? ` and individual SMS distress messages have been sent to ${smsResult.recipientNames.join(', ')}${smsMethodTag}`
                : smsResult?.error
                    ? ` (${smsResult.error})`
                    : '';

            const localSOSAlert: ActiveSOSDanger = {
                id: user.id,
                userId: user.id,
                name: userProfile?.name || 'You',
                phone: userProfile?.phone || null,
                avatarUrl: userProfile?.avatar_url || null,
                lat: activeLat || 0,
                lng: activeLng || 0,
                battery: userBattery,
                triggeredAt: new Date().toISOString(),
                relationship: 'You',
            };
            setActiveSOSAlerts((prev) => [localSOSAlert, ...prev.filter((a) => a.userId !== user.id)]);
            setDismissedSOSIds((prev) => prev.filter((id) => id !== user.id));

            showAlert({
                title: '🚨 SOS & SMS BROADCASTED!',
                message: `Emergency alert${smsRecipientText} with live GPS coordinates (${activeLat ? activeLat.toFixed(4) : 'Pending'}, ${activeLng ? activeLng.toFixed(4) : 'Pending'}) and battery level (${Math.round(userBattery * 100)}%) has been sent to your family circle and emergency responders.`,
                type: 'error',
                buttons: [
                    {
                        text: 'Call 911 Emergency',
                        onPress: () => Linking.openURL('tel:911'),
                    },
                    ...(smsResult?.recipients?.length > 0 ? [{
                        text: 'Re-send SMS',
                        onPress: () => sendEmergencySMSToFamily({
                            senderName: userProfile?.name || 'Family Member',
                            senderPhone: userProfile?.phone,
                            senderId: user.id,
                            lat: activeLat,
                            lng: activeLng,
                            battery: userBattery,
                        }),
                    }] : []),
                    {
                        text: 'OK',
                        style: 'cancel',
                        onPress: () => {
                            deferOwnSOSModalForAlertRef.current = false;
                            if (!ownSOSDismissedVisitRef.current) {
                                setShowOwnSOSSafeModal(true);
                            }
                        },
                    },
                ],
            });
        } finally {
            deferOwnSOSModalForAlertRef.current = false;
            // Re-enable trigger after 5 seconds to prevent spam
            setTimeout(() => {
                isTriggeringSOSRef.current = false;
            }, 5000);
        }
    };

    const handleMarkSafe = async () => {
        const isSelfCurrentlyInSOS = Boolean(
            user?.id && activeSOSAlerts.some((a) => a.userId === user.id)
        );
        const nextState = isSelfCurrentlyInSOS ? true : !isMarkedSafe;
        setIsMarkedSafe(nextState);

        if (nextState) {
            if (isSelfCurrentlyInSOS && user?.id) {
                await resolveOwnActiveSOS({
                    userId: user.id,
                    senderName: userProfile?.name || user?.user_metadata?.name,
                    lat: myLocation?.lat,
                    lng: myLocation?.lng,
                });
                setOwnActiveSOS(null);
                setShowOwnSOSSafeModal(false);
            }
            setActiveSOSAlerts((prev) => prev.filter((a) => a.userId !== user?.id));
            setDismissedSOSIds((prev) => prev.filter((id) => id !== user?.id));
        }

        if (myLocation && user?.id && !nextState) {
            try {
                await supabase.from('tracker').upsert({
                    user_id: user.id,
                    lat: myLocation.lat,
                    lng: myLocation.lng,
                    updated_at: new Date().toISOString(),
                }, { onConflict: 'user_id' });
            } catch (e) {
                console.warn('[MarkSafe] Sync error:', e);
            }
        }

        showToast({
            message: isSelfCurrentlyInSOS
                ? '✅ Marked Safe! Danger zone & SOS alert cleared for your family.'
                : nextState
                    ? 'Reassurance badge posted to your family map.'
                    : 'Safe status updated.',
            type: 'success',
        });
    };

    return (
        <View style={styles.container}>
            {/* Floating Offline Notification Banner */}
            {!isLocalOnline && (
                <View style={[styles.floatingOfflineBanner, { top: insets.top + 8 }]}>
                    <View style={styles.offlinePulseDot} />
                    <Ionicons name="cloud-offline" size={13} color="#FFFFFF" />
                    <Text style={styles.floatingOfflineText} numberOfLines={1}>
                        Offline • Data {formatFromAgo(lastFetchTimestamp)} • Live GPS Active
                    </Text>
                </View>
            )}

            {/* Animated Emergency SOS Danger Alert Banner */}
            {renderedSOSAlert && (
                <Animated.View
                    style={[
                        styles.dangerAlertBanner,
                        {
                            top: insets.top + (isLocalOnline ? 12 : 52),
                            opacity: dangerBannerOpacity,
                            transform: [
                                { translateY: dangerBannerAnim },
                                { scale: dangerPulseAnim },
                            ],
                        },
                    ]}
                >
                    <View style={styles.dangerAlertHeaderRow}>
                        <View style={styles.dangerTitleGroup}>
                            <Animated.View
                                style={{
                                    transform: [
                                        {
                                            rotate: dangerSirenRotate.interpolate({
                                                inputRange: [-1, 0, 1],
                                                outputRange: ['-16deg', '0deg', '16deg'],
                                            }),
                                        },
                                    ],
                                }}
                            >
                                <Ionicons name="warning" size={20} color="#FFFFFF" />
                            </Animated.View>
                            <Text style={styles.dangerAlertHeading}>
                                {renderedSOSAlert.relationship === 'You' ? '🚨 YOUR SOS IS ACTIVE' : '🚨 FAMILY MEMBER IN DANGER!'}
                            </Text>
                        </View>
                        <TouchableOpacity
                            onPress={() => setDismissedSOSIds((prev) => [...prev, renderedSOSAlert.id])}
                            style={styles.dangerDismissBtn}
                            hitSlop={{ top: 12, bottom: 12, left: 12, right: 12 }}
                        >
                            <Ionicons name="close" size={18} color="#FECACA" />
                        </TouchableOpacity>
                    </View>

                    <View style={styles.dangerMemberRow}>
                        <View style={styles.dangerAvatarBadge}>
                            {renderedSOSAlert.avatarUrl ? (
                                <Image source={{ uri: renderedSOSAlert.avatarUrl }} style={styles.dangerAvatarImg} />
                            ) : (
                                <View style={styles.dangerAvatarFallback}>
                                    <Text style={styles.dangerAvatarInitial}>
                                        {renderedSOSAlert.name ? renderedSOSAlert.name.charAt(0).toUpperCase() : '?'}
                                    </Text>
                                </View>
                            )}
                            <View style={styles.dangerSirenMiniBadge}>
                                <Ionicons name="flame" size={10} color="#FFFFFF" />
                            </View>
                        </View>

                        <View style={styles.dangerInfoCol}>
                            <Text style={styles.dangerMemberName} numberOfLines={1}>
                                {renderedSOSAlert.name} {renderedSOSAlert.relationship === 'You' ? '(You)' : ''}
                            </Text>
                            <Text style={styles.dangerMetaText} numberOfLines={1}>
                                ⚠️ SOS Active • {formatFromAgo(renderedSOSAlert.triggeredAt)}
                                {renderedSOSAlert.battery != null && renderedSOSAlert.battery > 0
                                    ? ` • 🔋 ${Math.round(renderedSOSAlert.battery > 1 ? renderedSOSAlert.battery : renderedSOSAlert.battery * 100)}%`
                                    : ''}
                            </Text>
                        </View>
                    </View>

                    <View style={styles.dangerActionsRow}>
                        <TouchableOpacity
                            style={styles.dangerActionBtnLocate}
                            activeOpacity={0.8}
                            onPress={() => {
                                if (renderedSOSAlert.lat && renderedSOSAlert.lng) {
                                    focusOnMember(renderedSOSAlert.lat, renderedSOSAlert.lng, renderedSOSAlert.userId, renderedSOSAlert.name, renderedSOSAlert.triggeredAt);
                                }
                            }}
                        >
                            <Ionicons name="locate" size={16} color="#FFFFFF" />
                            <Text style={styles.dangerActionBtnLocateText}>Locate</Text>
                        </TouchableOpacity>

                        {renderedSOSAlert.relationship === 'You' ? (
                            <TouchableOpacity
                                style={styles.dangerActionBtnSafe}
                                activeOpacity={0.85}
                                onPress={() => setShowOwnSOSSafeModal(true)}
                            >
                                <Ionicons name="shield-checkmark" size={16} color="#FFFFFF" />
                                <Text style={styles.dangerActionBtnSafeText}>I'm Safe</Text>
                            </TouchableOpacity>
                        ) : (
                            <>
                                <TouchableOpacity
                                    style={styles.dangerActionBtnRoute}
                                    activeOpacity={0.85}
                                    onPress={() => {
                                        if (renderedSOSAlert.lat && renderedSOSAlert.lng) {
                                            startTurnByTurnNavigation(
                                                { latitude: renderedSOSAlert.lat, longitude: renderedSOSAlert.lng },
                                                renderedSOSAlert.name,
                                                renderedSOSAlert.userId
                                            );
                                        }
                                    }}
                                >
                                    <Ionicons name="navigate" size={16} color="#DC2626" />
                                    <Text style={styles.dangerActionBtnRouteText}>Rescue Route</Text>
                                </TouchableOpacity>

                                {renderedSOSAlert.phone ? (
                                    <TouchableOpacity
                                        style={styles.dangerActionBtnCall}
                                        activeOpacity={0.8}
                                        onPress={() => {
                                            if (renderedSOSAlert.phone) {
                                                Linking.openURL(`tel:${renderedSOSAlert.phone}`);
                                            }
                                        }}
                                    >
                                        <Ionicons name="call" size={16} color="#FFFFFF" />
                                        <Text style={styles.dangerActionBtnCallText}>Call</Text>
                                    </TouchableOpacity>
                                ) : null}
                            </>
                        )}
                    </View>
                </Animated.View>
            )}

            {/* Floating Place Arrival/Departure Alert Popup */}
            {placeAlertBanner && !visibleSOSAlert && (
                <Animated.View
                    style={[
                        styles.placePopupCard,
                        {
                            top: insets.top + (isLocalOnline ? 56 : 94),
                            opacity: placeBannerOpacity,
                            transform: [
                                { translateY: placeBannerAnim },
                                { scale: placeBannerScale },
                            ],
                        },
                    ]}
                >
                    <View
                        style={[
                            styles.placePopupIconWrap,
                            { backgroundColor: getPresetForCategory(placeAlertBanner.placeCategory || 'other').color },
                        ]}
                    >
                        <Ionicons
                            name={getPresetForCategory(placeAlertBanner.placeCategory || 'other').icon as any}
                            size={20}
                            color="#FFFFFF"
                        />
                    </View>

                    <View style={styles.placePopupTextCol}>
                        <Text style={styles.placePopupTitle} numberOfLines={1}>
                            {placeAlertBanner.memberName || 'Family Member'}{' '}
                            {placeAlertBanner.eventType === 'left' ? 'left' : 'arrived at'}{' '}
                            {placeAlertBanner.placeLabel}
                        </Text>
                        <Text style={styles.placePopupSub} numberOfLines={1}>
                            {formatFromAgo(new Date(placeAlertBanner.timestampMs).toISOString())} • Circle Place Alert
                        </Text>
                    </View>

                    {typeof placeAlertBanner.lat === 'number' && typeof placeAlertBanner.lng === 'number' && (
                        <TouchableOpacity
                            style={styles.placePopupLocateBtn}
                            activeOpacity={0.8}
                            onPress={() => {
                                focusOnMember(
                                    placeAlertBanner.lat!,
                                    placeAlertBanner.lng!,
                                    placeAlertBanner.userId,
                                    placeAlertBanner.memberName,
                                    new Date(placeAlertBanner.timestampMs).toISOString()
                                );
                                dismissMapPlacePopup();
                            }}
                        >
                            <Text style={styles.placePopupLocateText}>Locate</Text>
                        </TouchableOpacity>
                    )}

                    <TouchableOpacity
                        style={styles.placePopupCloseBtn}
                        onPress={dismissMapPlacePopup}
                        hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                    >
                        <Ionicons name="close" size={16} color="#64748B" />
                    </TouchableOpacity>
                </Animated.View>
            )}

            {!isLocalOnline && (
                <View style={[styles.floatingOfflineBanner, { top: insets.top + 8 }]}>
                    <View style={styles.offlinePulseDot} />
                    <Ionicons name="cloud-offline" size={13} color="#FFFFFF" />
                    <Text style={styles.floatingOfflineText} numberOfLines={1}>
                        Offline • Data {formatFromAgo(lastFetchTimestamp)} • Live GPS Active
                    </Text>
                </View>
            )}

            {/* Map */}
            {loading ? (
                <View style={styles.mapPlaceholder}>
                    <ActivityIndicator size="large" color={Colors.tracker} />
                    <Text style={styles.loadingText}>Getting your location...</Text>
                </View>
            ) : (
                <FamilyMap3D
                    ref={mapRef}
                    members={enrichedMembers3D}
                    familyHomes={familyHomes}
                    savedPlaces={savedPlaces}
                    onPressHome={(home) => {
                        const myNameOrLabel = home.isSelf ? 'My Home' : home.label;
                        const addrText = home.address || `${home.latitude.toFixed(5)}, ${home.longitude.toFixed(5)}`;
                        const buttons: any[] = [
                            { text: 'Close', style: 'cancel' },
                        ];
                        if (home.isSelf) {
                            buttons.push({
                                text: 'Change Home',
                                onPress: () => setShowHomeModal(true),
                            });
                        }
                        if (myLocation && (!home.isSelf || calculateDistanceMeters(myLocation.lat, myLocation.lng, home.latitude, home.longitude) > 40)) {
                            buttons.push({
                                text: 'Directions',
                                onPress: () =>
                                    startTurnByTurnNavigation(
                                        { latitude: home.latitude, longitude: home.longitude },
                                        myNameOrLabel,
                                        `home-${home.userId}`
                                    ),
                            });
                        }
                        showAlert({
                            title: `🏠 ${myNameOrLabel}`,
                            message: addrText,
                            type: 'info',
                            buttons,
                        });
                    }}
                    onPressPlace={(place) => {
                        const buttons: any[] = [
                            { text: 'Close', style: 'cancel' },
                        ];
                        if (user?.id) {
                            buttons.push({
                                text: 'Delete',
                                style: 'destructive',
                                onPress: async () => {
                                    await deleteUserPlace(user.id, place.id);
                                    refreshSavedPlaces();
                                    showToast({ message: `Removed ${place.label}`, type: 'info' });
                                },
                            });
                        }
                        if (myLocation) {
                            buttons.push({
                                text: 'Directions',
                                onPress: () =>
                                    startTurnByTurnNavigation(
                                        { latitude: place.latitude, longitude: place.longitude },
                                        place.label,
                                        `place-${place.id}`
                                    ),
                            });
                        }
                        showAlert({
                            title: place.label,
                            message: place.address || `${place.latitude.toFixed(5)}, ${place.longitude.toFixed(5)}`,
                            type: 'info',
                            buttons,
                        });
                    }}
                    onCameraCenterChange={(lat, lng) => {
                        setMapCenterCoords({ latitude: lat, longitude: lng });
                    }}
                    selectedMemberId={selectedMemberId}
                    navigationRoute={navigationRoute}
                    onSelectMember={(m) => {
                        if (m) {
                            setSelectedMemberId(m.id);
                            peekMemberSheet();
                        } else {
                            setSelectedMemberId(null);
                            expandCard();
                        }
                    }}
                    onCancelFocus={() => {
                        setSelectedMemberId(null);
                        setNavigationRoute(null);
                        expandCard();
                    }}
                    onMapInteraction={collapseCard}
                    showMemberStrip={false}
                    isWeatherVisible={isWeatherVisible}
                    onToggleWeather={toggleWeather}
                    weatherMode={weatherMode}
                    activeTileUrl={activeTileUrl}
                    windSpeedMs={currentWindSpeedMs}
                    windDirectionDeg={currentWindDirectionDeg}
                />
            )}

            {/* In-Map Turn-by-Turn Navigation HUD (Online/Offline) */}
            {navigationRoute && (
                <TurnByTurnHUD
                    route={navigationRoute}
                    currentStepIndex={currentNavStepIndex}
                    remainingDistanceMeters={remainingDistance || navigationRoute.distance}
                    onExitNavigation={() => {
                        setNavigationRoute(null);
                        setCurrentNavStepIndex(0);
                    }}
                    onNextStep={() => {
                        if (navigationRoute.steps && currentNavStepIndex < navigationRoute.steps.length - 1) {
                            setCurrentNavStepIndex((i) => i + 1);
                        }
                    }}
                    onPrevStep={() => {
                        if (currentNavStepIndex > 0) {
                            setCurrentNavStepIndex((i) => i - 1);
                        }
                    }}
                    onRecalculate={() => {
                        if (navigationRoute && myLocation) {
                            startTurnByTurnNavigation(navigationRoute.to, navigationRoute.label, navigationRoute.targetMemberId);
                        }
                    }}
                />
            )}

            {/* Bottom Card */}
            <Animated.View
                style={[
                    styles.bottomCard,
                    {
                        transform: [{ translateY: sheetTranslateY }],
                        paddingBottom: Math.max(insets.bottom, 16) + Spacing.xs,
                    },
                ]}
                onLayout={(e) => {
                    const h = e.nativeEvent.layout.height;
                    if (h > 0 && Math.abs(h - cardHeight) > 2) {
                        setCardHeight(h);
                    }
                }}
            >
                {/* Draggable Middle Gray Handle & Header */}
                <View
                    style={styles.cardHeaderHandle}
                    onLayout={(e) => {
                        const h = e.nativeEvent.layout.height;
                        if (h > 0 && Math.abs(h - headerHandleHeight) > 2) {
                            setHeaderHandleHeight(h);
                        }
                    }}
                    {...sheetPanResponder.panHandlers}
                >
                    <View
                        style={[
                            styles.handleBar,
                            isDraggingSheet && styles.handleBarActive,
                        ]}
                    />
                    <View style={styles.cardHeaderRow}>
                        <View style={styles.cardHeaderLeft}>
                            <View style={[
                                styles.statusPulse,
                                { backgroundColor: isCollapsed && selectedMemberStatus ? selectedMemberStatus.color : Colors.tracker }
                            ]} />
                            <Text style={styles.cardHeaderTitle} numberOfLines={1}>
                                {navigationRoute
                                    ? `Navigating • ${navigationRoute.label}`
                                    : 'Family Members'}
                            </Text>
                            <View style={styles.countBadge}>
                                <Text style={styles.countBadgeText}>
                                    {familyLocations.length + (myLocation ? 1 : 0)}
                                </Text>
                            </View>
                        </View>

                        <View style={styles.cardHeaderRight}>
                            <Text style={styles.collapseHintText}>
                                {sheetMode === 'expanded'
                                    ? (selectedMember ? 'Swipe Down' : 'Expand Map')
                                    : (navigationRoute ? 'Controls' : selectedMember ? 'More Actions' : 'Show List')}
                            </Text>
                            <Ionicons
                                name={sheetMode === 'expanded' ? 'chevron-down' : 'chevron-up'}
                                size={18}
                                color={Colors.textMuted}
                            />
                        </View>
                    </View>
                </View>

                {/* If navigating: dedicated Turn-by-Turn Bottom Controls */}
                {navigationRoute ? (
                    <View style={styles.navBottomBar}>
                        <View style={styles.navBottomInfo}>
                            <View style={styles.navDestRow}>
                                <View style={styles.navDestIconCircle}>
                                    <Ionicons name="navigate" size={18} color="#10B981" />
                                </View>
                                <View style={{ flex: 1 }}>
                                    <Text style={styles.navDestTitle} numberOfLines={1}>
                                        {navigationRoute.label}
                                    </Text>
                                    <Text style={styles.navDestSub}>
                                        {formatDistance(remainingDistance || navigationRoute.distance)} remaining • {navigationRoute.isOffline ? 'Offline Compass Guidance' : 'Live Road Guidance'}
                                    </Text>
                                </View>
                            </View>
                        </View>

                        <View style={styles.navActionRow}>
                            <TouchableOpacity
                                style={styles.navRecenterBtn}
                                onPress={() => {
                                    if (myLocation) {
                                        mapRef.current?.animateToRegion?.({
                                            latitude: myLocation.lat,
                                            longitude: myLocation.lng,
                                            latitudeDelta: 0.006,
                                            longitudeDelta: 0.006,
                                        }, 600);
                                    }
                                }}
                                activeOpacity={0.8}
                            >
                                <Ionicons name="locate" size={17} color="#FFFFFF" />
                                <Text style={styles.navRecenterText}>My Position</Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={styles.navRecalculateBtn}
                                onPress={() => {
                                    if (navigationRoute && myLocation) {
                                        startTurnByTurnNavigation(navigationRoute.to, navigationRoute.label, navigationRoute.targetMemberId);
                                    }
                                }}
                                activeOpacity={0.8}
                            >
                                <Ionicons name="refresh" size={16} color="#38BDF8" />
                                <Text style={styles.navRecalculateText}>Reroute</Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={styles.navEndBtn}
                                onPress={() => {
                                    setNavigationRoute(null);
                                    setCurrentNavStepIndex(0);
                                }}
                                activeOpacity={0.8}
                            >
                                <Ionicons name="stop-circle" size={17} color="#EF4444" />
                                <Text style={styles.navEndText}>End</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                ) : selectedMember3D ? (
                    <FamilyActionSheet
                        member={selectedMember3D}
                        isSelf={selectedMemberId === user?.id}
                        isOnline={selectedMemberStatus?.isActive ?? true}
                        isLocalOnline={isLocalOnline}
                        myLocation={myLocation}
                        userBattery={userBattery}
                        onSafeCheckLayout={(bottomY: number) => {
                            if (bottomY > 0 && Math.abs(bottomY - safeCheckBottomY) > 2) {
                                setSafeCheckBottomY(bottomY);
                            }
                        }}
                        onClose={() => {
                            setSelectedMemberId(null);
                            setNavigationRoute(null);
                            expandCard();
                        }}
                        onCheckIn={handleCheckIn}
                        onSendSMSCheckIn={handleSendSMSCheckIn}
                        onNavigateToMember={handleNavigateToMember}
                        onCallMember={handleCallMember}
                        onSendOfflineSMS={handleSendOfflineSMS}
                        onLoudPing={handleLoudPing}
                        onTriggerSOS={handleTriggerSOS}
                        onMarkSafe={handleMarkSafe}
                        isMarkedSafe={isMarkedSafe}
                    />
                ) : (
                    <>
                        <View style={styles.legend}>
                            <TouchableOpacity
                                style={[
                                    styles.legendItem,
                                    !selectedMemberId && styles.legendItemActive,
                                ]}
                                onPress={() => {
                                    setSelectedMemberId(null);
                                    setNavigationRoute(null);
                                    if (myLocation) {
                                        mapRef.current?.animateToRegion?.({
                                            latitude: myLocation.lat,
                                            longitude: myLocation.lng,
                                            latitudeDelta: 0.02,
                                            longitudeDelta: 0.02,
                                        }, 600);
                                    }
                                }}
                                activeOpacity={0.7}
                            >
                                <Ionicons
                                    name="people"
                                    size={14}
                                    color={!selectedMemberId ? Colors.tracker : Colors.textMuted}
                                />
                                <Text style={[
                                    styles.legendText,
                                    !selectedMemberId && styles.legendTextActive,
                                ]}>All</Text>
                            </TouchableOpacity>

                            <TouchableOpacity
                                style={[
                                    styles.legendItem,
                                    selectedMemberId === user?.id && styles.legendItemActive,
                                ]}
                                onPress={() => focusOnMember(myLocation?.lat, myLocation?.lng, user?.id, 'You', new Date().toISOString())}
                                activeOpacity={0.7}
                            >
                                <View style={[styles.dot, { backgroundColor: isMarkedSafe ? '#16A34A' : Colors.sos }]} />
                                <Text style={[
                                    styles.legendText,
                                    selectedMemberId === user?.id && styles.legendTextActive,
                                ]}>You {isMarkedSafe ? '✓' : ''}</Text>
                                <View style={styles.legendLiveBadge}>
                                    <Text style={styles.legendLiveText}>LIVE</Text>
                                </View>
                            </TouchableOpacity>
                        </View>

                        {/* Family List (Active members first, sorted by last active time) */}
                        <FlatList
                            horizontal
                            showsHorizontalScrollIndicator={false}
                            data={sortedFamilyMembers}
                            extraData={{ homeNowTick, homeDwellMap, placeDwellMap, memberActivityMap }}
                            keyExtractor={(item) => item.id}
                            contentContainerStyle={styles.familyList}
                            renderItem={({ item, index }) => {
                                const isSelected = selectedMemberId === item.id;
                                const hasLocation = hasValidCoords(item.lat, item.lng);
                                const hasLocationOrHeartbeat = hasLocation || Boolean(item.updated_at);
                                const status = getTrackingStatus(item.updated_at, hasLocationOrHeartbeat);
                                const rawBattery = item.battery;
                                const batteryPct = rawBattery != null && rawBattery >= 0
                                    ? Math.round(rawBattery > 1 ? rawBattery : rawBattery * 100)
                                    : null;
                                const speedKmh = item.speed && item.speed > 0.8 ? Math.round(item.speed * 3.6) : null;
                                const matchedSOS = activeSOSAlerts.find(
                                    (a) => (item.member_user_id && a.userId === item.member_user_id) || a.userId === item.id
                                );
                                const isMemberInSOS = Boolean(matchedSOS);

                                return (
                                    <TouchableOpacity
                                        style={[
                                            styles.memberCard,
                                            isSelected && styles.memberCardActive,
                                            isMemberInSOS && styles.memberCardSOS,
                                        ]}
                                        onPress={() => focusOnMember(item.lat, item.lng, item.id, item.name, item.updated_at)}
                                        activeOpacity={0.7}
                                    >
                                        <View style={[
                                            styles.memberAvatar,
                                            { borderColor: isMemberInSOS ? '#DC2626' : MEMBER_COLORS[index % MEMBER_COLORS.length] },
                                            isSelected && styles.memberAvatarActive,
                                            isMemberInSOS && styles.memberAvatarSOS,
                                            !hasLocation && styles.memberAvatarOffline,
                                        ]}>
                                            {item.avatar_url ? (
                                                <Image source={{ uri: item.avatar_url }} style={styles.avatarImg} />
                                            ) : (
                                                <Text style={[styles.avatarText, { color: isMemberInSOS ? '#DC2626' : MEMBER_COLORS[index % MEMBER_COLORS.length] }]}>
                                                    {item.name.charAt(0).toUpperCase()}
                                                </Text>
                                            )}
                                            <View style={[styles.onlineBadge, { backgroundColor: isMemberInSOS ? '#DC2626' : status.color }]}>
                                                {isMemberInSOS && <Ionicons name="warning" size={7} color="#FFFFFF" />}
                                            </View>
                                        </View>
                                        <Text
                                            style={[
                                                styles.memberName,
                                                isSelected && styles.memberNameActive,
                                                isMemberInSOS && styles.memberNameSOS,
                                            ]}
                                            numberOfLines={1}
                                        >
                                            {item.name.split(' ')[0]}
                                        </Text>

                                        {/* Battery Percentage & Charging Health Chip */}
                                        {batteryPct !== null ? (
                                            <View style={[
                                                styles.batteryMiniBadge,
                                                { backgroundColor: item.is_charging ? '#10B98122' : batteryPct <= 20 ? '#EF444418' : batteryPct <= 50 ? '#F59E0B18' : '#10B98118' }
                                            ]}>
                                                <Ionicons
                                                    name={item.is_charging ? 'flash' : batteryPct <= 20 ? 'battery-dead' : batteryPct <= 50 ? 'battery-half' : 'battery-full'}
                                                    size={9}
                                                    color={item.is_charging ? '#059669' : batteryPct <= 20 ? '#EF4444' : batteryPct <= 50 ? '#D97706' : '#10B981'}
                                                />
                                                <Text style={[
                                                    styles.batteryMiniText,
                                                    { color: item.is_charging ? '#047857' : batteryPct <= 20 ? '#EF4444' : batteryPct <= 50 ? '#D97706' : '#047857' }
                                                ]}>
                                                    {batteryPct}%
                                                </Text>
                                            </View>
                                        ) : null}

                                        {/* Live Activity with Premium Icon Badge (Place, Walking, Transport, SOS, Online/Offline) */}
                                        {(() => {
                                            const atHomeSince = homeDwellMap[item.id] ?? null;
                                            const placeDwell = placeDwellMap[item.id] ?? null;
                                            const recentActivity = memberActivityMap[item.member_user_id || item.id] ?? null;
                                            const cardLat = typeof item.lat === 'string' ? parseFloat(item.lat) : item.lat;
                                            const cardLng = typeof item.lng === 'string' ? parseFloat(item.lng) : item.lng;
                                            const cardStatus = getMemberLiveActivityStatus({
                                                userId: item.member_user_id || item.id,
                                                latitude: typeof cardLat === 'number' && !isNaN(cardLat) ? cardLat : undefined,
                                                longitude: typeof cardLng === 'number' && !isNaN(cardLng) ? cardLng : undefined,
                                                accuracyM: item.accuracy,
                                                isSOS: isMemberInSOS,
                                                isOnline: isLocalOnline ? status.isActive : false,
                                                updatedAt: item.updated_at,
                                                speedMs: item.speed,
                                                homeSinceMs: atHomeSince,
                                                placeDwell,
                                                recentActivity,
                                                nowMs: homeNowTick,
                                            });
                                            return (
                                                <View
                                                    style={[
                                                        styles.statusPill,
                                                        isMemberInSOS
                                                            ? styles.statusPillSOS
                                                            : {
                                                                backgroundColor: `${cardStatus.badgeColor}18`,
                                                                borderColor: `${cardStatus.badgeColor}45`,
                                                                borderWidth: 1,
                                                            },
                                                    ]}
                                                >
                                                    <Ionicons
                                                        name={cardStatus.ioniconName as any}
                                                        size={10}
                                                        color={cardStatus.badgeColor}
                                                    />
                                                    <Text
                                                        style={[
                                                            styles.statusPillText,
                                                            isMemberInSOS
                                                                ? styles.statusPillTextSOS
                                                                : { color: cardStatus.badgeColor },
                                                        ]}
                                                        numberOfLines={1}
                                                    >
                                                        {cardStatus.label}
                                                    </Text>
                                                </View>
                                            );
                                        })()}
                                    </TouchableOpacity>
                                );
                            }}
                        />

                        <View style={styles.liveIndicator}>
                            <View style={[styles.liveDot, { backgroundColor: isLocalOnline ? (activeCount > 0 ? Colors.secondary : Colors.textMuted) : '#F59E0B' }]} />
                            <Text style={[styles.liveText, !isLocalOnline && { color: '#B45309' }]}>
                                {isLocalOnline
                                    ? `${activeCount} of ${familyLocations.length + (myLocation ? 1 : 0)} Active • Live Tracking`
                                    : `Offline • Local GPS Tracking Active • Data ${formatFromAgo(lastFetchTimestamp)}`}
                            </Text>
                        </View>

                        <TouchableOpacity
                            style={[styles.shareBtn, { backgroundColor: isLocalOnline ? Colors.secondary : '#475569' }]}
                            onPress={handleReloadMembers}
                            disabled={reloadingMembers}
                        >
                            {reloadingMembers ? (
                                <ActivityIndicator size="small" color={Colors.white} />
                            ) : (
                                <Ionicons name="refresh" size={18} color={Colors.white} />
                            )}
                            <Text style={styles.shareBtnText}>
                                {reloadingMembers
                                    ? 'Reloading Members...'
                                    : isLocalOnline
                                        ? 'Reload Family Members'
                                        : 'Reload Cached Data (Offline)'}
                            </Text>
                        </TouchableOpacity>
                    </>
                )}
            </Animated.View>

            {/* Floating Home & Add Place Chips */}
            {!visibleSOSAlert && !mapPickDraft && (
                <View
                    style={[
                        styles.topLeftChipsRow,
                        { top: insets.top + (isLocalOnline ? 14 : 52) },
                    ]}
                >
                    <TouchableOpacity
                        style={styles.floatingHomeChipInline}
                        activeOpacity={0.85}
                        onPress={() => {
                            const myHome = familyHomes.find((h) => h.isSelf);
                            if (myHome) {
                                mapRef.current?.flyTo({
                                    center: [myHome.longitude, myHome.latitude],
                                    zoom: 18,
                                    duration: 900,
                                });
                            } else {
                                setShowHomeModal(true);
                            }
                        }}
                        onLongPress={() => setShowHomeModal(true)}
                    >
                        <Ionicons name="home" size={14} color="#FFFFFF" />
                        <Text style={styles.floatingHomeText}>
                            {familyHomes.some((h) => h.isSelf) ? 'Home' : 'Set Home'}
                        </Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={styles.floatingAddChip}
                        activeOpacity={0.85}
                        onPress={() => {
                            setPickedDraftForModal(null);
                            setShowAddPlaceModal(true);
                        }}
                    >
                        <Ionicons name="add-circle" size={16} color="#FFFFFF" />
                        <Text style={styles.floatingHomeText}>Add</Text>
                    </TouchableOpacity>

                    <TouchableOpacity
                        style={styles.floatingReloadChip}
                        activeOpacity={0.85}
                        onPress={handleReloadMembers}
                        disabled={reloadingMembers}
                    >
                        {reloadingMembers ? (
                            <ActivityIndicator size="small" color="#FFFFFF" style={{ transform: [{ scale: 0.72 }] }} />
                        ) : (
                            <Ionicons name="refresh" size={15} color="#FFFFFF" />
                        )}
                        <Text style={styles.floatingHomeText}>Reload</Text>
                    </TouchableOpacity>
                </View>
            )}

            {/* Interactive Locate-on-Map Pin Drop Overlay */}
            {mapPickDraft && (
                <>
                    <View
                        style={[
                            styles.mapPickTopBanner,
                            { top: insets.top + (isLocalOnline ? 12 : 52) },
                        ]}
                    >
                        <View style={styles.mapPickBannerLeft}>
                            <Ionicons name="pin" size={18} color="#FFFFFF" />
                            <Text style={styles.mapPickBannerTitle} numberOfLines={1}>
                                Move map to place {mapPickDraft.label}
                            </Text>
                        </View>
                        <TouchableOpacity
                            style={styles.mapPickCancelBtn}
                            onPress={() => {
                                setMapPickDraft(null);
                                setShowAddPlaceModal(true);
                            }}
                        >
                            <Text style={styles.mapPickCancelText}>Cancel</Text>
                        </TouchableOpacity>
                    </View>

                    <View pointerEvents="none" style={styles.centerCrosshairWrap}>
                        <View style={styles.centerCrosshairPin}>
                            <Ionicons
                                name={getPresetForCategory(mapPickDraft.category).icon as any}
                                size={20}
                                color="#FFFFFF"
                            />
                        </View>
                        <View style={styles.centerCrosshairTip} />
                        <View style={styles.centerCrosshairShadow} />
                    </View>

                    <View
                        style={[
                            styles.mapPickBottomCard,
                            { bottom: Math.max(insets.bottom, 14) + 12 },
                        ]}
                    >
                        <Text style={styles.mapPickAddrLabel}>SELECTED LOCATION</Text>
                        <Text style={styles.mapPickAddrText} numberOfLines={2}>
                            {isResolvingPickAddress ? 'Resolving address...' : mapPickAddress}
                        </Text>
                        {mapCenterCoords && (
                            <Text style={styles.mapPickCoordsText}>
                                {mapCenterCoords.latitude.toFixed(5)}, {mapCenterCoords.longitude.toFixed(5)}
                            </Text>
                        )}
                        <TouchableOpacity
                            style={[
                                styles.mapPickConfirmBtn,
                                { backgroundColor: getPresetForCategory(mapPickDraft.category).color },
                            ]}
                            activeOpacity={0.85}
                            onPress={() => {
                                const coords = mapCenterCoords || (myLocation ? { latitude: myLocation.lat, longitude: myLocation.lng } : { latitude: 14.7275, longitude: 120.5378 });
                                const draft = mapPickDraft;
                                setMapPickDraft(null);
                                setPickedDraftForModal({
                                    category: draft.category,
                                    label: draft.label,
                                    radiusMeters: draft.radiusMeters,
                                    latitude: coords.latitude,
                                    longitude: coords.longitude,
                                    address: mapPickAddress,
                                });
                                setShowAddPlaceModal(true);
                            }}
                        >
                            <Ionicons name="checkmark-circle" size={19} color="#FFFFFF" />
                            <Text style={styles.mapPickConfirmText}>Use This Location</Text>
                        </TouchableOpacity>
                    </View>
                </>
            )}

            {/* Live Weather Radar & Forecast HUD (Mounted above bottom sheet so it's NEVER blocked by family list!) */}
            {isWeatherVisible && (
                <WeatherHUD
                    forecast={pointForecast}
                    radarFrames={radarData?.frames ?? []}
                    activeFrameIndex={activeFrameIndex}
                    onSelectFrameIndex={setActiveFrameIndex}
                    selectedHourIndex={selectedHourIndex}
                    onSelectHourIndex={setSelectedHourIndex}
                    displayMode={weatherMode}
                    onChangeDisplayMode={setWeatherMode}
                    onClose={() => setIsWeatherVisible(false)}
                    isLoading={isLoadingWeather}
                    bottomOffset={isCollapsed ? Math.max(insets.bottom, 16) + 72 : cardHeight + 8}
                />
            )}

            {user?.id && (
                <HomeSetupModal
                    visible={showHomeModal}
                    userId={user.id}
                    ownerName={userProfile?.name || user?.user_metadata?.name || 'You'}
                    existingHome={(() => {
                        const h = familyHomes.find((item) => item.isSelf);
                        if (!h) return null;
                        return {
                            userId: h.userId,
                            ownerName: h.ownerName,
                            latitude: h.latitude,
                            longitude: h.longitude,
                            address: h.address || '',
                            label: h.label,
                            radiusMeters: h.radiusMeters,
                            updatedAt: new Date().toISOString(),
                        };
                    })()}
                    onSaved={() => {
                        setShowHomeModal(false);
                        refreshFamilyHomes();
                        refreshProfile().catch(() => { });
                        showToast({ message: 'Home location saved & shared with family!', type: 'success' });
                    }}
                    onClose={() => setShowHomeModal(false)}
                />
            )}

            {user?.id && (
                <AddPlaceModal
                    visible={showAddPlaceModal}
                    userId={user.id}
                    ownerName={userProfile?.name || user?.user_metadata?.name || 'You'}
                    savedPlaces={savedPlaces}
                    pickedDraft={pickedDraftForModal}
                    onStartMapPick={({ category, label, radiusMeters, initialLat, initialLng }) => {
                        setShowAddPlaceModal(false);
                        setPickedDraftForModal(null);
                        collapseCard();
                        const targetLat = initialLat ?? myLocation?.lat ?? 14.7275;
                        const targetLng = initialLng ?? myLocation?.lng ?? 120.5378;
                        setMapCenterCoords({ latitude: targetLat, longitude: targetLng });
                        setMapPickDraft({ category, label, radiusMeters });
                        mapRef.current?.flyTo({
                            center: [targetLng, targetLat],
                            zoom: 18,
                            duration: 700,
                        });
                    }}
                    onFocusPlace={(place) => {
                        mapRef.current?.flyTo({
                            center: [place.longitude, place.latitude],
                            zoom: 18,
                            duration: 900,
                        });
                    }}
                    onSaved={(place) => {
                        setShowAddPlaceModal(false);
                        setPickedDraftForModal(null);
                        refreshSavedPlaces();
                        refreshFamilyHomes();
                        mapRef.current?.flyTo({
                            center: [place.longitude, place.latitude],
                            zoom: 18,
                            duration: 900,
                        });
                        showToast({ message: `Saved ${place.label} on map!`, type: 'success' });
                    }}
                    onPlacesChanged={() => {
                        refreshSavedPlaces();
                    }}
                    onClose={() => {
                        setShowAddPlaceModal(false);
                        setPickedDraftForModal(null);
                    }}
                />
            )}

            <SOSSafeCheckInModal
                visible={showOwnSOSSafeModal && (Boolean(ownActiveSOS) || activeSOSAlerts.some((a) => a.userId === user?.id))}
                sosStatus={ownActiveSOS}
                isResolving={isResolvingOwnSOS}
                onConfirmSafe={handleConfirmSafeFromTracker}
                onKeepSOSActive={handleKeepSOSActiveFromTracker}
            />
        </View>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: Colors.background },
    floatingOfflineBanner: {
        position: 'absolute',
        left: 16,
        right: 16,
        zIndex: 9999,
        backgroundColor: '#0F172AEE',
        borderRadius: 20,
        paddingHorizontal: 12,
        paddingVertical: 7,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.35,
        shadowRadius: 6,
        elevation: 10,
        borderWidth: 1,
        borderColor: '#EF444450',
    },
    offlinePulseDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: '#EF4444',
    },
    floatingOfflineText: {
        color: '#FFFFFF',
        fontSize: 11,
        fontWeight: '700',
    },
    floatingHomeChip: {
        position: 'absolute',
        left: 16,
        zIndex: 40,
        backgroundColor: 'rgba(79, 70, 229, 0.92)',
        borderRadius: 20,
        paddingHorizontal: 12,
        paddingVertical: 8,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.25,
        shadowRadius: 6,
        elevation: 6,
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.28)',
    },
    floatingHomeText: {
        color: '#FFFFFF',
        fontSize: 12,
        fontWeight: '800',
    },
    atHomeStatusPill: {
        backgroundColor: '#EEF2FF',
        borderWidth: 1,
        borderColor: '#C7D2FE',
        maxWidth: 86,
    },
    atHomeStatusText: {
        color: '#312E81',
        fontSize: 9.5,
        fontWeight: '800',
    },
    header: {
        backgroundColor: Colors.tracker,
        paddingTop: 48, paddingBottom: Spacing.lg, paddingHorizontal: Spacing.lg,
    },
    headerTitle: { fontSize: 24, fontWeight: '800', color: Colors.white },
    headerSub: { fontSize: 12, color: 'rgba(255,255,255,0.75)', marginTop: 2 },
    mapPlaceholder: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    loadingText: { color: Colors.textLight, marginTop: 12, fontSize: 14 },
    map: { flex: 1 },
    bottomCard: {
        position: 'absolute',
        bottom: 0,
        left: 0,
        right: 0,
        backgroundColor: Colors.white,
        borderTopLeftRadius: 24,
        borderTopRightRadius: 24,
        paddingHorizontal: Spacing.lg,
        paddingTop: 6,
        shadowColor: '#000',
        shadowOpacity: 0.15,
        shadowRadius: 16,
        elevation: 10,
        overflow: 'hidden',
    },
    cardHeaderHandle: {
        paddingTop: 6,
        paddingBottom: 10,
        width: '100%',
    },
    handleBar: {
        width: 38,
        height: 4,
        borderRadius: 2,
        backgroundColor: '#CBD5E1',
        alignSelf: 'center',
        marginBottom: 8,
    },
    handleBarActive: {
        width: 48,
        backgroundColor: '#94A3B8',
    },
    cardHeaderRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        width: '100%',
    },
    cardHeaderLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        flex: 1,
    },
    statusPulse: {
        width: 8,
        height: 8,
        borderRadius: 4,
    },
    cardHeaderTitle: {
        fontSize: 14,
        fontWeight: '800',
        color: Colors.text,
    },
    countBadge: {
        backgroundColor: Colors.background,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: BorderRadius.full,
    },
    countBadgeText: {
        fontSize: 11,
        fontWeight: '700',
        color: Colors.textMuted,
    },
    cardHeaderRight: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
    },
    collapseHintText: {
        fontSize: 12,
        fontWeight: '600',
        color: Colors.textMuted,
    },
    legend: { flexDirection: 'row', gap: Spacing.md, marginBottom: Spacing.md, flexWrap: 'wrap' },
    legendItem: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 6, paddingVertical: 3, borderRadius: BorderRadius.full },
    legendItemActive: {
        backgroundColor: Colors.sos + '18',
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: BorderRadius.full,
    },
    legendLiveBadge: {
        backgroundColor: '#22C55E20',
        paddingHorizontal: 5,
        paddingVertical: 1,
        borderRadius: BorderRadius.full,
        marginLeft: 2,
    },
    legendLiveText: {
        fontSize: 9,
        fontWeight: '800',
        color: '#22C55E',
    },
    dot: { width: 10, height: 10, borderRadius: 5 },
    legendText: { fontSize: 12, color: Colors.text },
    legendTextActive: {
        fontWeight: '800',
        color: Colors.sos,
    },
    shareBtn: {
        flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8,
        backgroundColor: Colors.tracker, borderRadius: BorderRadius.md,
        paddingVertical: 14,
    },
    shareBtnText: { color: Colors.white, fontWeight: '700', fontSize: 15 },
    updateText: { textAlign: 'center', color: Colors.textMuted, fontSize: 11, marginTop: 8 },
    liveIndicator: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        marginBottom: 12,
        backgroundColor: Colors.secondary + '10',
        paddingVertical: 6,
        borderRadius: BorderRadius.full,
    },
    liveDot: {
        width: 8,
        height: 8,
        borderRadius: 4,
        backgroundColor: Colors.secondary,
    },
    liveText: {
        fontSize: 12,
        fontWeight: '700',
        color: Colors.secondary,
        textTransform: 'uppercase',
        letterSpacing: 0.5,
    },
    familyList: { gap: 14, paddingVertical: 8 },
    memberCard: { alignItems: 'center', width: 84 },
    memberCardActive: {
        transform: [{ scale: 1.05 }],
    },
    memberAvatar: {
        width: 56, height: 56, borderRadius: 28,
        borderWidth: 2, padding: 2,
        alignItems: 'center', justifyContent: 'center',
        backgroundColor: Colors.white,
    },
    memberAvatarActive: {
        borderWidth: 3,
        borderColor: Colors.secondary,
        shadowColor: Colors.secondary,
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.35,
        shadowRadius: 5,
        elevation: 6,
    },
    memberAvatarOffline: {
        opacity: 0.55,
    },
    avatarImg: { width: '100%', height: '100%', borderRadius: 28 },
    avatarText: { fontSize: 20, fontWeight: '800' },
    onlineBadge: {
        position: 'absolute', bottom: 0, right: 0,
        width: 14, height: 14, borderRadius: 7,
        borderWidth: 2, borderColor: Colors.white
    },
    memberName: { fontSize: 12, fontWeight: '600', color: Colors.text, textAlign: 'center', marginTop: 4 },
    memberNameActive: {
        fontWeight: '800',
        color: Colors.secondary,
    },
    statusPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: BorderRadius.full,
        marginTop: 3,
        maxWidth: 74,
    },
    statusMiniDot: {
        width: 5,
        height: 5,
        borderRadius: 2.5,
    },
    statusPillText: {
        fontSize: 9,
        fontWeight: '700',
    },
    batteryMiniBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 3,
        paddingHorizontal: 6,
        paddingVertical: 1.5,
        borderRadius: BorderRadius.full,
        marginTop: 2,
    },
    batteryMiniText: {
        fontSize: 9,
        fontWeight: '800',
    },
    markerContainer: {
        alignItems: 'center',
        justifyContent: 'center',
    },
    markerLabel: {
        backgroundColor: Colors.white,
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 10,
        marginBottom: 3,
        borderWidth: 1.5,
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 2 },
        shadowOpacity: 0.15,
        shadowRadius: 3,
        elevation: 3,
    },
    markerLabelText: {
        fontSize: 11,
        fontWeight: '800',
        color: Colors.text,
    },
    markerBubble: {
        width: 48,
        height: 48,
        borderRadius: 24,
        borderWidth: 3,
        backgroundColor: Colors.white,
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.25,
        shadowRadius: 4,
        elevation: 6,
    },
    markerAvatarImg: {
        width: '100%',
        height: '100%',
        borderRadius: 22,
    },
    markerAvatarFallback: {
        width: '100%',
        height: '100%',
        borderRadius: 22,
        alignItems: 'center',
        justifyContent: 'center',
    },
    markerInitialText: {
        fontSize: 18,
        fontWeight: '800',
        color: Colors.white,
    },
    markerStatusDot: {
        position: 'absolute',
        top: -1,
        right: -1,
        width: 12,
        height: 12,
        borderRadius: 6,
        borderWidth: 2,
        borderColor: Colors.white,
    },
    markerPointer: {
        width: 0,
        height: 0,
        backgroundColor: 'transparent',
        borderStyle: 'solid',
        borderLeftWidth: 6,
        borderRightWidth: 6,
        borderTopWidth: 7,
        borderLeftColor: 'transparent',
        borderRightColor: 'transparent',
        alignSelf: 'center',
        marginTop: -1,
    },
    navBottomBar: {
        paddingTop: Spacing.sm,
        paddingHorizontal: Spacing.md,
        paddingBottom: Spacing.xs,
    },
    navBottomInfo: {
        marginBottom: Spacing.sm,
    },
    navDestRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
    },
    navDestIconCircle: {
        width: 36,
        height: 36,
        borderRadius: 18,
        backgroundColor: 'rgba(16, 185, 129, 0.15)',
        alignItems: 'center',
        justifyContent: 'center',
    },
    navDestTitle: {
        fontSize: 15,
        fontWeight: '700',
        color: Colors.text,
    },
    navDestSub: {
        fontSize: 12,
        color: Colors.textMuted,
        marginTop: 2,
    },
    navActionRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: Spacing.sm,
    },
    navRecenterBtn: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        backgroundColor: Colors.secondary,
        paddingVertical: 10,
        borderRadius: BorderRadius.md,
    },
    navRecenterText: {
        color: Colors.white,
        fontWeight: '600',
        fontSize: 13,
    },
    navRecalculateBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        backgroundColor: '#0F172A',
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: BorderRadius.md,
        borderWidth: 1,
        borderColor: '#334155',
    },
    navRecalculateText: {
        color: '#38BDF8',
        fontWeight: '600',
        fontSize: 12,
    },
    navEndBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        backgroundColor: '#FEF2F2',
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderRadius: BorderRadius.md,
        borderWidth: 1,
        borderColor: '#FEE2E2',
    },
    navEndText: {
        color: '#DC2626',
        fontWeight: '600',
        fontSize: 12,
    },
    dangerAlertBanner: {
        position: 'absolute',
        left: 14,
        right: 14,
        zIndex: 950,
        backgroundColor: '#DC2626',
        borderRadius: BorderRadius.xl,
        padding: 14,
        borderWidth: 2,
        borderColor: '#EF4444',
        shadowColor: '#DC2626',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.65,
        shadowRadius: 14,
        elevation: 16,
    },
    dangerAlertHeaderRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        marginBottom: 10,
    },
    dangerTitleGroup: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        flex: 1,
    },
    dangerAlertHeading: {
        color: '#FFFFFF',
        fontSize: 13,
        fontWeight: '900',
        letterSpacing: 0.5,
    },
    dangerDismissBtn: {
        backgroundColor: 'rgba(0, 0, 0, 0.25)',
        width: 26,
        height: 26,
        borderRadius: 13,
        alignItems: 'center',
        justifyContent: 'center',
    },
    dangerMemberRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        marginBottom: 12,
    },
    dangerAvatarBadge: {
        position: 'relative',
    },
    dangerAvatarImg: {
        width: 44,
        height: 44,
        borderRadius: 22,
        borderWidth: 2.5,
        borderColor: '#FFFFFF',
    },
    dangerAvatarFallback: {
        width: 44,
        height: 44,
        borderRadius: 22,
        backgroundColor: '#7F1D1D',
        borderWidth: 2.5,
        borderColor: '#FFFFFF',
        alignItems: 'center',
        justifyContent: 'center',
    },
    dangerAvatarInitial: {
        color: '#FFFFFF',
        fontSize: 18,
        fontWeight: '900',
    },
    dangerSirenMiniBadge: {
        position: 'absolute',
        bottom: -2,
        right: -2,
        width: 18,
        height: 18,
        borderRadius: 9,
        backgroundColor: '#B91C1C',
        borderWidth: 1.5,
        borderColor: '#FFFFFF',
        alignItems: 'center',
        justifyContent: 'center',
    },
    dangerInfoCol: {
        flex: 1,
    },
    dangerMemberName: {
        color: '#FFFFFF',
        fontSize: 16,
        fontWeight: '800',
    },
    dangerMetaText: {
        color: '#FECACA',
        fontSize: 12,
        fontWeight: '600',
        marginTop: 2,
    },
    dangerActionsRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    dangerActionBtnLocate: {
        flex: 1,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        backgroundColor: 'rgba(0, 0, 0, 0.35)',
        paddingVertical: 10,
        borderRadius: BorderRadius.md,
        borderWidth: 1,
        borderColor: 'rgba(255, 255, 255, 0.3)',
    },
    dangerActionBtnLocateText: {
        color: '#FFFFFF',
        fontSize: 13,
        fontWeight: '700',
    },
    dangerActionBtnRoute: {
        flex: 1.3,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        backgroundColor: '#FFFFFF',
        paddingVertical: 10,
        borderRadius: BorderRadius.md,
        shadowColor: '#000',
        shadowOpacity: 0.2,
        shadowRadius: 4,
        elevation: 3,
    },
    dangerActionBtnRouteText: {
        color: '#DC2626',
        fontSize: 13,
        fontWeight: '800',
    },
    dangerActionBtnCall: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 4,
        backgroundColor: '#16A34A',
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderRadius: BorderRadius.md,
    },
    dangerActionBtnCallText: {
        color: '#FFFFFF',
        fontSize: 13,
        fontWeight: '700',
    },
    dangerActionBtnSafe: {
        flex: 1.5,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        backgroundColor: '#16A34A',
        paddingVertical: 10,
        paddingHorizontal: 14,
        borderRadius: BorderRadius.md,
        shadowColor: '#000',
        shadowOpacity: 0.2,
        shadowRadius: 4,
        elevation: 3,
    },
    dangerActionBtnSafeText: {
        color: '#FFFFFF',
        fontSize: 13,
        fontWeight: '800',
    },
    topLeftChipsRow: {
        position: 'absolute',
        left: 16,
        zIndex: 9990,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
    },
    floatingHomeChipInline: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        backgroundColor: '#4F46E5',
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 999,
        borderWidth: 1.5,
        borderColor: 'rgba(255,255,255,0.45)',
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.28,
        shadowRadius: 6,
        elevation: 6,
    },
    floatingAddChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        backgroundColor: '#0D1F4E',
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 999,
        borderWidth: 1.5,
        borderColor: 'rgba(255,255,255,0.45)',
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.28,
        shadowRadius: 6,
        elevation: 6,
    },
    floatingReloadChip: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        backgroundColor: '#0F766E',
        paddingHorizontal: 12,
        paddingVertical: 8,
        borderRadius: 999,
        borderWidth: 1.5,
        borderColor: 'rgba(255,255,255,0.45)',
        shadowColor: '#000',
        shadowOffset: { width: 0, height: 3 },
        shadowOpacity: 0.28,
        shadowRadius: 6,
        elevation: 6,
    },
    mapPickTopBanner: {
        position: 'absolute',
        left: 16,
        right: 16,
        zIndex: 10020,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        backgroundColor: '#0D1F4EEE',
        borderRadius: 16,
        paddingHorizontal: 14,
        paddingVertical: 11,
        borderWidth: 1,
        borderColor: 'rgba(255,255,255,0.2)',
    },
    mapPickBannerLeft: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        flex: 1,
        marginRight: 10,
    },
    mapPickBannerTitle: {
        color: '#FFFFFF',
        fontSize: 13.5,
        fontWeight: '800',
    },
    mapPickCancelBtn: {
        backgroundColor: 'rgba(255,255,255,0.16)',
        paddingHorizontal: 12,
        paddingVertical: 6,
        borderRadius: 999,
    },
    mapPickCancelText: {
        color: '#FFFFFF',
        fontSize: 12,
        fontWeight: '700',
    },
    centerCrosshairWrap: {
        position: 'absolute',
        top: '50%',
        left: '50%',
        marginLeft: -22,
        marginTop: -54,
        alignItems: 'center',
        zIndex: 10010,
    },
    centerCrosshairPin: {
        width: 44,
        height: 44,
        borderRadius: 22,
        backgroundColor: '#4F46E5',
        borderWidth: 3,
        borderColor: '#FFFFFF',
        alignItems: 'center',
        justifyContent: 'center',
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 4 },
        shadowOpacity: 0.35,
        shadowRadius: 8,
        elevation: 10,
    },
    centerCrosshairTip: {
        width: 0,
        height: 0,
        borderLeftWidth: 7,
        borderRightWidth: 7,
        borderTopWidth: 10,
        borderLeftColor: 'transparent',
        borderRightColor: 'transparent',
        borderTopColor: '#4F46E5',
        marginTop: -2,
    },
    centerCrosshairShadow: {
        width: 12,
        height: 5,
        borderRadius: 6,
        backgroundColor: 'rgba(15, 23, 42, 0.35)',
        marginTop: 1,
    },
    mapPickBottomCard: {
        position: 'absolute',
        left: 16,
        right: 16,
        zIndex: 10020,
        backgroundColor: '#FFFFFF',
        borderRadius: 22,
        padding: 16,
        shadowColor: '#0F172A',
        shadowOffset: { width: 0, height: 6 },
        shadowOpacity: 0.22,
        shadowRadius: 16,
        elevation: 14,
    },
    mapPickAddrLabel: {
        fontSize: 10.5,
        fontWeight: '800',
        color: '#64748B',
        letterSpacing: 0.7,
        marginBottom: 4,
    },
    mapPickAddrText: {
        fontSize: 14.5,
        fontWeight: '700',
        color: '#0F172A',
        lineHeight: 20,
    },
    mapPickCoordsText: {
        fontSize: 11.5,
        color: '#64748B',
        marginTop: 3,
        marginBottom: 12,
    },
    mapPickConfirmBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 13,
        borderRadius: 14,
    },
    mapPickConfirmText: {
        color: '#FFFFFF',
        fontSize: 14.5,
        fontWeight: '800',
    },
    memberCardSOS: {
        borderColor: '#DC2626',
        borderWidth: 2,
        backgroundColor: '#FEF2F2',
    },
    memberAvatarSOS: {
        borderColor: '#DC2626',
        borderWidth: 3,
        shadowColor: '#DC2626',
        shadowOpacity: 0.45,
        shadowRadius: 6,
        elevation: 6,
    },
    memberNameSOS: {
        color: '#DC2626',
        fontWeight: '800',
    },
    statusPillSOS: {
        backgroundColor: '#FEE2E2',
        borderColor: '#FCA5A5',
        borderWidth: 1,
    },
    statusPillTextSOS: {
        color: '#DC2626',
        fontWeight: '800',
        fontSize: 9.5,
    },
    placePopupCard: {
        position: 'absolute',
        left: 16,
        right: 16,
        zIndex: 9985,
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
        shadowOpacity: 0.18,
        shadowRadius: 12,
        elevation: 10,
    },
    placePopupIconWrap: {
        width: 38,
        height: 38,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
    },
    placePopupTextCol: {
        flex: 1,
    },
    placePopupTitle: {
        fontSize: 13.5,
        fontWeight: '800',
        color: '#0F172A',
    },
    placePopupSub: {
        fontSize: 11.5,
        fontWeight: '600',
        color: '#64748B',
        marginTop: 2,
    },
    placePopupLocateBtn: {
        backgroundColor: '#EEF2FF',
        paddingHorizontal: 11,
        paddingVertical: 6,
        borderRadius: 999,
    },
    placePopupLocateText: {
        color: '#4F46E5',
        fontSize: 12,
        fontWeight: '800',
    },
    placePopupCloseBtn: {
        padding: 4,
    },
});
