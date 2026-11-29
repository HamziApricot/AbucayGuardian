import React from 'react';
import { StyleSheet, View, Text, Image, Animated } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import Svg, { Defs, RadialGradient, Stop, Path, Circle, Ellipse } from 'react-native-svg';

/**
 * Multi-layered compass beam cone (wide soft FOV ambient + focused center ray)
 * and beveled 3D directional pointer extended outside the avatar halo within a 184x184 canvas.
 */
export const HeadingBeamSvg: React.FC<{
  color: string;
  gradientId: string;
}> = React.memo(({ color, gradientId }) => (
  <Svg width={184} height={184} viewBox="0 0 184 184">
    <Defs>
      <RadialGradient
        id={`${gradientId}-outer`}
        cx="92"
        cy="92"
        r="88"
        gradientUnits="userSpaceOnUse"
      >
        <Stop offset="0.34" stopColor={color} stopOpacity="0.48" />
        <Stop offset="0.72" stopColor={color} stopOpacity="0.20" />
        <Stop offset="1" stopColor={color} stopOpacity="0" />
      </RadialGradient>
      <RadialGradient
        id={`${gradientId}-inner`}
        cx="92"
        cy="92"
        r="80"
        gradientUnits="userSpaceOnUse"
      >
        <Stop offset="0.38" stopColor={color} stopOpacity="0.46" />
        <Stop offset="0.78" stopColor={color} stopOpacity="0.18" />
        <Stop offset="1" stopColor={color} stopOpacity="0" />
      </RadialGradient>
    </Defs>

    {/* Soft outer peripheral vision cone (+/- 36 deg) */}
    <Path
      d="M 74.37 67.73 L 40.27 20.81 A 88 88 0 0 1 143.73 20.81 L 109.63 67.73 A 30 30 0 0 0 74.37 67.73 Z"
      fill={`url(#${gradientId}-outer)`}
    />

    {/* Focused inner compass core (+/- 16 deg) */}
    <Path
      d="M 83.73 63.16 L 69.95 15.10 A 80 80 0 0 1 114.05 15.10 L 100.27 63.16 A 30 30 0 0 0 83.73 63.16 Z"
      fill={`url(#${gradientId}-inner)`}
    />

    {/* Precision hairline orbit ring around avatar bezel */}
    <Circle
      cx="92"
      cy="92"
      r="32.5"
      fill="none"
      stroke={color}
      strokeOpacity="0.22"
      strokeWidth={1.1}
    />

    {/* Subtle drop shadow under compass chevron */}
    <Path
      d="M 92 25.5 L 101.5 41.5 L 92 37.5 L 82.5 41.5 Z"
      fill="rgba(15, 23, 42, 0.24)"
    />

    {/* Crisp white-rimmed beveled compass dart well outside the avatar bezel */}
    <Path
      d="M 92 24 L 101.5 40 L 92 36 L 82.5 40 Z"
      fill={color}
      stroke="#FFFFFF"
      strokeWidth={2.2}
      strokeLinejoin="round"
    />

    {/* Subtle 3D specular highlight on left facet */}
    <Path
      d="M 92 25.6 L 92 35.1 L 84.7 38.2 Z"
      fill="#FFFFFF"
      fillOpacity={0.28}
    />
  </Svg>
));

/**
 * Smooth teardrop pin tip with subtle ground contact shadow ellipse.
 */
export const PinPointerTipSvg: React.FC<{
  color: string;
}> = React.memo(({ color }) => (
  <Svg width={20} height={14} viewBox="0 0 20 14">
    <Ellipse cx="10" cy="12" rx="4.5" ry="1.6" fill="rgba(15, 23, 42, 0.24)" />
    <Path
      d="M 3.5,0 L 16.5,0 Q 11.8,5.4 10,11 Q 8.2,5.4 3.5,0 Z"
      fill={color}
      stroke="#FFFFFF"
      strokeWidth={1.8}
      strokeLinejoin="round"
    />
  </Svg>
));

/**
 * Triple-ring porcelain-bezel avatar hub with selection halo, status/SOS badge, and clean photo mat.
 */
