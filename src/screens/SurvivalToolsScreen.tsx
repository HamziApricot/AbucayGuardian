import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
    Animated,
    Modal,
    NativeModules,
    Platform,
    ScrollView,
    StatusBar,
    StyleSheet,
    Switch,
    Text,
    TouchableOpacity,
    Vibration,
    View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { Barometer, Magnetometer } from 'expo-sensors';
import Svg, { Circle, Line, Polygon, Text as SvgText } from 'react-native-svg';
import { BorderRadius, Colors, Spacing } from '../constants/theme';

const { SurvivalToolsModule } = NativeModules as {
    SurvivalToolsModule?: {
        hasFlash: () => Promise<boolean>;
        setTorch: (enabled: boolean) => Promise<boolean>;
        boostMediaVolume: () => Promise<boolean>;
        restoreMediaVolume: () => Promise<boolean>;
        startWhistle: (freqHz: number, dualFreqHz: number) => Promise<boolean>;
        stopWhistle: () => Promise<boolean>;
    };
};

// Standard ITU Morse timing for SOS (· · ·   — — —   · · ·)
const MORSE_UNIT_MS = 180;
interface MorseStep {
    on: boolean;
    durationMs: number;
    label: string;
    symbolIndex: number; // 0..8 for the 9 SOS symbols
}

const SOS_MORSE_SEQUENCE: MorseStep[] = [
    // S: · · ·
    { on: true, durationMs: MORSE_UNIT_MS, label: 'S (·)', symbolIndex: 0 },
    { on: false, durationMs: MORSE_UNIT_MS, label: 'S', symbolIndex: 0 },
    { on: true, durationMs: MORSE_UNIT_MS, label: 'S (·)', symbolIndex: 1 },
    { on: false, durationMs: MORSE_UNIT_MS, label: 'S', symbolIndex: 1 },
    { on: true, durationMs: MORSE_UNIT_MS, label: 'S (·)', symbolIndex: 2 },
    { on: false, durationMs: MORSE_UNIT_MS * 3, label: 'Gap', symbolIndex: 2 },
    // O: — — —
    { on: true, durationMs: MORSE_UNIT_MS * 3, label: 'O (—)', symbolIndex: 3 },
    { on: false, durationMs: MORSE_UNIT_MS, label: 'O', symbolIndex: 3 },
    { on: true, durationMs: MORSE_UNIT_MS * 3, label: 'O (—)', symbolIndex: 4 },
    { on: false, durationMs: MORSE_UNIT_MS, label: 'O', symbolIndex: 4 },
    { on: true, durationMs: MORSE_UNIT_MS * 3, label: 'O (—)', symbolIndex: 5 },
    { on: false, durationMs: MORSE_UNIT_MS * 3, label: 'Gap', symbolIndex: 5 },
    // S: · · ·
    { on: true, durationMs: MORSE_UNIT_MS, label: 'S (·)', symbolIndex: 6 },
    { on: false, durationMs: MORSE_UNIT_MS, label: 'S', symbolIndex: 6 },
    { on: true, durationMs: MORSE_UNIT_MS, label: 'S (·)', symbolIndex: 7 },
    { on: false, durationMs: MORSE_UNIT_MS, label: 'S', symbolIndex: 7 },
    { on: true, durationMs: MORSE_UNIT_MS, label: 'S (·)', symbolIndex: 8 },
    { on: false, durationMs: MORSE_UNIT_MS * 7, label: 'Repeat Pause', symbolIndex: -1 },
];

const SOS_SYMBOLS = ['·', '·', '·', '—', '—', '—', '·', '·', '·'];

type WhistlePresetId = '3200' | '3500' | '3800' | 'dual';
const WHISTLE_PRESETS: Array<{
    id: WhistlePresetId;
    label: string;
    subtitle: string;
    freqHz: number;
    dualFreqHz?: number;
}> = [
    { id: '3200', label: '3,200 Hz', subtitle: 'Deep pierce', freqHz: 3200 },
    { id: '3500', label: '3,500 Hz', subtitle: 'Peak human ear', freqHz: 3500 },
    { id: '3800', label: '3,800 Hz', subtitle: 'High debris', freqHz: 3800 },
    { id: 'dual', label: 'Dual Warble', subtitle: '3.4k + 3.8k Hz', freqHz: 3400, dualFreqHz: 3800 },
];

function getCardinalDirection(deg: number): string {
    const dirs = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    return dirs[Math.round(((deg % 360) + 360) % 360 / 45) % 8];
}

