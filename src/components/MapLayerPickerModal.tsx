import React from 'react';
import { Modal, View, Text, StyleSheet, TouchableOpacity, Pressable } from 'react-native';
import { Ionicons } from '@expo/vector-icons';

export type MapLayerMode = 'auto' | 'liberty' | 'satellite';

interface MapLayerPickerModalProps {
  visible: boolean;
  selectedMode: MapLayerMode;
  isAutoSatelliteActive?: boolean;
  onSelectMode: (mode: MapLayerMode) => void;
  onClose: () => void;
}

const LAYER_OPTIONS: Array<{
  mode: MapLayerMode;
  title: string;
  subtitle: string;
}> = [
  {
    mode: 'auto',
    title: 'Auto',
    subtitle: 'Street zoomed out, Satellite zoomed in',
  },
  {
    mode: 'liberty',
    title: 'Liberty',
    subtitle: '3D vector street map',
  },
  {
    mode: 'satellite',
    title: 'Satellite',
    subtitle: 'Full high-res aerial view',
  },
];

const LayerPreviewThumb: React.FC<{ mode: MapLayerMode }> = ({ mode }) => {
  if (mode === 'auto') {
    return (
      <View style={[styles.thumb, styles.thumbAuto]}>
        <View style={styles.thumbAutoLeft}>
          <View style={styles.roadH} />
          <View style={styles.roadV} />
        </View>
        <View style={styles.thumbAutoRight}>
          <View style={styles.satPatchA} />
          <View style={styles.satPatchB} />
        </View>
        <View style={styles.thumbCenterBadge}>
          <Ionicons name="sparkles" size={12} color="#4F46E5" />
        </View>
      </View>
    );
  }

  if (mode === 'liberty') {
    return (
      <View style={[styles.thumb, styles.thumbLiberty]}>
        <View style={styles.libPark} />
        <View style={styles.libRoadDiag} />
        <View style={styles.roadH} />
        <View style={styles.roadV} />
        <View style={styles.libBlock} />
      </View>
    );
  }

  return (
    <View style={[styles.thumb, styles.thumbSatellite]}>
      <View style={styles.satFoliageA} />
      <View style={styles.satFoliageB} />
      <View style={styles.satRoadHint} />
      <Ionicons name="earth" size={20} color="rgba(255,255,255,0.86)" />
    </View>
  );
};

