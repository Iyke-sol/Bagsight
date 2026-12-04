import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { api, ApiClientError, validateSolanaPublicInput, type SystemStatus, type WalletReport } from '../lib/api';

/** Shareable deep links: `?wallet=<address>` on any page opens that wallet. */
const WALLET_QUERY_PARAM = 'wallet';

function walletFromUrl(search: string): string {
  const raw = new URLSearchParams(search).get(WALLET_QUERY_PARAM) ?? '';
  const v = validateSolanaPublicInput(raw);
  return v.valid ? v.normalized : '';
}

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

const LAST_WALLET_STORAGE_KEY = 'bagsight_last_public_solana_address';

export function AppStateProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(true);

  const location = useLocation();
  const navigate = useNavigate();

  // A wallet in the URL (shared link) wins over the one remembered in this tab.
  const [initialStored] = useState<string>(() => {
    const fromUrl = walletFromUrl(window.location.search);
    if (fromUrl) return fromUrl;
    try {
      return sessionStorage.getItem(LAST_WALLET_STORAGE_KEY) ?? '';
    } catch {
      return '';
    }
  });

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

  // After a page reload the last wallet is remembered (sessionStorage) but its report is not:
  // re-fetch it once so every page shows the wallet instead of an empty "paste a wallet" state.
  const restoredRef = useRef(false);
  useEffect(() => {
    if (restoredRef.current) return;
    restoredRef.current = true;
    if (initialStored) void analyzeWallet(initialStored);
  }, [initialStored, analyzeWallet]);

  // Keep `?wallet=` on every page so the address bar is always a shareable link, and follow
  // a different wallet if one is opened via a pasted link while the app is already running.
  // Last wallet value this effect wrote to / accepted from the URL. Only a URL value that differs
  // from it is a genuinely new link to follow; otherwise app state (e.g. "Clear") wins.
  const syncedUrlWalletRef = useRef<string>(walletFromUrl(window.location.search));
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const inUrl = walletFromUrl(location.search);
    if (inUrl && inUrl !== syncedUrlWalletRef.current && inUrl !== activeWallet) {
      syncedUrlWalletRef.current = inUrl;
      void analyzeWallet(inUrl);
      return;
    }
    syncedUrlWalletRef.current = activeWallet;
    const current = params.get(WALLET_QUERY_PARAM) ?? '';
    if (current === activeWallet) return;
    if (activeWallet) params.set(WALLET_QUERY_PARAM, activeWallet);
    else params.delete(WALLET_QUERY_PARAM);
    const qs = params.toString();
    navigate({ pathname: location.pathname, search: qs ? `?${qs}` : '', hash: location.hash }, { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.pathname, location.search, activeWallet]);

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