function pressureToAltitudeMeters(pressureHpa: number, refHpa: number = 1013.25): number {
    if (!Number.isFinite(pressureHpa) || pressureHpa <= 0) return 0;
    return 44330 * (1 - Math.pow(pressureHpa / refHpa, 1 / 5.255));
}

export default function SurvivalToolsScreen({ navigation }: any) {
    // 1. Automated Morse Code & Strobe Flashlight State
    const [flashMode, setFlashMode] = useState<'sos' | 'strobe'>('sos');
    const [isFlashActive, setIsFlashActive] = useState(false);
    const [useScreenFlash, setUseScreenFlash] = useState(true);
    const [isTorchLit, setIsTorchLit] = useState(false);
    const [screenFlashColor, setScreenFlashColor] = useState<'red' | 'white'>('red');
    const [activeMorseIdx, setActiveMorseIdx] = useState<number>(-1);
    const [hasHardwareFlash, setHasHardwareFlash] = useState<boolean>(true);
    const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const flashActiveRef = useRef(false);

    // 2. High-Frequency Rescue Whistle State
    const [whistlePreset, setWhistlePreset] = useState<WhistlePresetId>('3500');
    const [isWhistlePlaying, setIsWhistlePlaying] = useState(false);
    const [isWhistleLoading, setIsWhistleLoading] = useState(false);
    const whistlePulse = useRef(new Animated.Value(0)).current;

    // 3. Offline Compass & Barometric Altimeter State
    const [headingDeg, setHeadingDeg] = useState<number>(0);
    const [trueHeadingDeg, setTrueHeadingDeg] = useState<number | null>(null);
    const [magnetometerAvailable, setMagnetometerAvailable] = useState<boolean>(true);
    const [pressureHpa, setPressureHpa] = useState<number | null>(null);
    const [barometerAvailable, setBarometerAvailable] = useState<boolean>(true);
    const [baselinePressureHpa, setBaselinePressureHpa] = useState<number | null>(null);
    const [iosRelativeAlt, setIosRelativeAlt] = useState<number | null>(null);
    const smoothedMagRef = useRef<{ x: number; y: number } | null>(null);

    // Check hardware flash availability on mount
    useEffect(() => {
        SurvivalToolsModule?.hasFlash?.()
            .then((ok) => setHasHardwareFlash(Boolean(ok)))
            .catch(() => setHasHardwareFlash(false));
    }, []);

    // Stop all active signaling tools cleanly on unmount
    const stopFlashlight = useCallback(() => {
        flashActiveRef.current = false;
        setIsFlashActive(false);
        setIsTorchLit(false);
        setActiveMorseIdx(-1);
        if (flashTimerRef.current) {
            clearTimeout(flashTimerRef.current);
            flashTimerRef.current = null;
        }
        SurvivalToolsModule?.setTorch?.(false).catch(() => {});
    }, []);

    const stopWhistle = useCallback(async () => {
        setIsWhistlePlaying(false);
        await SurvivalToolsModule?.stopWhistle?.().catch(() => {});
    }, []);

    useEffect(() => {
        return () => {
            stopFlashlight();
            stopWhistle();
        };
    }, [stopFlashlight, stopWhistle]);

    // Automated SOS Morse / Strobe loop
    useEffect(() => {
        if (!isFlashActive) return;
        flashActiveRef.current = true;
        let stepIdx = 0;
        let strobeOn = false;

        const runNext = () => {
            if (!flashActiveRef.current) return;

            if (flashMode === 'strobe') {
                strobeOn = !strobeOn;
                setIsTorchLit(strobeOn);
                if (strobeOn) {
                    setScreenFlashColor((c) => (c === 'red' ? 'white' : 'red'));
                }
                SurvivalToolsModule?.setTorch?.(strobeOn).catch(() => {});
                flashTimerRef.current = setTimeout(runNext, 95);
                return;
            }

            const step = SOS_MORSE_SEQUENCE[stepIdx % SOS_MORSE_SEQUENCE.length];
            stepIdx = (stepIdx + 1) % SOS_MORSE_SEQUENCE.length;

            setIsTorchLit(step.on);
            setActiveMorseIdx(step.symbolIndex);
            if (step.on) {
                setScreenFlashColor((c) => (c === 'red' ? 'white' : 'red'));
            }
            SurvivalToolsModule?.setTorch?.(step.on).catch(() => {});
            flashTimerRef.current = setTimeout(runNext, step.durationMs);
        };

        runNext();

        return () => {
            if (flashTimerRef.current) {
                clearTimeout(flashTimerRef.current);
                flashTimerRef.current = null;
            }
            SurvivalToolsModule?.setTorch?.(false).catch(() => {});
        };
    }, [isFlashActive, flashMode]);

    // Whistle pulse ring animation
    useEffect(() => {
        if (!isWhistlePlaying) {
            whistlePulse.setValue(0);
            return;
        }
        const loop = Animated.loop(
            Animated.sequence([
                Animated.timing(whistlePulse, { toValue: 1, duration: 750, useNativeDriver: true }),
                Animated.timing(whistlePulse, { toValue: 0, duration: 0, useNativeDriver: true }),
            ])
        );
        loop.start();
        return () => loop.stop();
    }, [isWhistlePlaying, whistlePulse]);

    const toggleWhistle = async (overridePresetId?: WhistlePresetId) => {
        const targetId = overridePresetId ?? whistlePreset;
        if (isWhistlePlaying && !overridePresetId) {
            await stopWhistle();
            return;
        }

        setIsWhistleLoading(true);
        try {
            const preset = WHISTLE_PRESETS.find((p) => p.id === targetId) || WHISTLE_PRESETS[1];
            const ok = await SurvivalToolsModule?.startWhistle?.(preset.freqHz, preset.dualFreqHz ?? 0);
            setIsWhistlePlaying(Boolean(ok));
            if (ok) Vibration.vibrate([0, 90]);
        } catch (e) {
            console.warn('[SurvivalTools] Whistle error:', e);
            setIsWhistlePlaying(false);
        } finally {
            setIsWhistleLoading(false);
        }
    };

    // Offline Magnetometer + Location Heading + Barometer subscriptions
    useEffect(() => {
        let magSub: { remove: () => void } | null = null;
        let baroSub: { remove: () => void } | null = null;
        let locHeadingSub: Location.LocationSubscription | null = null;

        Magnetometer.isAvailableAsync()
            .then((avail) => {
                setMagnetometerAvailable(avail);
                if (!avail) return;
                Magnetometer.setUpdateInterval(80);
                magSub = Magnetometer.addListener(({ x, y }) => {
                    const prev = smoothedMagRef.current;
                    const sx = prev ? prev.x * 0.78 + x * 0.22 : x;
                    const sy = prev ? prev.y * 0.78 + y * 0.22 : y;
                    smoothedMagRef.current = { x: sx, y: sy };

                    let angle = Math.atan2(sy, sx) * (180 / Math.PI);
                    angle = (90 - angle + 360) % 360;
                    setHeadingDeg(Math.round(angle));
                });
            })
            .catch(() => setMagnetometerAvailable(false));

        Location.getForegroundPermissionsAsync()
            .then((perm) => {
                if (perm.status === 'granted') {
                    Location.watchHeadingAsync((h) => {
                        if (typeof h.trueHeading === 'number' && h.trueHeading >= 0) {
                            setTrueHeadingDeg(Math.round(h.trueHeading));
                        }
                        if (typeof h.magHeading === 'number' && h.magHeading >= 0) {
                            setHeadingDeg(Math.round(h.magHeading));
                        }
                    })
                        .then((sub) => {
                            locHeadingSub = sub;
                        })
                        .catch(() => {});
                }
            })
            .catch(() => {});

        Barometer.isAvailableAsync()
            .then((avail) => {
                setBarometerAvailable(avail);
                if (!avail) return;
                Barometer.setUpdateInterval(500);
                baroSub = Barometer.addListener(({ pressure, relativeAltitude }) => {
                    if (typeof pressure === 'number' && Number.isFinite(pressure)) {
                        setPressureHpa(pressure);
                        setBaselinePressureHpa((prev) => prev ?? pressure);
                    }
                    if (typeof relativeAltitude === 'number' && Number.isFinite(relativeAltitude)) {
                        setIosRelativeAlt(relativeAltitude);
                    }
                });
            })
            .catch(() => setBarometerAvailable(false));

        return () => {
            magSub?.remove();
            baroSub?.remove();
            locHeadingSub?.remove();
        };
    }, []);

    const displayHeading = trueHeadingDeg ?? headingDeg;
    const cardinal = getCardinalDirection(displayHeading);

    const seaLevelAltM = useMemo(() => {
        if (pressureHpa == null) return null;
        return pressureToAltitudeMeters(pressureHpa, 1013.25);
    }, [pressureHpa]);

    const relativeElevationM = useMemo(() => {
        if (Platform.OS === 'ios' && iosRelativeAlt !== null && baselinePressureHpa === null) {
            return iosRelativeAlt;
        }
        if (pressureHpa != null && baselinePressureHpa != null) {
            return pressureToAltitudeMeters(pressureHpa, baselinePressureHpa);
        }
        return null;
    }, [pressureHpa, baselinePressureHpa, iosRelativeAlt]);

    return (
        <SafeAreaView style={styles.container} edges={['top']}>
            <StatusBar barStyle="dark-content" />

            {/* Top Header */}
            <View style={styles.header}>
                <TouchableOpacity style={styles.backBtn} onPress={() => navigation.goBack()}>
                    <Ionicons name="arrow-back" size={22} color={Colors.text} />
                </TouchableOpacity>
                <View style={{ flex: 1 }}>
                    <Text style={styles.headerTitle}>Survival Tools</Text>
                    <Text style={styles.headerSub}>100% Offline • Works Without Signal</Text>
                </View>
                <View style={styles.offlineBadge}>
                    <Ionicons name="flash" size={12} color="#16A34A" />
                    <Text style={styles.offlineBadgeText}>READY</Text>
                </View>
            </View>

            <ScrollView contentContainerStyle={styles.scrollContent} showsVerticalScrollIndicator={false}>
                {/* TOOL 1: Automated Morse Code & Strobe Flashlight */}
                <View style={styles.card}>
                    <View style={styles.cardHeaderRow}>
                        <View style={[styles.toolIconCircle, { backgroundColor: '#FEF2F2' }]}>
                            <Ionicons name="flashlight" size={22} color="#DC2626" />
                        </View>
                        <View style={{ flex: 1 }}>
                            <Text style={styles.cardTitle}>Morse SOS & Strobe Flashlight</Text>
                            <Text style={styles.cardSub}>
                                Broadcasts ··· --- ··· automatically to conserve energy
                            </Text>
                        </View>
                    </View>

                    {/* Mode Toggle: SOS Morse vs Rapid Strobe */}
                    <View style={styles.segmentRow}>
                        <TouchableOpacity
                            style={[styles.segmentBtn, flashMode === 'sos' && styles.segmentBtnActive]}
                            onPress={() => setFlashMode('sos')}
                        >
                            <Text style={[styles.segmentText, flashMode === 'sos' && styles.segmentTextActive]}>
                                SOS Morse (··· --- ···)
                            </Text>
                        </TouchableOpacity>
                        <TouchableOpacity
                            style={[styles.segmentBtn, flashMode === 'strobe' && styles.segmentBtnActive]}
                            onPress={() => setFlashMode('strobe')}
                        >
                            <Text style={[styles.segmentText, flashMode === 'strobe' && styles.segmentTextActive]}>
                                Rapid Strobe
                            </Text>
                        </TouchableOpacity>
                    </View>

                    {/* Live SOS Visual Strip */}
                    {flashMode === 'sos' && (
                        <View style={styles.morseStrip}>
                            {SOS_SYMBOLS.map((sym, idx) => {
                                const lit = isFlashActive && isTorchLit && activeMorseIdx === idx;
                                const isDash = sym === '—';
                                return (
                                    <View
                                        key={`${idx}-${sym}`}
                                        style={[
                                            styles.morsePip,
                                            isDash && styles.morsePipDash,
                                            lit && styles.morsePipLit,
                                            idx === 2 || idx === 5 ? { marginRight: 10 } : undefined,
                                        ]}
                                    >
                                        <Text style={[styles.morsePipText, lit && { color: '#FFFFFF' }]}>{sym}</Text>
                                    </View>
                                );
                            })}
                        </View>
                    )}

                    {/* Optional High-Contrast Screen Flash Switch */}
                    <View style={styles.switchRow}>
                        <View style={{ flex: 1 }}>
                            <Text style={styles.switchLabel}>High-Contrast Red/White Screen Flash</Text>
                            <Text style={styles.switchHint}>
                                {hasHardwareFlash
                                    ? 'Flashes screen alongside rear LED for 360° visibility'
                                    : 'No rear LED detected — uses full-screen emergency flash'}
                            </Text>
                        </View>
                        <Switch
                            value={useScreenFlash}
                            onValueChange={setUseScreenFlash}
                            trackColor={{ false: '#CBD5E1', true: '#FCA5A5' }}
                            thumbColor={useScreenFlash ? '#DC2626' : '#F8FAFC'}
                        />
                    </View>

                    <TouchableOpacity
                        style={[styles.primaryToolBtn, isFlashActive ? styles.stopBtn : styles.redStartBtn]}
                        activeOpacity={0.85}
                        onPress={() => {
                            if (isFlashActive) {
                                stopFlashlight();
                            } else {
                                setIsFlashActive(true);
                                Vibration.vibrate(60);
                            }
                        }}
                    >
                        <Ionicons name={isFlashActive ? 'stop-circle' : 'flashlight'} size={20} color="#FFFFFF" />
                        <Text style={styles.primaryToolBtnText}>
                            {isFlashActive ? 'STOP SOS FLASHLIGHT' : 'START AUTOMATED SOS FLASH'}
                        </Text>
                    </TouchableOpacity>
                </View>

                {/* TOOL 2: High-Frequency Acoustic Rescue Whistle */}
                <View style={styles.card}>
                    <View style={styles.cardHeaderRow}>
                        <View style={[styles.toolIconCircle, { backgroundColor: '#FFF7ED' }]}>
                            <Ionicons name="megaphone" size={22} color="#EA580C" />
                        </View>
                        <View style={{ flex: 1 }}>
                            <Text style={styles.cardTitle}>Acoustic Rescue Whistle (3–4 kHz)</Text>
                            <Text style={styles.cardSub}>
                                Max-volume piercing tone so you don’t lose your voice shouting
                            </Text>
                        </View>
                    </View>

                    <View style={styles.freqGrid}>
                        {WHISTLE_PRESETS.map((p) => {
                            const selected = whistlePreset === p.id;
                            return (
                                <TouchableOpacity
                                    key={p.id}
                                    style={[styles.freqChip, selected && styles.freqChipActive]}
                                    onPress={() => {
                                        setWhistlePreset(p.id);
                                        if (isWhistlePlaying) {
                                            toggleWhistle(p.id);
                                        }
                                    }}
                                >
                                    <Text style={[styles.freqLabel, selected && styles.freqLabelActive]}>{p.label}</Text>
                                    <Text style={[styles.freqSub, selected && { color: '#9A3412' }]}>{p.subtitle}</Text>
                                </TouchableOpacity>
                            );
                        })}
                    </View>

                    {isWhistlePlaying && (
                        <View style={styles.whistleLiveRow}>
                            <Animated.View
                                style={[
                                    styles.whistlePulseRing,
                                    {
                                        opacity: whistlePulse.interpolate({ inputRange: [0, 1], outputRange: [0.8, 0] }),
                                        transform: [
                                            {
                                                scale: whistlePulse.interpolate({
                                                    inputRange: [0, 1],
                                                    outputRange: [0.9, 1.55],
                                                }),
                                            },
                                        ],
                                    },
                                ]}
                            />
                            <Ionicons name="volume-high" size={18} color="#EA580C" />
                            <Text style={styles.whistleLiveText}>
                                Broadcasting max-volume rescue whistle • Looped
                            </Text>
                        </View>
                    )}

                    <TouchableOpacity
                        style={[styles.primaryToolBtn, isWhistlePlaying ? styles.stopBtn : styles.orangeStartBtn]}
                        activeOpacity={0.85}
                        disabled={isWhistleLoading}
                        onPress={() => toggleWhistle()}
                    >
                        <Ionicons
                            name={isWhistlePlaying ? 'volume-mute' : 'volume-high'}
                            size={20}
                            color="#FFFFFF"
                        />
                        <Text style={styles.primaryToolBtnText}>
                            {isWhistleLoading
                                ? 'PREPARING TONE...'
                                : isWhistlePlaying
                                ? 'STOP RESCUE WHISTLE'
                                : 'SOUND MAX-VOLUME WHISTLE'}
                        </Text>
                    </TouchableOpacity>
                </View>

                {/* TOOL 3: Offline Compass & Barometric Altimeter */}
                <View style={styles.card}>
                    <View style={styles.cardHeaderRow}>
                        <View style={[styles.toolIconCircle, { backgroundColor: '#EFF6FF' }]}>
                            <Ionicons name="compass" size={22} color="#2563EB" />
                        </View>
                        <View style={{ flex: 1 }}>
                            <Text style={styles.cardTitle}>Offline Compass & Altimeter</Text>
                            <Text style={styles.cardSub}>
                                True/magnetic heading & flood elevation tracking via sensors
                            </Text>
                        </View>
                    </View>

                    <View style={styles.sensorSplitRow}>
                        {/* Compass Dial */}
                        <View style={styles.compassBox}>
                            <Svg width={132} height={132} viewBox="0 0 132 132">
                                <Circle cx="66" cy="66" r="58" fill="#F8FAFC" stroke="#CBD5E1" strokeWidth={2} />
                                {/* Fixed North-up lubber triangle at top */}
                                <Polygon points="66,4 61,13 71,13" fill="#DC2626" />
                                {/* Rotating Rose */}
                                <Line
                                    x1="66"
                                    y1="20"
                                    x2="66"
                                    y2="112"
                                    stroke="#E2E8F0"
                                    strokeWidth={1.2}
                                    transform={`rotate(${-displayHeading}, 66, 66)`}
                                />
                                <Line
                                    x1="20"
                                    y1="66"
                                    x2="112"
                                    y2="66"
                                    stroke="#E2E8F0"
                                    strokeWidth={1.2}
                                    transform={`rotate(${-displayHeading}, 66, 66)`}
                                />
                                {/* North needle */}
                                <Polygon
                                    points="66,22 72,66 60,66"
                                    fill="#DC2626"
                                    transform={`rotate(${-displayHeading}, 66, 66)`}
                                />
                                {/* South needle */}
                                <Polygon
                                    points="66,110 72,66 60,66"
                                    fill="#64748B"
                                    transform={`rotate(${-displayHeading}, 66, 66)`}
                                />
                                <Circle cx="66" cy="66" r="5" fill="#0F172A" />
                                <SvgText
                                    x="66"
                                    y="18"
                                    fontSize="10"
                                    fontWeight="800"
                                    fill="#DC2626"
                                    textAnchor="middle"
                                    transform={`rotate(${-displayHeading}, 66, 66)`}
                                >
                                    N
                                </SvgText>
                            </Svg>
                            <Text style={styles.headingBig}>
                                {magnetometerAvailable ? `${displayHeading}° ${cardinal}` : 'N/A'}
                            </Text>
                            <Text style={styles.sensorMeta}>
                                {trueHeadingDeg !== null ? 'True Heading' : magnetometerAvailable ? 'Magnetic Heading' : 'No Magnetometer'}
                            </Text>
                        </View>

                        {/* Barometric Altimeter */}
                        <View style={styles.altimeterBox}>
                            <Text style={styles.altLabel}>RELATIVE CLIMB</Text>
                            <Text
                                style={[
                                    styles.altBig,
                                    relativeElevationM != null && relativeElevationM >= 2
                                        ? { color: '#16A34A' }
                                        : relativeElevationM != null && relativeElevationM <= -1
                                        ? { color: '#DC2626' }
                                        : undefined,
                                ]}
                            >
                                {barometerAvailable && relativeElevationM !== null
                                    ? `${relativeElevationM >= 0 ? '+' : ''}${relativeElevationM.toFixed(1)} m`
                                    : 'N/A'}
                            </Text>
                            <Text style={styles.altHint}>
                                {barometerAvailable
                                    ? 'From baseline (ideal for flood climb)'
                                    : 'No barometer sensor on this device'}
                            </Text>

                            <View style={styles.baroMetricsRow}>
                                <View style={styles.baroStat}>
                                    <Text style={styles.baroStatLabel}>PRESSURE</Text>
                                    <Text style={styles.baroStatVal}>
                                        {pressureHpa !== null ? `${pressureHpa.toFixed(1)} hPa` : '--'}
                                    </Text>
                                </View>
                                <View style={styles.baroStat}>
                                    <Text style={styles.baroStatLabel}>EST. ASL</Text>
                                    <Text style={styles.baroStatVal}>
                                        {seaLevelAltM !== null ? `${Math.round(seaLevelAltM)} m` : '--'}
                                    </Text>
                                </View>
                            </View>

                            <TouchableOpacity
                                style={[styles.zeroBtn, !barometerAvailable && { opacity: 0.45 }]}
                                disabled={!barometerAvailable || pressureHpa === null}
                                onPress={() => {
                                    if (pressureHpa !== null) {
                                        setBaselinePressureHpa(pressureHpa);
                                        setIosRelativeAlt(0);
                                        Vibration.vibrate(40);
                                    }
                                }}
                            >
                                <Ionicons name="locate" size={14} color="#2563EB" />
                                <Text style={styles.zeroBtnText}>Set Zero (Ground)</Text>
                            </TouchableOpacity>
                        </View>
                    </View>
                </View>

                <View style={{ height: 32 }} />
            </ScrollView>

            {/* Full-Screen High-Contrast Red/White Emergency Flash Overlay */}
            <Modal
                visible={isFlashActive && useScreenFlash}
                transparent={false}
                animationType="fade"
                onRequestClose={stopFlashlight}
            >
                <TouchableOpacity
                    activeOpacity={1}
                    onPress={stopFlashlight}
                    style={[
                        styles.screenFlashOverlay,
                        {
                            backgroundColor: isTorchLit
                                ? screenFlashColor === 'red'
                                    ? '#DC2626'
                                    : '#FFFFFF'
                                : '#090D16',
                        },
                    ]}
                >
                    <View style={styles.screenFlashInner}>
                        <Ionicons
                            name="warning"
                            size={56}
                            color={isTorchLit && screenFlashColor === 'white' ? '#DC2626' : '#FFFFFF'}
                        />
                        <Text
                            style={[
                                styles.screenFlashTitle,
                                { color: isTorchLit && screenFlashColor === 'white' ? '#0F172A' : '#FFFFFF' },
                            ]}
                        >
                            {flashMode === 'sos' ? 'SOS ··· --- ···' : 'EMERGENCY STROBE'}
                        </Text>
                        <View style={styles.screenFlashStopPill}>
                            <Ionicons name="stop-circle" size={20} color="#FFFFFF" />
                            <Text style={styles.screenFlashStopText}>TAP ANYWHERE TO STOP</Text>
                        </View>
                    </View>
                </TouchableOpacity>
            </Modal>
        </SafeAreaView>
    );
}

