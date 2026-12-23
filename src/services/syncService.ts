import { useEffect, useRef, useState, useCallback } from 'react';
import { AppState, AppStateStatus, Platform } from 'react-native';
import * as Network from 'expo-network';
import { flushPendingWritesSafe } from '../config/firebase';

export type SyncConnectionState = 'online' | 'syncing' | 'offline';

export interface SyncStatusInfo {
  state: SyncConnectionState;
  networkType: string;
}

/**
 * Lightweight, zero-lag Wi-Fi & mobile network connectivity monitor.
 * - Debounces rapid Wi-Fi handover events so it NEVER causes re-render storms or ANR.
 * - Probes real reachability on any Wi-Fi (including captive/public/corporate Wi-Fi).
 * - Flushes pending Firestore writes cleanly without tearing down active listeners.
 */
export function useWifiSyncMonitor(): SyncStatusInfo & { triggerSync: () => Promise<void> } {
  const [info, setInfo] = useState<SyncStatusInfo>({
    state: 'online',
    networkType: 'Wi-Fi',
  });
  const syncingRef = useRef(false);
  const lastCheckRef = useRef(0);

  const performSync = useCallback(async (netTypeLabel?: string, force = false) => {
    const now = Date.now();
    if (syncingRef.current) return;
    if (!force && now - lastCheckRef.current < 3000) return;

    syncingRef.current = true;
    lastCheckRef.current = now;

    if (force) {
      setInfo((prev) => ({
        state: 'syncing',
        networkType: netTypeLabel ?? prev.networkType,
      }));
    }

    const ok = await flushPendingWritesSafe();
    syncingRef.current = false;

    setInfo((prev) => {
      const nextState: SyncConnectionState = ok ? 'online' : 'offline';
      const nextType = netTypeLabel ?? prev.networkType;
      if (prev.state === nextState && prev.networkType === nextType) return prev;
      return { state: nextState, networkType: nextType };
    });
  }, []);

  useEffect(() => {
    let mounted = true;
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;

    const handleNetState = (net: Network.NetworkState) => {
      if (!mounted) return;
      const connected = Boolean(net.isConnected && net.isInternetReachable !== false);
      const typeLabel =
        net.type === Network.NetworkStateType.WIFI
          ? 'Wi-Fi'
          : net.type === Network.NetworkStateType.CELLULAR
            ? '4G/5G'
            : net.type === Network.NetworkStateType.ETHERNET
              ? 'Mạng dây'
              : 'Mạng';

      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        if (!mounted) return;
        if (connected) {
          void performSync(typeLabel, false);
        } else {
          setInfo((prev) =>
            prev.state === 'offline' ? prev : { state: 'offline', networkType: 'Ngoại tuyến' }
          );
        }
      }, 600);
    };

    Network.getNetworkStateAsync()
      .then(handleNetState)
      .catch(() => {});

    const netSub = Network.addNetworkStateListener(handleNetState);

    const appStateSub = AppState.addEventListener('change', (next: AppStateStatus) => {
      if (next === 'active') {
        Network.getNetworkStateAsync()
          .then(handleNetState)
          .catch(() => {});
      }
    });

    const onWebOnline = () => void performSync('Wi-Fi', false);
    const onWebOffline = () =>
      setInfo((prev) =>
        prev.state === 'offline' ? prev : { state: 'offline', networkType: 'Ngoại tuyến' }
      );

    if (Platform.OS === 'web' && typeof window !== 'undefined') {
      window.addEventListener('online', onWebOnline);
      window.addEventListener('offline', onWebOffline);
    }

    return () => {
      mounted = false;
      if (debounceTimer) clearTimeout(debounceTimer);
      netSub?.remove();
      appStateSub.remove();
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('online', onWebOnline);
        window.removeEventListener('offline', onWebOffline);
      }
    };
  }, [performSync]);

  return {
    ...info,
    triggerSync: () => performSync(undefined, true),
  };
}
