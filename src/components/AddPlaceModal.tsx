import React, { useEffect, useRef, useState } from 'react';
import {
  Modal,
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  ActivityIndicator,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import * as Location from 'expo-location';
import { Colors, Spacing } from '../constants/theme';
import {
  type AddressSuggestion,
  reverseGeocodeCoordinates,
  searchAddresses,
} from '../services/HomeService';
import {
  PLACE_PRESETS,
  DEFAULT_PLACE_RADIUS_METERS,
  getPresetForCategory,
  saveUserPlace,
  deleteUserPlace,
  type PlaceCategory,
  type PlacePreset,
  type SavedPlace,
} from '../services/PlaceService';
import { ZoneRadiusSelector } from './ZoneRadiusSelector';

export interface PickedPlaceDraft {
  category: PlaceCategory;
  label: string;
  latitude: number;
  longitude: number;
  address: string;
  radiusMeters?: number;
}

interface AddPlaceModalProps {
  visible: boolean;
  userId: string;
  ownerName: string;
  savedPlaces: SavedPlace[];
  pickedDraft?: PickedPlaceDraft | null;
  onStartMapPick: (draft: {
    category: PlaceCategory;
    label: string;
    radiusMeters: number;
    initialLat?: number;
    initialLng?: number;
  }) => void;
  onFocusPlace?: (place: SavedPlace) => void;
  onSaved: (place: SavedPlace) => void;
  onPlacesChanged: () => void;
  onClose: () => void;
}

export const AddPlaceModal: React.FC<AddPlaceModalProps> = ({
  visible,
  userId,
  ownerName,
  savedPlaces,
  pickedDraft,
  onStartMapPick,
  onFocusPlace,
  onSaved,
  onPlacesChanged,
  onClose,
}) => {
  const [step, setStep] = useState<'menu' | 'configure'>('menu');
  const [selectedPreset, setSelectedPreset] = useState<PlacePreset>(PLACE_PRESETS[0]);
  const [labelInput, setLabelInput] = useState('School');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AddressSuggestion[]>([]);
  const [chosenLocation, setChosenLocation] = useState<{
    latitude: number;
    longitude: number;
    address: string;
  } | null>(null);
  const [searching, setSearching] = useState(false);
  const [locatingGps, setLocatingGps] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [biasCoords, setBiasCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [radiusMeters, setRadiusMeters] = useState<number>(DEFAULT_PLACE_RADIUS_METERS);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!visible) return;
    setErrorMsg(null);
    Location.getLastKnownPositionAsync()
      .then((pos) => {
        if (pos?.coords) {
          setBiasCoords({
            latitude: pos.coords.latitude,
            longitude: pos.coords.longitude,
          });
        }
      })
      .catch(() => {});

    if (pickedDraft) {
      const preset = getPresetForCategory(pickedDraft.category);
      setSelectedPreset(preset);
      setLabelInput(pickedDraft.label || preset.defaultLabel);
      setRadiusMeters(pickedDraft.radiusMeters ?? DEFAULT_PLACE_RADIUS_METERS);
      setChosenLocation({
        latitude: pickedDraft.latitude,
        longitude: pickedDraft.longitude,
        address: pickedDraft.address,
      });
      setStep('configure');
    } else {
      setStep('menu');
      setChosenLocation(null);
      setResults([]);
      setQuery('');
      setRadiusMeters(DEFAULT_PLACE_RADIUS_METERS);
    }
  }, [visible, pickedDraft]);

  useEffect(() => {
    if (!visible || step !== 'configure') return;
    if (debounceRef.current) clearTimeout(debounceRef.current);

    const trimmed = query.trim();
    if (trimmed.length < 3) {
      setResults([]);
      return;
    }

    debounceRef.current = setTimeout(async () => {
      setSearching(true);
      setErrorMsg(null);
      try {
        const list = await searchAddresses(trimmed, biasCoords);
        setResults(list);
      } catch {
        setErrorMsg('Address search unavailable right now. You can locate on map instead.');
      } finally {
        setSearching(false);
      }
    }, 420);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [visible, step, query, biasCoords]);

  const handleSelectPreset = (preset: PlacePreset) => {
    setSelectedPreset(preset);
    setLabelInput(preset.defaultLabel);
    setChosenLocation(null);
    setQuery('');
    setResults([]);
    setErrorMsg(null);
    setStep('configure');
  };

  const handleManualSearch = async () => {
    const trimmed = query.trim();
    if (trimmed.length < 2) {
      setErrorMsg('Enter at least 2 characters to search an address.');
      return;
    }
    setSearching(true);
    setErrorMsg(null);
    try {
      const list = await searchAddresses(trimmed, biasCoords);
      setResults(list);
      if (list.length === 0) {
        setErrorMsg('No matching address found. Try "Locate on Map" to pin it directly.');
      }
    } catch {
      setErrorMsg('Unable to search online right now. Use "Locate on Map" or GPS instead.');
    } finally {
      setSearching(false);
    }
  };

  const handleUseCurrentGps = async () => {
    if (locatingGps || saving) return;
    setLocatingGps(true);
    setErrorMsg(null);
    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setErrorMsg('Location permission is required to use your current GPS position.');
        return;
      }
      let pos = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.High }).catch(() => null);
      if (!pos) pos = await Location.getLastKnownPositionAsync().catch(() => null);
      if (!pos?.coords) {
        setErrorMsg('GPS position unavailable. Try "Locate on Map" instead.');
        return;
      }
      const { latitude, longitude } = pos.coords;
      const address = await reverseGeocodeCoordinates(latitude, longitude);
      setChosenLocation({ latitude, longitude, address });
    } catch {
      setErrorMsg('Failed to read GPS location.');
    } finally {
      setLocatingGps(false);
    }
  };

  const handleSavePlace = async () => {
    if (!chosenLocation || saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const saved = await saveUserPlace({
        userId,
        ownerName,
        category: selectedPreset.category,
        label: labelInput.trim() || selectedPreset.defaultLabel,
        address: chosenLocation.address,
        latitude: chosenLocation.latitude,
        longitude: chosenLocation.longitude,
        radiusMeters,
      });
      if (saved) {
        onSaved(saved);
      } else {
        setErrorMsg('Please choose a valid location on the map or via address search.');
      }
    } catch {
      setErrorMsg('Could not save place. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteSaved = async (placeId: string) => {
    await deleteUserPlace(userId, placeId);
    onPlacesChanged();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={onClose}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.backdrop}
      >
        <View style={styles.sheet}>
          <View style={styles.handle} />

          {/* Header */}
          <View style={styles.header}>
            {step === 'configure' ? (
              <TouchableOpacity
                style={styles.backIconBtn}
                onPress={() => {
                  setStep('menu');
                  setErrorMsg(null);
                }}
              >
                <Ionicons name="arrow-back" size={18} color={Colors.text} />
              </TouchableOpacity>
            ) : (
              <View style={[styles.headerBadgeIcon, { backgroundColor: Colors.secondary }]}>
                <Ionicons name="add-circle" size={20} color="#FFFFFF" />
              </View>
            )}

            <View style={{ flex: 1 }}>
              <Text style={styles.title}>
                {step === 'menu' ? 'Add a Place' : `Add ${selectedPreset.title}`}
              </Text>
              <Text style={styles.subtitle}>
                {step === 'menu'
                  ? 'Pin school, work, home, or important family places'
                  : 'Search an address or drop a pin right on the map'}
              </Text>
            </View>

            <TouchableOpacity style={styles.closeBtn} onPress={onClose}>
              <Ionicons name="close" size={19} color={Colors.textLight} />
            </TouchableOpacity>
          </View>

          {errorMsg && (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={16} color="#DC2626" />
              <Text style={styles.errorText}>{errorMsg}</Text>
            </View>
          )}

          {step === 'menu' ? (
            <ScrollView style={styles.scrollBody} showsVerticalScrollIndicator={false}>
              <View style={styles.presetGrid}>
                {PLACE_PRESETS.map((preset) => (
                  <TouchableOpacity
                    key={preset.category}
                    style={styles.presetCard}
                    onPress={() => handleSelectPreset(preset)}
                    activeOpacity={0.82}
                  >
                    <View style={[styles.presetIconWrap, { backgroundColor: `${preset.color}18` }]}>
                      <Ionicons name={preset.icon as any} size={22} color={preset.color} />
                    </View>
                    <Text style={styles.presetTitle}>{preset.title}</Text>
                    <Text style={styles.presetSub} numberOfLines={2}>
                      {preset.subtitle}
                    </Text>
                  </TouchableOpacity>
                ))}
              </View>

              {savedPlaces.length > 0 && (
                <View style={styles.savedSection}>
                  <Text style={styles.savedHeading}>Saved Places ({savedPlaces.length})</Text>
                  {savedPlaces.map((place) => {
                    const preset = getPresetForCategory(place.category);
                    return (
                      <TouchableOpacity
                        key={place.id}
                        style={styles.savedRow}
                        activeOpacity={0.82}
                        onPress={() => {
                          onFocusPlace?.(place);
                          onClose();
                        }}
                      >
                        <View style={[styles.savedIconCircle, { backgroundColor: preset.color }]}>
                          <Ionicons name={preset.icon as any} size={15} color="#FFFFFF" />
                        </View>
                        <View style={{ flex: 1 }}>
                          <Text style={styles.savedTitle} numberOfLines={1}>
                            {place.label} • {place.radiusMeters ?? DEFAULT_PLACE_RADIUS_METERS}m
                          </Text>
                          <Text style={styles.savedAddr} numberOfLines={1}>
                            {place.address}
                          </Text>
                        </View>
                        <TouchableOpacity
                          onPress={() => handleDeleteSaved(place.id)}
                          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}
                          style={styles.deleteIconBtn}
                        >
                          <Ionicons name="trash-outline" size={16} color="#EF4444" />
                        </TouchableOpacity>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}
              <View style={{ height: 14 }} />
            </ScrollView>
          ) : (
            <ScrollView
              style={styles.scrollBody}
              keyboardShouldPersistTaps="handled"
              showsVerticalScrollIndicator={false}
            >
              {/* Place Label */}
              <Text style={styles.fieldLabel}>Place Name</Text>
              <View style={styles.nameInputWrap}>
                <View style={[styles.miniCategoryBadge, { backgroundColor: selectedPreset.color }]}>
                  <Ionicons name={selectedPreset.icon as any} size={14} color="#FFFFFF" />
                </View>
                <TextInput
                  style={styles.nameInput}
                  value={labelInput}
                  onChangeText={setLabelInput}
                  placeholder={selectedPreset.defaultLabel}
                  placeholderTextColor={Colors.textMuted}
                  maxLength={28}
                />
              </View>

              {/* Quick Choice Buttons: Locate on Map & Current GPS */}
              <View style={styles.quickActionRow}>
                <TouchableOpacity
                  style={styles.locateMapBtn}
                  activeOpacity={0.85}
                  onPress={() =>
                    onStartMapPick({
                      category: selectedPreset.category,
                      label: labelInput.trim() || selectedPreset.defaultLabel,
                      radiusMeters,
                      initialLat: chosenLocation?.latitude,
                      initialLng: chosenLocation?.longitude,
                    })
                  }
                >
                  <Ionicons name="map" size={18} color="#FFFFFF" />
                  <Text style={styles.locateMapBtnText}>Locate on Map</Text>
                </TouchableOpacity>

                <TouchableOpacity
                  style={styles.gpsBtn}
                  activeOpacity={0.85}
                  onPress={handleUseCurrentGps}
                  disabled={locatingGps}
                >
                  {locatingGps ? (
                    <ActivityIndicator size="small" color="#4F46E5" />
                  ) : (
                    <Ionicons name="navigate-circle" size={18} color="#4F46E5" />
                  )}
                  <Text style={styles.gpsBtnText}>Current GPS</Text>
                </TouchableOpacity>
              </View>

              {/* Address Search */}
              <Text style={styles.fieldLabel}>Or Search Address</Text>
              <View style={styles.searchRow}>
                <Ionicons name="search" size={17} color={Colors.textLight} />
                <TextInput
                  style={styles.searchInput}
                  value={query}
                  onChangeText={setQuery}
                  placeholder="Search school, workplace, street..."
                  placeholderTextColor={Colors.textMuted}
                  returnKeyType="search"
                  onSubmitEditing={handleManualSearch}
                />
                {query.length > 0 && (
                  <TouchableOpacity
                    onPress={() => {
                      setQuery('');
                      setResults([]);
                    }}
                  >
                    <Ionicons name="close-circle" size={17} color={Colors.textMuted} />
                  </TouchableOpacity>
                )}
              </View>

              {searching && (
                <View style={styles.loadingRow}>
                  <ActivityIndicator size="small" color={selectedPreset.color} />
                  <Text style={styles.loadingText}>Searching places...</Text>
                </View>
              )}

              {results.length > 0 && (
                <View style={styles.resultsBox}>
                  {results.slice(0, 5).map((item) => {
                    const isPicked =
                      chosenLocation &&
                      Math.abs(chosenLocation.latitude - item.latitude) < 1e-6 &&
                      Math.abs(chosenLocation.longitude - item.longitude) < 1e-6;
                    return (
                      <TouchableOpacity
                        key={item.id}
                        style={[styles.resultRow, isPicked && styles.resultRowActive]}
                        onPress={() =>
                          setChosenLocation({
                            latitude: item.latitude,
                            longitude: item.longitude,
                            address: item.fullAddress,
                          })
                        }
                      >
                        <Ionicons
                          name={isPicked ? 'checkmark-circle' : 'location-outline'}
                          size={18}
                          color={isPicked ? '#16A34A' : selectedPreset.color}
                        />
                        <View style={{ flex: 1 }}>
                          <Text style={styles.resultTitle} numberOfLines={1}>
                            {item.title}
                          </Text>
                          {!!item.subtitle && (
                            <Text style={styles.resultSub} numberOfLines={1}>
                              {item.subtitle}
                            </Text>
                          )}
                        </View>
                      </TouchableOpacity>
                    );
                  })}
                </View>
              )}

              {chosenLocation && (
                <View style={styles.selectedCard}>
                  <View style={styles.selectedHeader}>
                    <Ionicons name="checkmark-circle" size={18} color="#16A34A" />
                    <Text style={styles.selectedBadgeText}>Location Selected</Text>
                    <TouchableOpacity
                      onPress={() =>
                        onStartMapPick({
                          category: selectedPreset.category,
                          label: labelInput.trim() || selectedPreset.defaultLabel,
                          radiusMeters,
                          initialLat: chosenLocation.latitude,
                          initialLng: chosenLocation.longitude,
                        })
                      }
                    >
                      <Text style={styles.adjustMapLink}>Adjust on Map</Text>
                    </TouchableOpacity>
                  </View>
                  <Text style={styles.selectedAddr}>{chosenLocation.address}</Text>
                  <Text style={styles.selectedCoords}>
                    {chosenLocation.latitude.toFixed(5)}, {chosenLocation.longitude.toFixed(5)}
                  </Text>
                </View>
              )}

              <ZoneRadiusSelector
                value={radiusMeters}
                onChange={setRadiusMeters}
                accentColor={selectedPreset.color}
              />

              <TouchableOpacity
                style={[
                  styles.saveBtn,
                  { backgroundColor: chosenLocation ? selectedPreset.color : '#CBD5E1' },
                ]}
                onPress={handleSavePlace}
                disabled={!chosenLocation || saving}
                activeOpacity={0.85}
              >
                {saving ? (
                  <ActivityIndicator size="small" color="#FFFFFF" />
                ) : (
                  <Ionicons name="checkmark-done" size={19} color="#FFFFFF" />
                )}
                <Text style={styles.saveBtnText}>
                  {saving ? 'Saving Place...' : `Save ${labelInput.trim() || selectedPreset.defaultLabel}`}
                </Text>
              </TouchableOpacity>
              <View style={{ height: 18 }} />
            </ScrollView>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(15, 23, 42, 0.56)',
    justifyContent: 'flex-end',
  },
  sheet: {
    backgroundColor: '#FFFFFF',
    borderTopLeftRadius: 28,
    borderTopRightRadius: 28,
    paddingHorizontal: 18,
    paddingTop: 10,
    paddingBottom: Platform.OS === 'ios' ? 28 : 18,
    maxHeight: '88%',
    shadowColor: '#0F172A',
    shadowOffset: { width: 0, height: -8 },
    shadowOpacity: 0.2,
    shadowRadius: 20,
    elevation: 20,
  },
  handle: {
    alignSelf: 'center',
    width: 42,
    height: 4.5,
    borderRadius: 3,
    backgroundColor: '#CBD5E1',
    marginBottom: 12,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 12,
  },
  headerBadgeIcon: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  backIconBtn: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 19,
    fontWeight: '800',
    color: Colors.text,
  },
  subtitle: {
    fontSize: 12.5,
    color: Colors.textLight,
    marginTop: 2,
  },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderWidth: 1,
    borderColor: '#FECACA',
    borderRadius: 12,
    padding: 10,
    marginBottom: 10,
  },
  errorText: {
    flex: 1,
    color: '#B91C1C',
    fontSize: 12,
    fontWeight: '600',
  },
  scrollBody: {
    maxHeight: 520,
  },
  presetGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 10,
    marginBottom: 14,
  },
  presetCard: {
    width: '48.2%',
    backgroundColor: '#F8FAFC',
    borderRadius: 18,
    padding: 13,
    borderWidth: 1.2,
    borderColor: '#E2E8F0',
  },
  presetIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  presetTitle: {
    fontSize: 14.5,
    fontWeight: '800',
    color: Colors.text,
  },
  presetSub: {
    fontSize: 11.5,
    color: Colors.textLight,
    marginTop: 3,
    lineHeight: 15,
  },
  savedSection: {
    marginTop: 4,
    borderTopWidth: 1,
    borderTopColor: '#F1F5F9',
    paddingTop: 12,
  },
  savedHeading: {
    fontSize: 12.5,
    fontWeight: '800',
    color: Colors.textLight,
    textTransform: 'uppercase',
    letterSpacing: 0.6,
    marginBottom: 8,
  },
  savedRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    padding: 10,
    marginBottom: 8,
  },
  savedIconCircle: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  savedTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    color: Colors.text,
  },
  savedAddr: {
    fontSize: 11.5,
    color: Colors.textLight,
    marginTop: 1,
  },
  deleteIconBtn: {
    padding: 6,
  },
  fieldLabel: {
    fontSize: 12,
    fontWeight: '700',
    color: '#475569',
    marginBottom: 6,
    marginTop: 4,
  },
  nameInputWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    paddingHorizontal: 12,
    marginBottom: 12,
  },
  miniCategoryBadge: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  nameInput: {
    flex: 1,
    height: 44,
    fontSize: 14.5,
    fontWeight: '700',
    color: Colors.text,
  },
  quickActionRow: {
    flexDirection: 'row',
    gap: 10,
    marginBottom: 14,
  },
  locateMapBtn: {
    flex: 1.35,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#0D1F4E',
    paddingVertical: 12,
    borderRadius: 14,
  },
  locateMapBtnText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '800',
  },
  gpsBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: '#EEF2FF',
    borderWidth: 1.2,
    borderColor: '#C7D2FE',
    paddingVertical: 12,
    borderRadius: 14,
  },
  gpsBtnText: {
    color: '#4F46E5',
    fontSize: 13,
    fontWeight: '700',
  },
  searchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 14,
    paddingHorizontal: 12,
    marginBottom: 8,
  },
  searchInput: {
    flex: 1,
    height: 42,
    fontSize: 14,
    color: Colors.text,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
  },
  loadingText: {
    fontSize: 12.5,
    color: Colors.textLight,
  },
  resultsBox: {
    backgroundColor: '#FFFFFF',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 14,
    marginBottom: 10,
    overflow: 'hidden',
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
  },
  resultRowActive: {
    backgroundColor: '#ECFDF5',
  },
  resultTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    color: Colors.text,
  },
  resultSub: {
    fontSize: 11.5,
    color: Colors.textLight,
    marginTop: 1,
  },
  selectedCard: {
    backgroundColor: '#F0FDF4',
    borderWidth: 1.2,
    borderColor: '#BBF7D0',
    borderRadius: 14,
    padding: 12,
    marginBottom: 12,
  },
  selectedHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  selectedBadgeText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '800',
    color: '#15803D',
  },
  adjustMapLink: {
    fontSize: 12,
    fontWeight: '700',
    color: '#2563EB',
  },
  selectedAddr: {
    fontSize: 13,
    fontWeight: '600',
    color: Colors.text,
    lineHeight: 18,
  },
  selectedCoords: {
    fontSize: 11,
    color: Colors.textLight,
    marginTop: 3,
  },
  saveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 14,
    borderRadius: 16,
    marginTop: 4,
  },
  saveBtnText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
});