export const MapLayerPickerModal: React.FC<MapLayerPickerModalProps> = ({
  visible,
  selectedMode,
  isAutoSatelliteActive = false,
  onSelectMode,
  onClose,
}) => {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable style={styles.sheet} onPress={() => {}}>
          <View style={styles.handleBar} />

          <View style={styles.header}>
            <View>
              <Text style={styles.title}>Map Type</Text>
              <Text style={styles.subtitle}>
                {selectedMode === 'auto'
                  ? `Auto active • Currently ${isAutoSatelliteActive ? 'Satellite' : 'Liberty street'}`
                  : selectedMode === 'satellite'
                  ? 'Full satellite imagery active'
                  : 'Liberty 3D vector street map active'}
              </Text>
            </View>
            <TouchableOpacity style={styles.closeBtn} onPress={onClose} activeOpacity={0.7}>
              <Ionicons name="close" size={18} color="#475569" />
            </TouchableOpacity>
          </View>

          <View style={styles.grid}>
            {LAYER_OPTIONS.map((opt) => {
              const isSelected = selectedMode === opt.mode;
              return (
                <TouchableOpacity
                  key={opt.mode}
                  style={[styles.optionCard, isSelected && styles.optionCardSelected]}
                  onPress={() => {
                    onSelectMode(opt.mode);
                    onClose();
                  }}
                  activeOpacity={0.85}
                >
                  <View style={styles.thumbFrame}>
                    <LayerPreviewThumb mode={opt.mode} />
                    {isSelected && (
                      <View style={styles.selectedBadge}>
                        <Ionicons name="checkmark" size={12} color="#FFFFFF" />
                      </View>
                    )}
                  </View>
                  <Text style={[styles.optionTitle, isSelected && styles.optionTitleSelected]}>
                    {opt.title}
                  </Text>
                  <Text style={styles.optionSub} numberOfLines={2}>
                    {opt.subtitle}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        </Pressable>
      </Pressable>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.48)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 30,
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.16,
    shadowRadius: 20,
    elevation: 20,
  },
  handleBar: {
    width: 38,
    height: 4.5,
    borderRadius: 2.25,
    backgroundColor: '#CBD5E1',
    alignSelf: 'center',
    marginBottom: 14,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 18,
  },
  title: {
    fontSize: 19,
    fontWeight: '800',
    color: '#0F172A',
    letterSpacing: -0.2,
  },
  subtitle: {
    fontSize: 12.5,
    color: '#64748B',
    fontWeight: '500',
    marginTop: 2,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  grid: {
    flexDirection: 'row',
    gap: 10,
  },
  optionCard: {
    flex: 1,
    alignItems: 'center',
    backgroundColor: '#F8FAFC',
    borderRadius: 18,
    padding: 10,
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
  },
  optionCardSelected: {
    backgroundColor: '#EEF2FF',
    borderColor: '#4F46E5',
    shadowColor: '#4F46E5',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.16,
    shadowRadius: 8,
    elevation: 4,
  },
  thumbFrame: {
    width: '100%',
    height: 68,
    borderRadius: 13,
    overflow: 'hidden',
    marginBottom: 8,
    position: 'relative',
  },
  thumb: {
    flex: 1,
    position: 'relative',
    overflow: 'hidden',
    alignItems: 'center',
    justifyContent: 'center',
  },
  thumbAuto: {
    flexDirection: 'row',
  },
  thumbAutoLeft: {
    flex: 1,
    backgroundColor: '#EFF6FF',
    position: 'relative',
    overflow: 'hidden',
  },
  thumbAutoRight: {
    flex: 1,
    backgroundColor: '#14532D',
    position: 'relative',
    overflow: 'hidden',
  },
  satPatchA: {
    position: 'absolute',
    top: 8,
    right: -6,
    width: 34,
    height: 26,
    borderRadius: 8,
    backgroundColor: '#166534',
  },
  satPatchB: {
    position: 'absolute',
    bottom: 6,
    left: 6,
    width: 24,
    height: 20,
    borderRadius: 6,
    backgroundColor: '#064E3B',
  },
  thumbCenterBadge: {
    position: 'absolute',
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.2,
    shadowRadius: 4,
    elevation: 4,
  },
  thumbLiberty: {
    backgroundColor: '#F1F5F9',
  },
  libPark: {
    position: 'absolute',
    top: 8,
    left: 8,
    width: 28,
    height: 20,
    borderRadius: 6,
    backgroundColor: '#BBF7D0',
  },
  libRoadDiag: {
    position: 'absolute',
    width: 110,
    height: 5,
    backgroundColor: '#FFFFFF',
    transform: [{ rotate: '-22deg' }],
  },
  roadH: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 34,
    height: 6,
    backgroundColor: '#FFFFFF',
  },
  roadV: {
    position: 'absolute',
    top: 0,
    bottom: 0,
    left: 24,
    width: 6,
    backgroundColor: '#FDE68A',
  },
  libBlock: {
    position: 'absolute',
    bottom: 9,
    right: 10,
    width: 22,
    height: 16,
    borderRadius: 4,
    backgroundColor: '#CBD5E1',
  },
  thumbSatellite: {
    backgroundColor: '#0F291E',
  },
  satFoliageA: {
    position: 'absolute',
    top: -6,
    left: -6,
    width: 56,
    height: 42,
    borderRadius: 18,
    backgroundColor: '#14532D',
  },
  satFoliageB: {
    position: 'absolute',
    bottom: -8,
    right: -6,
    width: 58,
    height: 40,
    borderRadius: 18,
    backgroundColor: '#1E3A5F',
  },
  satRoadHint: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 44,
    height: 2.5,
    backgroundColor: 'rgba(255,255,255,0.28)',
    transform: [{ rotate: '12deg' }],
  },
  selectedBadge: {
    position: 'absolute',
    top: 6,
    right: 6,
    width: 20,
    height: 20,
    borderRadius: 10,
    backgroundColor: '#4F46E5',
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 1.5,
    borderColor: '#FFFFFF',
  },
  optionTitle: {
    fontSize: 13.5,
    fontWeight: '800',
    color: '#0F172A',
  },
  optionTitleSelected: {
    color: '#312E81',
  },
  optionSub: {
    fontSize: 10.5,
    color: '#64748B',
    textAlign: 'center',
    marginTop: 2,
    lineHeight: 14,
    fontWeight: '500',
  },
});
