import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { api, ApiClientError, type SystemStatus, type WalletReport } from '../lib/api';

interface AppStateContextValue {
  status: SystemStatus | null;
  statusLoading: boolean;
  refreshStatus: () => Promise<void>;

  /** Controlled text inside every WalletSearchBar across the app. */
  walletInput: string;
  setWalletInput: (addr: string) => void;

  /** Currently selected/active public Solana address. */
  activeWallet: string;
  clearActiveWallet: () => void;

  walletReport: WalletReport | null;
  walletLoading: boolean;
  walletError: string | null;
  analyzeWallet: (address: string) => Promise<WalletReport | null>;

  savedWallets: Array<{ id: string; address: string; label: string; notes: string | null }>;
  refreshSavedWallets: () => Promise<void>;

  unreadAlerts: number;
  refreshUnreadAlerts: () => Promise<void>;
}

const AppStateContext = createContext<AppStateContextValue | null>(null);

const LAST_WALLET_STORAGE_KEY = 'longtail_last_public_solana_address';

export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  const initialStored = (() => {
    try {
      return sessionStorage.getItem(LAST_WALLET_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  })();

  const [walletInput, setWalletInput] = useState<string>(initialStored);
  const [activeWallet, setActiveWallet] = useState<string>(initialStored);
  const [walletReport, setWalletReport] = useState<WalletReport | null>(null);
  const [walletLoading, setWalletLoading] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  const requestSeqRef = useRef(0);
  const walletReportRef = useRef<WalletReport | null>(null);
  walletReportRef.current = walletReport;

  const [savedWallets, setSavedWallets] = useState<
    Array<{ id: string; address: string; label: string; notes: string | null }>
  >([]);
  const [unreadAlerts, setUnreadAlerts] = useState(0);

  const refreshStatus = useCallback(async () => {
    try {
      const s = await api.getSystemStatus();
      setStatus(s);
    } catch {
      // keep previous status or null
    } finally {
      setStatusLoading(false);
    }
  }, []);

  const refreshSavedWallets = useCallback(async () => {
    try {
      const res = await api.getSavedWallets();
      setSavedWallets(res.profiles);
    } catch {
      setSavedWallets([]);
    }
  }, []);

  const refreshUnreadAlerts = useCallback(async () => {
    try {
      const res = (await api.getWatchlist()) as { unreadCount?: number };
      setUnreadAlerts(res.unreadCount ?? 0);
    } catch {
      setUnreadAlerts(0);
    }
  }, []);

  const clearActiveWallet = useCallback(() => {
    requestSeqRef.current += 1;
    setWalletInput('');
    setActiveWallet('');
    setWalletReport(null);
    setWalletError(null);
    setWalletLoading(false);
    try {
      sessionStorage.removeItem(LAST_WALLET_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, []);

  const analyzeWallet = useCallback(
    async (address: string): Promise<WalletReport | null> => {
      const trimmed = address.trim();
      const seq = ++requestSeqRef.current;

      setWalletInput(trimmed);
      setActiveWallet(trimmed);
      setWalletLoading(true);
      setWalletError(null);

      // Immediately clear any previous wallet's report when switching addresses so stale
      // numbers or wallet badges from an earlier address never remain on screen.
      if (walletReportRef.current && walletReportRef.current.walletAddress !== trimmed) {
        setWalletReport(null);
      }

      try {
        const report = await api.getWalletIntelligence(trimmed);
        if (seq !== requestSeqRef.current) return null;
        setWalletReport(report);
        try {
          sessionStorage.setItem(LAST_WALLET_STORAGE_KEY, trimmed);
        } catch {
          // ignore
        }
        return report;
      } catch (err) {
        if (seq !== requestSeqRef.current) return null;
        setWalletReport(null);
        const msg = err instanceof ApiClientError ? err.message : 'Failed to analyze Solana wallet.';
        setWalletError(msg);
        return null;
      } finally {
        if (seq === requestSeqRef.current) {
          setWalletLoading(false);
        }
        void refreshStatus();
      }
    },
    [refreshStatus],
  );

  useEffect(() => {
    void refreshStatus();
  }, [refreshStatus]);

  useEffect(() => {
    if (status?.database.reachable) {
      void refreshSavedWallets();
      void refreshUnreadAlerts();
    }
  }, [status?.database.reachable, refreshSavedWallets, refreshUnreadAlerts]);

  return (
    <AppStateContext.Provider
      value={{
        status,
        statusLoading,
        refreshStatus,
        walletInput,
        setWalletInput,
        activeWallet,
        clearActiveWallet,
        walletReport,
        walletLoading,
        walletError,
        analyzeWallet,
        savedWallets,
        refreshSavedWallets,
        unreadAlerts,
        refreshUnreadAlerts,
      }}
    >
      {children}
    </AppStateContext.Provider>
  );
}

export function useAppState() {
  const ctx = useContext(AppStateContext);
  if (!ctx) throw new Error('useAppState must be used inside AppStateProvider');
  return ctx;
}