const styles = StyleSheet.create({
    container: { flex: 1, backgroundColor: Colors.background },
    header: {
        flexDirection: 'row',
        alignItems: 'center',
        paddingHorizontal: Spacing.lg,
        paddingVertical: Spacing.md,
        backgroundColor: Colors.white,
        borderBottomWidth: 1,
        borderBottomColor: '#E2E8F0',
        gap: 12,
    },
    backBtn: {
        width: 38,
        height: 38,
        borderRadius: 19,
        backgroundColor: '#F1F5F9',
        alignItems: 'center',
        justifyContent: 'center',
    },
    headerTitle: { fontSize: 18, fontWeight: '800', color: Colors.text },
    headerSub: { fontSize: 11.5, color: Colors.textMuted, fontWeight: '600', marginTop: 1 },
    offlineBadge: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 4,
        backgroundColor: '#DCFCE7',
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 999,
    },
    offlineBadgeText: { fontSize: 10.5, fontWeight: '800', color: '#15803D' },
    scrollContent: { padding: Spacing.lg, gap: Spacing.md },
    card: {
        backgroundColor: Colors.white,
        borderRadius: BorderRadius.lg,
        padding: Spacing.lg,
        borderWidth: 1,
        borderColor: '#E2E8F0',
        shadowColor: '#0F172A',
        shadowOpacity: 0.05,
        shadowRadius: 10,
        elevation: 2,
    },
    cardHeaderRow: { flexDirection: 'row', alignItems: 'center', gap: 12, marginBottom: 14 },
    toolIconCircle: {
        width: 44,
        height: 44,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
    },
    cardTitle: { fontSize: 15.5, fontWeight: '800', color: Colors.text },
    cardSub: { fontSize: 12, color: Colors.textMuted, marginTop: 2, lineHeight: 16 },
    segmentRow: {
        flexDirection: 'row',
        backgroundColor: '#F1F5F9',
        borderRadius: 12,
        padding: 4,
        gap: 4,
        marginBottom: 12,
    },
    segmentBtn: { flex: 1, paddingVertical: 8, borderRadius: 9, alignItems: 'center' },
    segmentBtnActive: {
        backgroundColor: Colors.white,
        shadowColor: '#000',
        shadowOpacity: 0.06,
        shadowRadius: 4,
        elevation: 1,
    },
    segmentText: { fontSize: 12, fontWeight: '700', color: Colors.textMuted },
    segmentTextActive: { color: '#DC2626' },
    morseStrip: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 5,
        paddingVertical: 10,
        backgroundColor: '#F8FAFC',
        borderRadius: 12,
        marginBottom: 12,
    },
    morsePip: {
        width: 20,
        height: 24,
        borderRadius: 6,
        backgroundColor: '#E2E8F0',
        alignItems: 'center',
        justifyContent: 'center',
    },
    morsePipDash: { width: 28 },
    morsePipLit: { backgroundColor: '#DC2626' },
    morsePipText: { fontSize: 13, fontWeight: '900', color: '#334155' },
    switchRow: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 8,
        marginBottom: 12,
    },
    switchLabel: { fontSize: 13, fontWeight: '700', color: Colors.text },
    switchHint: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    primaryToolBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        paddingVertical: 14,
        borderRadius: 14,
    },
    redStartBtn: { backgroundColor: '#DC2626' },
    orangeStartBtn: { backgroundColor: '#EA580C' },
    stopBtn: { backgroundColor: '#0F172A' },
    primaryToolBtnText: { color: '#FFFFFF', fontSize: 13.5, fontWeight: '800', letterSpacing: 0.4 },
    freqGrid: { flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginBottom: 14 },
    freqChip: {
        flexBasis: '48%',
        flexGrow: 1,
        backgroundColor: '#F8FAFC',
        borderWidth: 1,
        borderColor: '#E2E8F0',
        borderRadius: 12,
        paddingVertical: 10,
        paddingHorizontal: 12,
    },
    freqChipActive: { backgroundColor: '#FFF7ED', borderColor: '#EA580C' },
    freqLabel: { fontSize: 13, fontWeight: '800', color: Colors.text },
    freqLabelActive: { color: '#C2410C' },
    freqSub: { fontSize: 11, color: Colors.textMuted, marginTop: 2 },
    whistleLiveRow: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        backgroundColor: '#FFF7ED',
        borderRadius: 12,
        paddingVertical: 10,
        paddingHorizontal: 12,
        marginBottom: 12,
        overflow: 'hidden',
    },
    whistlePulseRing: {
        position: 'absolute',
        width: 28,
        height: 28,
        borderRadius: 14,
        backgroundColor: '#FB923C',
        left: 16,
    },
    whistleLiveText: { fontSize: 12, fontWeight: '700', color: '#C2410C' },
    sensorSplitRow: { flexDirection: 'row', gap: 12, alignItems: 'stretch' },
    compassBox: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: '#F8FAFC',
        borderRadius: 16,
        padding: 12,
        borderWidth: 1,
        borderColor: '#E2E8F0',
    },
    headingBig: { fontSize: 18, fontWeight: '900', color: Colors.text, marginTop: 8 },
    sensorMeta: { fontSize: 11, fontWeight: '600', color: Colors.textMuted, marginTop: 2 },
    altimeterBox: {
        flex: 1.05,
        backgroundColor: '#F8FAFC',
        borderRadius: 16,
        padding: 12,
        borderWidth: 1,
        borderColor: '#E2E8F0',
        justifyContent: 'space-between',
    },
    altLabel: { fontSize: 10, fontWeight: '800', color: Colors.textMuted, letterSpacing: 0.8 },
    altBig: { fontSize: 26, fontWeight: '900', color: Colors.text, marginTop: 2 },
    altHint: { fontSize: 10.5, color: Colors.textMuted, lineHeight: 14, marginTop: 2 },
    baroMetricsRow: { flexDirection: 'row', gap: 8, marginTop: 10 },
    baroStat: {
        flex: 1,
        backgroundColor: Colors.white,
        borderRadius: 10,
        paddingVertical: 6,
        paddingHorizontal: 8,
        borderWidth: 1,
        borderColor: '#E2E8F0',
    },
    baroStatLabel: { fontSize: 9, fontWeight: '800', color: Colors.textMuted },
    baroStatVal: { fontSize: 11.5, fontWeight: '800', color: Colors.text, marginTop: 2 },
    zeroBtn: {
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 6,
        backgroundColor: '#EFF6FF',
        borderRadius: 10,
        paddingVertical: 8,
        marginTop: 10,
        borderWidth: 1,
        borderColor: '#BFDBFE',
    },
    zeroBtnText: { fontSize: 11.5, fontWeight: '800', color: '#2563EB' },
    screenFlashOverlay: {
        flex: 1,
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
    },
    screenFlashInner: { alignItems: 'center', gap: 18 },
    screenFlashTitle: { fontSize: 28, fontWeight: '900', letterSpacing: 1.5, textAlign: 'center' },
    screenFlashStopPill: {
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        backgroundColor: 'rgba(15, 23, 42, 0.86)',
        paddingHorizontal: 20,
        paddingVertical: 14,
        borderRadius: 999,
        marginTop: 12,
    },
    screenFlashStopText: { color: '#FFFFFF', fontSize: 14, fontWeight: '800', letterSpacing: 0.6 },
});