export const AvatarPinHub: React.FC<{
  avatarUrl?: string | null;
  name?: string;
  isSelf: boolean;
  isSOS: boolean;
  isSelected: boolean;
  ringColor: string;
  statusColor: string;
  avatarScale: Animated.Value | number;
  onImageLoad?: () => void;
}> = ({
  avatarUrl,
  name,
  isSelf,
  isSOS,
  isSelected,
  ringColor,
  statusColor,
  avatarScale,
  onImageLoad,
}) => (
  <Animated.View
    style={[
      styles.avatarFrame,
      isSOS && styles.avatarFrameSOS,
      isSelected && !isSOS && styles.avatarFrameSelected,
      { transform: [{ scale: avatarScale }] },
    ]}
  >
    {isSelected && !isSOS && (
      <View
        pointerEvents="none"
        style={[
          styles.selectedHaloRing,
          {
            borderColor: `${ringColor}66`,
            backgroundColor: `${ringColor}1A`,
          },
        ]}
      />
    )}

    <View style={[styles.avatarColorRing, { borderColor: ringColor }]}>
      <View style={styles.avatarWhiteMat}>
        {avatarUrl ? (
          <Image
            source={{ uri: avatarUrl }}
            style={styles.avatar}
            fadeDuration={0}
            onLoad={onImageLoad}
            onLoadEnd={onImageLoad}
            onError={onImageLoad}
          />
        ) : (
          <View style={[styles.avatarFallback, { backgroundColor: ringColor }]}>
            {isSelf ? (
              <Ionicons name="navigate" size={16} color="#FFFFFF" />
            ) : (
              <Text style={styles.avatarInitial}>
                {name ? name.charAt(0).toUpperCase() : '?'}
              </Text>
            )}
          </View>
        )}
      </View>
    </View>

    {isSOS ? (
      <View style={styles.sosMarkerBadge}>
        <Ionicons name="warning" size={10} color="#FFFFFF" />
      </View>
    ) : (
      <View style={[styles.statusDot, { backgroundColor: statusColor }]} />
    )}
  </Animated.View>
);

/**
 * Stacked live battery capsule and teardrop pin tip positioned cleanly under AvatarPinHub.
 */
export const BatteryPinStack: React.FC<{
  batteryPct: number | null;
  isCharging: boolean;
  batteryColor: string;
  ringColor: string;
  marginTop: number;
}> = React.memo(({ batteryPct, isCharging, batteryColor, ringColor, marginTop }) => (
  <View style={[styles.bottomPinStack, { marginTop }]}>
    {batteryPct !== null && (
      <View style={[styles.mapBatteryPill, { backgroundColor: batteryColor }]}>
        <Ionicons
          name={
            isCharging
              ? 'flash'
              : batteryPct <= 20
              ? 'battery-dead'
              : batteryPct <= 50
              ? 'battery-half'
              : 'battery-full'
          }
          size={9}
          color="#FFFFFF"
        />
        <Text style={styles.mapBatteryPillText}>{batteryPct}%</Text>
      </View>
    )}
    <View style={styles.pointerTipWrapper}>
      <PinPointerTipSvg color={ringColor} />
    </View>
  </View>
));

const styles = StyleSheet.create({
  avatarFrame: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 2.5,
    borderColor: '#FFFFFF',
    backgroundColor: '#FFFFFF',
    justifyContent: 'center',
    alignItems: 'center',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.28,
    shadowRadius: 5,
    elevation: 7,
    zIndex: 4,
  },
  avatarFrameSelected: {
    shadowOpacity: 0.38,
    shadowRadius: 7,
    elevation: 9,
  },
  avatarFrameSOS: {
    borderColor: '#FFFFFF',
    backgroundColor: '#FEF2F2',
    shadowColor: '#DC2626',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.8,
    shadowRadius: 10,
    elevation: 11,
  },
  selectedHaloRing: {
    position: 'absolute',
    width: 66,
    height: 66,
    borderRadius: 33,
    borderWidth: 1.5,
  },
  avatarColorRing: {
    width: 50,
    height: 50,
    borderRadius: 25,
    borderWidth: 3,
    backgroundColor: '#FFFFFF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarWhiteMat: {
    width: 43,
    height: 43,
    borderRadius: 21.5,
    backgroundColor: '#FFFFFF',
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatar: {
    width: 40,
    height: 40,
    borderRadius: 20,
  },
  avatarFallback: {
    width: 40,
    height: 40,
    borderRadius: 20,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarInitial: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '800',
  },
  statusDot: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 14,
    height: 14,
    borderRadius: 7,
    borderWidth: 2.5,
    borderColor: '#FFFFFF',
    zIndex: 10,
  },
  sosMarkerBadge: {
    position: 'absolute',
    top: -2,
    right: -2,
    width: 19,
    height: 19,
    borderRadius: 9.5,
    backgroundColor: '#DC2626',
    borderWidth: 2,
    borderColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 7,
    zIndex: 10,
  },
  bottomPinStack: {
    alignItems: 'center',
    zIndex: 15,
  },
  mapBatteryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 2.5,
    paddingHorizontal: 6.5,
    paddingVertical: 1.8,
    borderRadius: 9,
    borderWidth: 1.6,
    borderColor: '#FFFFFF',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 1.5 },
    shadowOpacity: 0.28,
    shadowRadius: 2.5,
    elevation: 4,
    zIndex: 10,
  },
  mapBatteryPillText: {
    color: '#FFFFFF',
    fontSize: 8.5,
    fontWeight: '900',
    letterSpacing: 0.3,
  },
  pointerTipWrapper: {
    marginTop: -1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
