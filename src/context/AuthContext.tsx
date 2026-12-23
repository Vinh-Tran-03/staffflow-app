import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import { AuthSession } from '../types/models';
import {
  getActiveProjectId,
  restoreSavedFirebaseConfig,
  switchActiveFirebaseConfig,
  flushPendingWritesSafe,
} from '../config/firebase';
import {
  ensureDefaultAdminSeeded,
  loginWithPassword,
  loginWithQrToken,
  refreshSession,
} from '../services/authService';
import {
  loginWithFace,
  loginWithFingerprint,
} from '../services/biometricService';
import {
  DbSyncControlDoc,
  subscribeDbSyncControl,
} from '../services/dbAdminService';

interface AuthContextValue {
  session: AuthSession | null;
  loading: boolean;
  firebaseReady: boolean;
  firebaseError: string | null;
  dbSyncControl: DbSyncControlDoc | null;
  signIn: (username: string, password: string) => Promise<void>;
  signInWithQr: (token: string) => Promise<void>;
  signInWithFace: (imageUri: string, usernameHint?: string) => Promise<{ similarity: number }>;
  signInWithFingerprint: () => Promise<void>;
  signOut: () => Promise<void>;
  reloadSession: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

/**
 * Security Policy (Requirement 5):
 * Session is kept strictly in memory — NEVER persisted to AsyncStorage.
 * Whenever the user closes the app and reopens it, they MUST authenticate again on LoginScreen,
 * while background/external high-priority notifications remain active independently at App root.
 */
export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [session, setSession] = useState<AuthSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [firebaseReady, setFirebaseReady] = useState(false);
  const [firebaseError, setFirebaseError] = useState<string | null>(null);
  const [dbSyncControl, setDbSyncControl] = useState<DbSyncControlDoc | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      await restoreSavedFirebaseConfig();
      if (active) setLoading(false);

      try {
        await ensureDefaultAdminSeeded();
        if (!active) return;
        setFirebaseReady(true);
        setFirebaseError(null);
      } catch (err: unknown) {
        if (!active) return;
        const msg =
          err instanceof Error ? err.message : 'Không thể kết nối Firebase Firestore.';
        setFirebaseError(msg);
      }
    })();

    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (!firebaseReady) return;
    const unsub = subscribeDbSyncControl((ctrl) => {
      setDbSyncControl(ctrl);
      if (!ctrl) return;
      if (ctrl.activeConfig?.projectId && ctrl.activeConfig.projectId !== getActiveProjectId()) {
        void (async () => {
          await flushPendingWritesSafe();
          await switchActiveFirebaseConfig(ctrl.activeConfig);
        })();
      }
    });
    return unsub;
  }, [firebaseReady]);

  const signIn = useCallback(async (username: string, password: string) => {
    const newSession = await loginWithPassword(username, password);
    setFirebaseReady(true);
    setFirebaseError(null);
    setSession(newSession);
  }, []);

  const signInWithQr = useCallback(async (token: string) => {
    const newSession = await loginWithQrToken(token);
    setFirebaseReady(true);
    setFirebaseError(null);
    setSession(newSession);
  }, []);

  const signInWithFace = useCallback(async (imageUri: string, usernameHint?: string) => {
    const { session: newSession, similarity } = await loginWithFace(imageUri, usernameHint);
    setFirebaseReady(true);
    setFirebaseError(null);
    setSession(newSession);
    return { similarity };
  }, []);

  const signInWithFingerprint = useCallback(async () => {
    const newSession = await loginWithFingerprint();
    setFirebaseReady(true);
    setFirebaseError(null);
    setSession(newSession);
  }, []);

  const signOut = useCallback(async () => {
    setSession(null);
  }, []);

  const reloadSession = useCallback(async () => {
    if (!session) return;
    const updated = await refreshSession(session.user.id);
    if (!updated) {
      setSession(null);
    } else {
      setSession(updated);
    }
  }, [session]);

  return (
    <AuthContext.Provider
      value={{
        session,
        loading,
        firebaseReady,
        firebaseError,
        dbSyncControl,
        signIn,
        signInWithQr,
        signInWithFace,
        signInWithFingerprint,
        signOut,
        reloadSession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
