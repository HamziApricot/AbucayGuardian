import React, { useEffect, useState, useRef } from 'react';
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
import { Colors, BorderRadius, Spacing } from '../constants/theme';
import {
  type AddressSuggestion,
  type UserHome,
  AT_HOME_RADIUS_METERS,
  reverseGeocodeCoordinates,
  saveUserHome,
  searchAddresses,
  markHomePromptSeen,
} from '../services/HomeService';
import { ZoneRadiusSelector } from './ZoneRadiusSelector';

interface HomeSetupModalProps {
  visible: boolean;
  userId: string;
  ownerName: string;
  existingHome?: UserHome | null;
  isFirstTimePrompt?: boolean;
  onSaved: (home: UserHome) => void;
  onClose: () => void;
}

export const HomeSetupModal: React.FC<HomeSetupModalProps> = ({
  visible,
  userId,
  ownerName,
  existingHome,
  isFirstTimePrompt = false,
  onSaved,
  onClose,
}) => {
  const [mode, setMode] = useState<'choose' | 'search'>('choose');
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<AddressSuggestion[]>([]);
  const [selectedSuggestion, setSelectedSuggestion] = useState<AddressSuggestion | null>(null);
  const [searching, setSearching] = useState(false);
  const [locatingGps, setLocatingGps] = useState(false);
  const [saving, setSaving] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [biasCoords, setBiasCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [radiusMeters, setRadiusMeters] = useState<number>(existingHome?.radiusMeters ?? AT_HOME_RADIUS_METERS);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (!visible) return;
    setErrorMsg(null);
    setSelectedSuggestion(null);
    setResults([]);
    setQuery('');
    setMode('choose');
    setRadiusMeters(existingHome?.radiusMeters ?? AT_HOME_RADIUS_METERS);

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
  }, [visible]);

  useEffect(() => {
    if (mode !== 'search') return;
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
        if (list.length === 0) {
          setErrorMsg('No matching addresses found. Try a street, barangay, or town name.');
        }
      } catch {
        setErrorMsg('Unable to search addresses right now. Check your connection.');
      } finally {
        setSearching(false);
      }
    }, 450);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [query, mode, biasCoords]);

  const handleUseCurrentGps = async () => {
    if (locatingGps || saving) return;
    setLocatingGps(true);
    setErrorMsg(null);

    try {
      const { status } = await Location.requestForegroundPermissionsAsync();
      if (status !== 'granted') {
        setErrorMsg('Location permission is needed to use your current GPS position.');
        return;
      }

      let pos = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.High,
      }).catch(() => null);

      if (!pos) {
        pos = await Location.getLastKnownPositionAsync().catch(() => null);
      }

      if (!pos?.coords) {
        setErrorMsg('Could not get your GPS location. Try moving outdoors or use Search Address.');
        return;
      }

      const { latitude, longitude } = pos.coords;
      const address = await reverseGeocodeCoordinates(latitude, longitude);

      setSaving(true);
      const saved = await saveUserHome({
        userId,
        ownerName,
        latitude,
        longitude,
        address,
        label: 'My Home',
        radiusMeters,
      });
      onSaved(saved);
    } catch {
      setErrorMsg('Failed to detect your current location. Please try Search Address instead.');
    } finally {
      setLocatingGps(false);
      setSaving(false);
    }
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
        setErrorMsg('No matching places found. Try adding your town or province.');
      }
    } catch {
      setErrorMsg('Address search failed. Check your internet connection.');
    } finally {
      setSearching(false);
    }
  };

  const handleConfirmSearchedHome = async () => {
    if (!selectedSuggestion || saving) return;
    setSaving(true);
    setErrorMsg(null);
    try {
      const saved = await saveUserHome({
        userId,
        ownerName,
        latitude: selectedSuggestion.latitude,
        longitude: selectedSuggestion.longitude,
        address: selectedSuggestion.fullAddress,
        label: 'My Home',
        radiusMeters,
      });
      onSaved(saved);
    } catch {
      setErrorMsg('Could not save your home address. Please try again.');
    } finally {
      setSaving(false);
    }
  };

  const handleDismiss = async () => {
    if (isFirstTimePrompt) return;
    if (userId) {
      await markHomePromptSeen(userId);
    }
    onClose();
  };

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={() => {
        if (!isFirstTimePrompt) {
          handleDismiss();
        }
      }}
    >
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={styles.backdrop}
      >
        <View style={styles.card}>
          <View style={styles.header}>
            <View style={styles.headerLeft}>
              <View style={styles.homeIconCircle}>
                <Ionicons name="home" size={22} color="#FFFFFF" />
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.title}>
                  {existingHome ? 'Update Your Home' : 'Set Your Home'}
                </Text>
                <Text style={styles.subtitle}>
                  Shared on the family map so everyone knows where your home is.
                </Text>
              </View>
            </View>
            {!isFirstTimePrompt && (
              <TouchableOpacity onPress={handleDismiss} style={styles.closeBtn}>
                <Ionicons name="close" size={20} color={Colors.textLight} />
              </TouchableOpacity>
            )}
          </View>

          {existingHome && (
            <View style={styles.currentHomeBanner}>
              <Ionicons name="checkmark-circle" size={16} color="#4F46E5" />
              <Text style={styles.currentHomeText} numberOfLines={2}>
                Current Home: {existingHome.address}
              </Text>
            </View>
          )}

          {errorMsg && (
            <View style={styles.errorBanner}>
              <Ionicons name="alert-circle" size={16} color="#DC2626" />
              <Text style={styles.errorText}>{errorMsg}</Text>
            </View>
          )}

          {mode === 'choose' ? (
            <View style={styles.optionsGroup}>
              <ZoneRadiusSelector
                value={radiusMeters}
                onChange={setRadiusMeters}
                accentColor="#4F46E5"
              />
              <TouchableOpacity
                style={styles.primaryOptionBtn}
                onPress={handleUseCurrentGps}
                disabled={locatingGps || saving}
                activeOpacity={0.85}
              >
                <View style={styles.optionIconWrap}>
                  {locatingGps || saving ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Ionicons name="locate" size={22} color="#FFFFFF" />
                  )}
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.primaryOptionTitle}>
                    {locatingGps ? 'Detecting Current Location...' : 'This Is My Home'}
                  </Text>
                  <Text style={styles.primaryOptionSub}>
                    Use your current GPS coordinates right now
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color="#C7D2FE" />
              </TouchableOpacity>

              <TouchableOpacity
                style={styles.secondaryOptionBtn}
                onPress={() => {
                  setErrorMsg(null);
                  setMode('search');
                }}
                disabled={locatingGps || saving}
                activeOpacity={0.85}
              >
                <View style={[styles.optionIconWrap, styles.secondaryIconWrap]}>
                  <Ionicons name="search" size={20} color="#4F46E5" />
                </View>
                <View style={{ flex: 1 }}>
                  <Text style={styles.secondaryOptionTitle}>Search Address</Text>
                  <Text style={styles.secondaryOptionSub}>
                    Find your street, barangay, or neighborhood on the map
                  </Text>
                </View>
                <Ionicons name="chevron-forward" size={18} color="#94A3B8" />
              </TouchableOpacity>

              {!isFirstTimePrompt && (
                <TouchableOpacity onPress={handleDismiss} style={styles.laterBtn}>
                  <Text style={styles.laterText}>Cancel</Text>
                </TouchableOpacity>
              )}
            </View>
          ) : (
            <View style={styles.searchSection}>
              <View style={styles.searchBarRow}>
                <TouchableOpacity
                  onPress={() => {
                    setMode('choose');
                    setSelectedSuggestion(null);
                    setErrorMsg(null);
                  }}
                  style={styles.backBtn}
                >
                  <Ionicons name="arrow-back" size={18} color={Colors.text} />
                </TouchableOpacity>
                <View style={styles.inputBox}>
                  <Ionicons name="search" size={16} color={Colors.textLight} />
                  <TextInput
                    style={styles.input}
                    value={query}
                    onChangeText={(txt) => {
                      setQuery(txt);
                      setSelectedSuggestion(null);
                    }}
                    placeholder="Search street, barangay, town..."
                    placeholderTextColor="#94A3B8"
                    returnKeyType="search"
                    onSubmitEditing={handleManualSearch}
                    autoFocus
                  />
                  {query.length > 0 && (
                    <TouchableOpacity onPress={() => setQuery('')}>
                      <Ionicons name="close-circle" size={17} color="#94A3B8" />
                    </TouchableOpacity>
                  )}
                </View>
                <TouchableOpacity
                  onPress={handleManualSearch}
                  style={styles.goSearchBtn}
                  disabled={searching}
                >
                  {searching ? (
                    <ActivityIndicator size="small" color="#FFFFFF" />
                  ) : (
                    <Text style={styles.goSearchText}>Find</Text>
                  )}
                </TouchableOpacity>
              </View>

              <ScrollView style={styles.resultsList} keyboardShouldPersistTaps="handled">
                {results.map((item) => {
                  const isSelected = selectedSuggestion?.id === item.id;
                  return (
                    <TouchableOpacity
                      key={item.id}
                      style={[styles.resultRow, isSelected && styles.resultRowSelected]}
                      onPress={() => setSelectedSuggestion(item)}
                      activeOpacity={0.8}
                    >
                      <Ionicons
                        name={isSelected ? 'home' : 'location-outline'}
                        size={18}
                        color={isSelected ? '#4F46E5' : '#64748B'}
                      />
                      <View style={{ flex: 1 }}>
                        <Text style={[styles.resultTitle, isSelected && { color: '#312E81' }]}>
                          {item.title}
                        </Text>
                        {item.subtitle ? (
                          <Text style={styles.resultSub} numberOfLines={2}>
                            {item.subtitle}
                          </Text>
                        ) : null}
                      </View>
                      {isSelected && (
                        <Ionicons name="checkmark-circle" size={20} color="#4F46E5" />
                      )}
                    </TouchableOpacity>
                  );
                })}
              </ScrollView>

              {selectedSuggestion && (
                <>
                  <ZoneRadiusSelector
                    value={radiusMeters}
                    onChange={setRadiusMeters}
                    accentColor="#4F46E5"
                  />
                  <TouchableOpacity
                    style={styles.confirmSaveBtn}
                    onPress={handleConfirmSearchedHome}
                    disabled={saving}
                    activeOpacity={0.85}
                  >
                    {saving ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <>
                        <Ionicons name="home" size={18} color="#FFFFFF" />
                        <Text style={styles.confirmSaveText} numberOfLines={1}>
                          Save as My Home
                        </Text>
                      </>
                    )}
                  </TouchableOpacity>
                </>
              )}
            </View>
          )}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
};

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    backgroundColor: 'rgba(13, 31, 78, 0.72)',
    justifyContent: 'flex-end',
  },
  card: {
    backgroundColor: Colors.white,
    borderTopLeftRadius: BorderRadius.xl,
    borderTopRightRadius: BorderRadius.xl,
    padding: Spacing.lg,
    paddingBottom: 28,
    maxHeight: '88%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    marginBottom: 14,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    flex: 1,
    paddingRight: 8,
  },
  homeIconCircle: {
    width: 44,
    height: 44,
    borderRadius: 14,
    backgroundColor: '#4F46E5',
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    fontSize: 18,
    fontWeight: '800',
    color: Colors.text,
  },
  subtitle: {
    fontSize: 12.5,
    color: Colors.textLight,
    marginTop: 2,
    lineHeight: 17,
  },
  closeBtn: {
    width: 32,
    height: 32,
    borderRadius: 16,
    backgroundColor: Colors.background,
    alignItems: 'center',
    justifyContent: 'center',
  },
  currentHomeBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#EEF2FF',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#C7D2FE',
  },
  currentHomeText: {
    flex: 1,
    fontSize: 12,
    fontWeight: '600',
    color: '#312E81',
  },
  errorBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#FEF2F2',
    borderRadius: 10,
    padding: 10,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#FECACA',
  },
  errorText: {
    flex: 1,
    fontSize: 12,
    color: '#B91C1C',
    fontWeight: '600',
  },
  optionsGroup: {
    gap: 12,
  },
  primaryOptionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#4F46E5',
    borderRadius: 16,
    padding: 15,
  },
  optionIconWrap: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: 'rgba(255,255,255,0.2)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  primaryOptionTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  primaryOptionSub: {
    fontSize: 12,
    color: '#E0E7FF',
    marginTop: 2,
  },
  secondaryOptionBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    backgroundColor: '#F8FAFC',
    borderRadius: 16,
    padding: 15,
    borderWidth: 1.5,
    borderColor: '#E2E8F0',
  },
  secondaryIconWrap: {
    backgroundColor: '#EEF2FF',
  },
  secondaryOptionTitle: {
    fontSize: 15.5,
    fontWeight: '800',
    color: Colors.text,
  },
  secondaryOptionSub: {
    fontSize: 12,
    color: Colors.textLight,
    marginTop: 2,
  },
  laterBtn: {
    alignItems: 'center',
    paddingVertical: 10,
  },
  laterText: {
    fontSize: 13.5,
    fontWeight: '600',
    color: Colors.textLight,
  },
  searchSection: {
    gap: 10,
  },
  searchBarRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  backBtn: {
    width: 38,
    height: 42,
    borderRadius: 10,
    backgroundColor: '#F1F5F9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  inputBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: '#F8FAFC',
    borderWidth: 1.5,
    borderColor: '#CBD5E1',
    borderRadius: 12,
    paddingHorizontal: 10,
    height: 42,
  },
  input: {
    flex: 1,
    fontSize: 14,
    color: Colors.text,
  },
  goSearchBtn: {
    backgroundColor: '#4F46E5',
    borderRadius: 10,
    paddingHorizontal: 14,
    height: 42,
    alignItems: 'center',
    justifyContent: 'center',
  },
  goSearchText: {
    color: '#FFFFFF',
    fontSize: 13.5,
    fontWeight: '700',
  },
  resultsList: {
    maxHeight: 240,
  },
  resultRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    padding: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#E2E8F0',
    marginBottom: 8,
    backgroundColor: '#FFFFFF',
  },
  resultRowSelected: {
    borderColor: '#4F46E5',
    backgroundColor: '#EEF2FF',
  },
  resultTitle: {
    fontSize: 13.5,
    fontWeight: '700',
    color: Colors.text,
  },
  resultSub: {
    fontSize: 11.5,
    color: Colors.textLight,
    marginTop: 2,
  },
  confirmSaveBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    backgroundColor: '#4F46E5',
    borderRadius: 14,
    paddingVertical: 14,
    marginTop: 4,
  },
  confirmSaveText: {
    color: '#FFFFFF',
    fontSize: 15,
    fontWeight: '800',
  },
});
