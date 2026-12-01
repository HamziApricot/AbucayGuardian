import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import NetInfo from '@react-native-community/netinfo';
import { AppState, AppStateStatus } from 'react-native';
import { supabase } from '../lib/supabase';
import { useAuth } from './AuthContext';
import { getTrackingStatus } from '../utils/tracking';

// ─── Phone & Avatar helpers ──────────────────────────────────────────────────
export function sanitizePhoneNumber(raw?: string | null): string {
    if (!raw || typeof raw !== 'string') return '';
    const trimmed = raw.trim();
    if (!trimmed) return '';
    const digits = trimmed.replace(/\D/g, '');
    // Reject bare "+63", "63", or incomplete prefixes
    if (digits === '63' || digits.length < 7) return '';
    if (digits.startsWith('63') && digits.length < 11) return '';
    return trimmed;
}

export function resolveRemoteAvatarUri(raw?: string | null): string | null {
    if (!raw || typeof raw !== 'string') return null;
    const trimmed = raw.trim();
    if (!trimmed) return null;
    // Reject local file:// paths from other users' devices
    if (/^file:\/\//i.test(trimmed)) return null;
    if (/^(https?:\/\/|data:image\/)/i.test(trimmed)) return trimmed;
    const cleanPath = trimmed.replace(/^\/+/, '').replace(/^avatars\//i, '');
    const { data } = supabase.storage.from('avatars').getPublicUrl(cleanPath);
    return data?.publicUrl || null;
}

const PRESENCE_OFFLINE_GRACE_MS = 25_000;

export interface UnifiedFamilyMember {
    id: string;
    user_id: string;
    member_user_id?: string;
    name: string;
    relationship: string;
    phone: string;
    avatar_url?: string;
    lat?: number;
    lng?: number;
    battery?: number;
    is_charging?: boolean;
    updated_at?: string;
    dwell_arrived_at?: string | null;
    isOnline?: boolean;
    member?: any;
}

interface FamilyContextValue {
    members: UnifiedFamilyMember[];
    loading: boolean;
    refreshing: boolean;
    isLocalOnline: boolean;
    onlineUserIds: Record<string, boolean>;
    refreshMembers: (options?: { silent?: boolean }) => Promise<void>;
    isMemberActiveNow: (member: { id: string; member_user_id?: string; updated_at?: string; lat?: number; lng?: number }) => boolean;
}

const FamilyContext = createContext<FamilyContextValue | undefined>(undefined);

const FAMILY_CACHE_KEY_PREFIX = 'family_unified_cache_v1_';

export const FamilyProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const { user, userProfile } = useAuth();
    const [members, setMembers] = useState<UnifiedFamilyMember[]>([]);
    const [loading, setLoading] = useState(true);
    const [refreshing, setRefreshing] = useState(false);
    const [isLocalOnline, setIsLocalOnline] = useState(true);
    const [onlineUserIds, setOnlineUserIds] = useState<Record<string, boolean>>({});

    const membersRef = useRef<UnifiedFamilyMember[]>([]);
    membersRef.current = members;
    const isFetchingRef = useRef(false);
    const fetchDebounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const presenceLeftAtRef = useRef<Record<string, number>>({});

    // Load cached family list on mount/user change
    useEffect(() => {
        if (!user?.id) {
            setMembers([]);
            setOnlineUserIds({});
            setLoading(false);
            return;
        }

        let cancelled = false;
        (async () => {
            try {
                const cached = await AsyncStorage.getItem(`${FAMILY_CACHE_KEY_PREFIX}${user.id}`);
                if (!cancelled && cached) {
                    const parsed = JSON.parse(cached);
                    if (Array.isArray(parsed) && membersRef.current.length === 0) {
                        setMembers(parsed);
                        setLoading(false);
                    }
                }
            } catch {
                // ignore cache read errors
            }
        })();

        return () => {
            cancelled = true;
        };
    }, [user?.id]);

    // Network connectivity (only mark offline when explicitly disconnected)
    useEffect(() => {
        const unsubscribe = NetInfo.addEventListener((state) => {
            const connected = state.isConnected !== false;
            setIsLocalOnline(connected);
        });
        return () => unsubscribe();
    }, []);

    const refreshMembers = useCallback(async (options?: { silent?: boolean }) => {
        if (!user?.id) return;
        if (isFetchingRef.current) return;
        isFetchingRef.current = true;

        if (!options?.silent && membersRef.current.length === 0) {
            setLoading(true);
        }

        try {
            // 1. Fetch direct and reciprocal relationships in parallel (non-blocking)
            const [directRes, reverseRes] = await Promise.allSettled([
                supabase
                    .from('family_members')
                    .select('member_user_id, relationship, name, phone')
                    .eq('user_id', user.id),
                supabase
                    .from('family_members')
                    .select('user_id, relationship')
                    .eq('member_user_id', user.id),
            ]);

            const directRows = directRes.status === 'fulfilled' && !directRes.value.error ? directRes.value.data || [] : [];
            const reverseRows = reverseRes.status === 'fulfilled' && !reverseRes.value.error ? reverseRes.value.data || [] : [];

            const directIds = new Set(directRows.map((d: any) => d.member_user_id).filter(Boolean));
            const allMemberIds = Array.from(
                new Set([
                    ...directRows.map((d: any) => d.member_user_id).filter(Boolean),
                    ...reverseRows.map((r: any) => r.user_id).filter(Boolean),
                ])
            ).filter((id) => id !== user.id);

            if (allMemberIds.length === 0) {
                setMembers([]);
                AsyncStorage.setItem(`${FAMILY_CACHE_KEY_PREFIX}${user.id}`, JSON.stringify([])).catch(() => {});
                return;
            }

            // 2. Fetch profiles (with graceful fallback) and tracker telemetry in parallel
            const fetchProfilesDefensive = async () => {
                let res: any = await supabase
                    .from('users')
                    .select('id, name, phone, avatar_url, lat, lng, updated_at')
                    .in('id', allMemberIds);
                if (res.error) {
                    res = await supabase
                        .from('users')
                        .select('id, name, phone, avatar_url, updated_at')
                        .in('id', allMemberIds);
                }
                if (res.error) {
                    res = await supabase
                        .from('users')
                        .select('id, name, phone, avatar_url')
                        .in('id', allMemberIds);
                }
                return res;
            };

            const [profilesRes, trackersRes] = await Promise.all([
                fetchProfilesDefensive(),
                supabase
                    .from('tracker')
                    .select('user_id, lat, lng, battery, is_charging, updated_at, dwell_arrived_at')
                    .in('user_id', allMemberIds),
            ]);

            const profileMap = new Map<string, any>((profilesRes.data || []).map((p: any) => [p.id, p]));
            const trackerMap = new Map<string, any>((trackersRes.data || []).map((t: any) => [t.user_id, t]));
            const existingMap = new Map(membersRef.current.map((m) => [m.id, m]));

            const merged: UnifiedFamilyMember[] = allMemberIds.map((id) => {
                const direct = directRows.find((d: any) => d.member_user_id === id);
                const reverse = reverseRows.find((r: any) => r.user_id === id);
                const prof = profileMap.get(id);
                const trk = trackerMap.get(id);
                const prev = existingMap.get(id);

                // Keep whichever timestamp is newer (live broadcast vs DB)
                const dbTime = trk?.updated_at ? new Date(trk.updated_at).getTime() : 0;
                const prevTime = prev?.updated_at ? new Date(prev.updated_at).getTime() : 0;
                const usePrev = prevTime > dbTime;

                // Resolve avatar: prefer DB profile → cache; convert storage paths to public URL
                const resolvedAvatar =
                    resolveRemoteAvatarUri(prof?.avatar_url) ||
                    resolveRemoteAvatarUri(prev?.member?.avatar_url) ||
                    resolveRemoteAvatarUri(prev?.avatar_url) ||
                    null;

                const resolvedPhone =
                    sanitizePhoneNumber(prof?.phone) ||
                    sanitizePhoneNumber(direct?.phone) ||
                    sanitizePhoneNumber(prev?.phone) ||
                    '';

                return {
                    id,
                    user_id: user.id,
                    member_user_id: id,
                    name: prof?.name || prof?.full_name || direct?.name || prev?.name || 'Family Member',
                    relationship: direct?.relationship || (directIds.has(id) ? undefined : reverse?.relationship) || 'Family',
                    phone: resolvedPhone,
                    avatar_url: resolvedAvatar ?? undefined,
                    member: prev?.member
                        ? { ...prev.member, avatar_url: resolvedAvatar ?? prev.member.avatar_url, phone: resolvedPhone }
                        : resolvedAvatar || resolvedPhone
                        ? { avatar_url: resolvedAvatar ?? undefined, phone: resolvedPhone }
                        : undefined,
                    lat: usePrev ? prev?.lat ?? trk?.lat : trk?.lat ?? prev?.lat,
                    lng: usePrev ? prev?.lng ?? trk?.lng : trk?.lng ?? prev?.lng,
                    battery: usePrev ? prev?.battery ?? trk?.battery : trk?.battery ?? prev?.battery,
                    is_charging: usePrev ? prev?.is_charging ?? trk?.is_charging : trk?.is_charging ?? prev?.is_charging,
                    updated_at: usePrev ? prev?.updated_at : (trk?.updated_at || prev?.updated_at),
                    dwell_arrived_at: trk?.dwell_arrived_at ?? prev?.dwell_arrived_at ?? null,
                    isOnline: Boolean(onlineUserIds[id]),
                };
            });

            setMembers(merged);
            AsyncStorage.setItem(`${FAMILY_CACHE_KEY_PREFIX}${user.id}`, JSON.stringify(merged)).catch(() => {});
        } catch (err) {
            console.warn('[FamilyContext] refreshMembers failed:', err);
        } finally {
            isFetchingRef.current = false;
            setLoading(false);
            setRefreshing(false);
        }
    }, [user?.id, onlineUserIds]);

    const scheduleRefresh = useCallback(() => {
        if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
        fetchDebounceRef.current = setTimeout(() => {
            refreshMembers({ silent: true });
        }, 400);
    }, [refreshMembers]);

    // Unified Realtime subscriptions + Presence
    useEffect(() => {
        if (!user?.id) return;

        refreshMembers();

        // 1. Supabase Realtime Presence: instant online/offline across the whole app
        const presenceChannel = supabase.channel('family-presence', {
            config: { presence: { key: user.id } },
        });

        presenceChannel
            .on('presence', { event: 'sync' }, () => {
                const state = presenceChannel.presenceState();
                const activeIds: Record<string, boolean> = {};
                Object.keys(state).forEach((key) => {
                    if (Array.isArray(state[key]) && state[key].length > 0) {
                        activeIds[key] = true;
                        delete presenceLeftAtRef.current[key];
                    }
                });
                setOnlineUserIds(activeIds);
            })
            .on('presence', { event: 'leave' }, ({ key }: any) => {
                if (key && key !== user.id) {
                    presenceLeftAtRef.current[key] = Date.now();
                }
            })
            .subscribe(async (status: any) => {
                if (status === 'SUBSCRIBED') {
                    await presenceChannel.track({
                        user_id: user.id,
                        name: userProfile?.name || 'User',
                        online_at: new Date().toISOString(),
                    });
                }
            });

        // 2. Unified Broadcast Channel — only update telemetry fields; never touch avatar_url
        const liveChannel = supabase
            .channel('family-live-telemetry')
            .on('broadcast', { event: 'location_update' }, (payload: any) => {
                const data = payload.payload;
                if (!data?.user_id || data.user_id === user.id) return;

                setMembers((prev) =>
                    prev.map((m) =>
                        m.id === data.user_id || m.member_user_id === data.user_id
                            ? {
                                ...m,
                                lat: typeof data.lat === 'number' ? data.lat : m.lat,
                                lng: typeof data.lng === 'number' ? data.lng : m.lng,
                                battery: typeof data.battery === 'number' ? data.battery : m.battery,
                                is_charging: typeof data.is_charging === 'boolean' ? data.is_charging : m.is_charging,
                                updated_at: data.updated_at || new Date().toISOString(),
                                dwell_arrived_at: data.dwell_arrived_at !== undefined ? data.dwell_arrived_at : m.dwell_arrived_at,
                                // avatar_url deliberately NOT touched — only refreshMembers resolves it
                            }
                            : m
                    )
                );
            })
            .on('broadcast', { event: 'profile_updated' }, (payload: any) => {
                const data = payload.payload;
                if (!data?.user_id) {
                    scheduleRefresh();
                    return;
                }
                // If the broadcast carries a name/avatar, patch immediately then verify via DB
                setMembers((prev) =>
                    prev.map((m) => {
                        if (m.id !== data.user_id && m.member_user_id !== data.user_id) return m;
                        const resolvedAvatar = data.avatar_url
                            ? resolveRemoteAvatarUri(data.avatar_url) ?? m.avatar_url
                            : m.avatar_url;
                        return {
                            ...m,
                            name: data.name ?? m.name,
                            phone: data.phone ?? m.phone,
                            avatar_url: resolvedAvatar,
                            member: m.member
                                ? { ...m.member, avatar_url: resolvedAvatar ?? m.member?.avatar_url }
                                : m.member,
                        };
                    })
                );
                scheduleRefresh();
            })
            .subscribe();

        // 3. Unified Postgres Changes — tracker rows never carry avatar_url so we're safe
        const dbChannel = supabase
            .channel(`family-db-sync-${user.id}`)
            .on('postgres_changes', { event: '*', schema: 'public', table: 'tracker' }, (payload: any) => {
                const row = payload.new as any;
                if (!row?.user_id || row.user_id === user.id) return;

                setMembers((prev) =>
                    prev.map((m) =>
                        m.id === row.user_id || m.member_user_id === row.user_id
                            ? {
                                ...m,
                                lat: typeof row.lat === 'number' ? row.lat : m.lat,
                                lng: typeof row.lng === 'number' ? row.lng : m.lng,
                                battery: typeof row.battery === 'number' ? row.battery : m.battery,
                                is_charging: typeof row.is_charging === 'boolean' ? row.is_charging : m.is_charging,
                                updated_at: row.updated_at || m.updated_at,
                                dwell_arrived_at: row.dwell_arrived_at !== undefined ? row.dwell_arrived_at : m.dwell_arrived_at,
                            }
                            : m
                    )
                );
            })
            .on('postgres_changes', { event: '*', schema: 'public', table: 'family_members' }, () => {
                scheduleRefresh();
            })
            .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'users' }, () => {
                scheduleRefresh();
            })
            .subscribe();

        // 4. Refresh when app returns to foreground
        const appStateSub = AppState.addEventListener('change', (nextState: AppStateStatus) => {
            if (nextState === 'active') {
                refreshMembers({ silent: true });
            }
        });

        // 5. Fallback background sync every 20 seconds
        const pollTimer = setInterval(() => {
            refreshMembers({ silent: true });
        }, 20000);

        return () => {
            if (fetchDebounceRef.current) clearTimeout(fetchDebounceRef.current);
            clearInterval(pollTimer);
            appStateSub.remove();
            supabase.removeChannel(presenceChannel);
            supabase.removeChannel(liveChannel);
            supabase.removeChannel(dbChannel);
        };
    }, [user?.id, userProfile?.name, refreshMembers, scheduleRefresh]);

    const isMemberActiveNow = useCallback(
        (member: { id: string; member_user_id?: string; updated_at?: string; lat?: number; lng?: number }) => {
            if (!isLocalOnline) return false;
            const uid = member.member_user_id || member.id;
            if (uid && onlineUserIds[uid]) return true;

            const updatedMs = member.updated_at ? Date.parse(member.updated_at) : NaN;
            const leftAtMs = uid ? presenceLeftAtRef.current[uid] : undefined;

            // If peer left Presence and hasn't sent a newer heartbeat since leaving, mark offline after 25s
            if (leftAtMs && Date.now() - leftAtMs >= PRESENCE_OFFLINE_GRACE_MS) {
                if (!Number.isFinite(updatedMs) || updatedMs <= leftAtMs) {
                    return false;
                }
            }

            const hasLocationOrHeartbeat = Boolean((member.lat && member.lng) || member.updated_at);
            return getTrackingStatus(member.updated_at, hasLocationOrHeartbeat).isActive;
        },
        [isLocalOnline, onlineUserIds]
    );

    const value = useMemo<FamilyContextValue>(
        () => ({
            members: members.map((m) => ({ ...m, isOnline: Boolean(onlineUserIds[m.id]) })),
            loading,
            refreshing,
            isLocalOnline,
            onlineUserIds,
            refreshMembers,
            isMemberActiveNow,
        }),
        [members, loading, refreshing, isLocalOnline, onlineUserIds, refreshMembers, isMemberActiveNow]
    );

    return <FamilyContext.Provider value={value}>{children}</FamilyContext.Provider>;
};

export const useFamily = (): FamilyContextValue => {
    const ctx = useContext(FamilyContext);
    if (!ctx) {
        throw new Error('useFamily must be used within a FamilyProvider');
    }
    return ctx;
};
