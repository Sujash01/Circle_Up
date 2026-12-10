import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { adminApi } from '../services/adminApi';
import { hasPermission as checkUserPermission, type AdminUser } from '@circleup/shared';

export const SESSION_WARNING_WINDOW_MS = 5 * 60 * 1000;
const SESSION_SYNC_KEY = 'circleup:admin-session-sync';
const DOM_ACTIVITY_THROTTLE_MS = 60_000;

interface SessionTiming {
  expiresAt: number;
  idleTimeoutMs: number;
  idleExpiresAt: number;
}

interface AdminAuthContextValue {
  user: AdminUser | null;
  role: 'owner' | 'staff' | null;
  isOwner: boolean;
  isLoading: boolean;
  loading: boolean;
  isAuthenticated: boolean;
  sessionExpired: boolean;
  sessionWarningRemainingMs: number | null;
  hasPermission: (permission: string) => boolean;
  login: (credentials: { email: string; password: string }) => Promise<AdminUser>;
  logout: () => Promise<void>;
  checkSession: () => Promise<void>;
  renewSession: () => Promise<boolean>;
}

const AdminAuthContext = createContext<AdminAuthContextValue | undefined>(undefined);

export function AdminAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<AdminUser | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [sessionTiming, setSessionTiming] = useState<SessionTiming | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const [sessionWarningRemainingMs, setSessionWarningRemainingMs] = useState<number | null>(null);
  const renewInFlightRef = useRef<Promise<boolean> | null>(null);
  const lastDomPingRef = useRef(0);

  const broadcastSessionSync = useCallback((payload: Record<string, unknown>) => {
    try {
      window.localStorage.setItem(SESSION_SYNC_KEY, JSON.stringify({ ...payload, at: Date.now() }));
    } catch {
      // Ignore storage errors in restricted environments
    }
  }, []);

  const applySessionPayload = useCallback(
    (data: { user: AdminUser; session?: SessionTiming }) => {
      setUser(data.user);
      setSessionExpired(false);
      if (data.session) {
        setSessionTiming(data.session);
      } else {
        setSessionTiming(null);
      }
      setSessionWarningRemainingMs(null);
    },
    [],
  );

  const checkSession = useCallback(async () => {
    try {
      setIsLoading(true);
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error('Admin session check timeout')), 12000),
      );
      const data = await Promise.race([adminApi.getMe(), timeoutPromise]);
      applySessionPayload(data);
    } catch {
      setUser(null);
      setSessionTiming(null);
      setSessionWarningRemainingMs(null);
    } finally {
      setIsLoading(false);
    }
  }, [applySessionPayload]);

  const renewSession = useCallback(async (): Promise<boolean> => {
    if (renewInFlightRef.current) {
      return renewInFlightRef.current;
    }
    const promise = (async () => {
      try {
        const data = await adminApi.getMe();
        applySessionPayload(data);
        if (data.session) {
          broadcastSessionSync({ type: 'activity', idleExpiresAt: data.session.idleExpiresAt });
        }
        return true;
      } catch (err: unknown) {
        const errObj = err as { statusCode?: number; status?: number; response?: { status?: number } };
        const status = errObj?.response?.status ?? errObj?.statusCode ?? errObj?.status;
        if (status === 401 || status === 403) {
          setSessionExpired(true);
          setSessionWarningRemainingMs(null);
        }
        return false;
      } finally {
        renewInFlightRef.current = null;
      }
    })();
    renewInFlightRef.current = promise;
    return promise;
  }, [applySessionPayload, broadcastSessionSync]);

  useEffect(() => {
    void checkSession();
  }, [checkSession]);

  useEffect(() => {
    const handleExpired = () => {
      void renewSession();
    };
    const handleActivity = () => {
      setSessionTiming((prev) => {
        if (!prev) return prev;
        const nextIdleExpiresAt = Math.min(prev.expiresAt, Date.now() + prev.idleTimeoutMs);
        broadcastSessionSync({ type: 'activity', idleExpiresAt: nextIdleExpiresAt });
        return { ...prev, idleExpiresAt: nextIdleExpiresAt };
      });
      setSessionWarningRemainingMs(null);
    };
    const handleStorage = (event: StorageEvent) => {
      if (event.key !== SESSION_SYNC_KEY || !event.newValue) return;
      try {
        const parsed = JSON.parse(event.newValue) as { type?: string; idleExpiresAt?: number };
        if (parsed.type === 'logout') {
          setUser(null);
          setSessionTiming(null);
          setSessionExpired(false);
          setSessionWarningRemainingMs(null);
        } else if (parsed.type === 'activity' && typeof parsed.idleExpiresAt === 'number') {
          setSessionTiming((prev) =>
            prev
              ? { ...prev, idleExpiresAt: Math.min(prev.expiresAt, Math.max(prev.idleExpiresAt, parsed.idleExpiresAt!)) }
              : prev,
          );
          setSessionExpired(false);
          setSessionWarningRemainingMs(null);
        }
      } catch {
        // Ignore malformed cross-tab payloads
      }
    };
    window.addEventListener('circleup:admin-session-expired', handleExpired);
    window.addEventListener('circleup:admin-session-activity', handleActivity);
    window.addEventListener('storage', handleStorage);
    return () => {
      window.removeEventListener('circleup:admin-session-expired', handleExpired);
      window.removeEventListener('circleup:admin-session-activity', handleActivity);
      window.removeEventListener('storage', handleStorage);
    };
  }, [broadcastSessionSync, renewSession]);

  useEffect(() => {
    if (!user || !sessionTiming || sessionExpired) {
      setSessionWarningRemainingMs(null);
      return;
    }

    const handleDomActivity = () => {
      const now = Date.now();
      if (now - lastDomPingRef.current < DOM_ACTIVITY_THROTTLE_MS) return;
      lastDomPingRef.current = now;
      setSessionTiming((prev) => {
        if (!prev) return prev;
        const nextIdleExpiresAt = Math.min(prev.expiresAt, now + prev.idleTimeoutMs);
        broadcastSessionSync({ type: 'activity', idleExpiresAt: nextIdleExpiresAt });
        return { ...prev, idleExpiresAt: nextIdleExpiresAt };
      });
      setSessionWarningRemainingMs(null);
    };

    window.addEventListener('pointerdown', handleDomActivity, { passive: true });
    window.addEventListener('keydown', handleDomActivity, { passive: true });

    const evaluateExpiry = () => {
      const effectiveExpiry = Math.min(sessionTiming.expiresAt, sessionTiming.idleExpiresAt);
      const remaining = effectiveExpiry - Date.now();
      if (remaining <= 0) {
        setSessionWarningRemainingMs(null);
        setSessionExpired(true);
      } else if (remaining <= SESSION_WARNING_WINDOW_MS) {
        setSessionWarningRemainingMs(remaining);
      } else {
        setSessionWarningRemainingMs(null);
      }
    };

    evaluateExpiry();
    const timer = window.setInterval(evaluateExpiry, 30_000);
    return () => {
      window.removeEventListener('pointerdown', handleDomActivity);
      window.removeEventListener('keydown', handleDomActivity);
      window.clearInterval(timer);
    };
  }, [user, sessionTiming, sessionExpired, broadcastSessionSync]);

  const login = useCallback(
    async (credentials: { email: string; password: string }): Promise<AdminUser> => {
      const data = await adminApi.login(credentials);
      applySessionPayload(data);
      return data.user;
    },
    [applySessionPayload],
  );

  const logout = useCallback(async () => {
    try {
      await adminApi.logout();
    } catch {
      // Clear local session state even if network logout fails
    } finally {
      setUser(null);
      setSessionTiming(null);
      setSessionExpired(false);
      setSessionWarningRemainingMs(null);
      broadcastSessionSync({ type: 'logout' });
    }
  }, [broadcastSessionSync]);

  const isOwner = user?.role === 'owner';

  const hasPermission = useCallback(
    (permission: string): boolean => checkUserPermission(user, permission),
    [user],
  );

  const value = useMemo<AdminAuthContextValue>(
    () => ({
      user,
      role: user?.role || null,
      isOwner,
      isLoading,
      loading: isLoading,
      isAuthenticated: Boolean(user),
      sessionExpired,
      sessionWarningRemainingMs,
      hasPermission,
      login,
      logout,
      checkSession,
      renewSession,
    }),
    [
      user,
      isOwner,
      isLoading,
      sessionExpired,
      sessionWarningRemainingMs,
      hasPermission,
      login,
      logout,
      checkSession,
      renewSession,
    ],
  );

  return (
    <AdminAuthContext.Provider value={value}>
      {children}
    </AdminAuthContext.Provider>
  );
}

export function useAdminAuth() {
  const ctx = useContext(AdminAuthContext);
  if (!ctx) {
    throw new Error('useAdminAuth must be used within an AdminAuthProvider');
  }
  return ctx;
}
