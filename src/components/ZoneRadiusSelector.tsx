import React from 'react';
import { View, Text, StyleSheet, TouchableOpacity } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { Colors } from '../constants/theme';

const PRESET_RADII = [50, 85, 150, 300, 500];
const MIN_RADIUS = 30;
const MAX_RADIUS = 1000;

interface ZoneRadiusSelectorProps {
  value: number;
  onChange: (radiusMeters: number) => void;
  accentColor?: string;
}

export const ZoneRadiusSelector: React.FC<ZoneRadiusSelectorProps> = ({
  value,
  onChange,
  accentColor = '#4F46E5',
}) => {
  const stepDown = () => onChange(Math.max(MIN_RADIUS, value - 25));
  const stepUp = () => onChange(Math.min(MAX_RADIUS, value + 25));

  return (
    <View style={styles.container}>
      <View style={styles.headerRow}>
        <View style={styles.labelRow}>
          <Ionicons name="radio-button-on" size={15} color={accentColor} />
          <Text style={styles.title}>Zone Radius</Text>
        </View>
        <View style={[styles.valuePill, { backgroundColor: `${accentColor}16`, borderColor: `${accentColor}44` }]}>
          <Text style={[styles.valueText, { color: accentColor }]}>
            {value >= 1000 ? '1.0 km' : `${value} m`}
          </Text>
        </View>
      </View>

      <View style={styles.controlsRow}>
        <TouchableOpacity
          style={[styles.stepBtn, value <= MIN_RADIUS && styles.stepBtnDisabled]}
          onPress={stepDown}
          disabled={value <= MIN_RADIUS}
          activeOpacity={0.75}
        >
          <Ionicons name="remove" size={16} color={value <= MIN_RADIUS ? '#94A3B8' : Colors.text} />
        </TouchableOpacity>

        <View style={styles.presetsRow}>
          {PRESET_RADII.map((r) => {
            const active = value === r;
            return (
              <TouchableOpacity
                key={r}
                style={[
                  styles.presetChip,
                  active && { backgroundColor: accentColor, borderColor: accentColor },
                ]}
                onPress={() => onChange(r)}
                activeOpacity={0.8}
              >
                <Text style={[styles.presetText, active && styles.presetTextActive]}>
                  {r}m
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>

        <TouchableOpacity
          style={[styles.stepBtn, value >= MAX_RADIUS && styles.stepBtnDisabled]}
          onPress={stepUp}
          disabled={value >= MAX_RADIUS}
          activeOpacity={0.75}
        >
          <Ionicons name="add" size={16} color={value >= MAX_RADIUS ? '#94A3B8' : Colors.text} />
        </TouchableOpacity>
      </View>

      <Text style={styles.hint}>
        Arrival & departure alerts trigger within {value} m of this pin ({MIN_RADIUS}m–{MAX_RADIUS}m).
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    backgroundColor: '#F8FAFC',
    borderWidth: 1.2,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    padding: 12,
    marginBottom: 12,
  },
  headerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 8,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  title: {
    fontSize: 13,
    fontWeight: '800',
    color: Colors.text,
  },
  valuePill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1,
  },
  valueText: {
    fontSize: 12,
    fontWeight: '800',
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  stepBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#CBD5E1',
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepBtnDisabled: {
    opacity: 0.45,
  },
  presetsRow: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 4,
  },
  presetChip: {
    flex: 1,
    paddingVertical: 6,
    borderRadius: 9,
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    alignItems: 'center',
  },
  presetText: {
    fontSize: 11.5,
    fontWeight: '700',
    color: '#475569',
  },
  presetTextActive: {
    color: '#FFFFFF',
  },
  hint: {
    fontSize: 11,
    color: Colors.textLight,
    marginTop: 7,
  },
});
