import React, { Suspense, lazy } from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AppStateProvider } from './context/AppStateContext';
import { AppShell } from './components/AppShell';
import { Skeleton } from './components/ui';

const OverviewPage = lazy(() => import('./pages/OverviewPage').then((m) => ({ default: m.OverviewPage })));
const PortfolioPage = lazy(() => import('./pages/PortfolioPage').then((m) => ({ default: m.PortfolioPage })));
const HoldingDetailPage = lazy(() =>
  import('./pages/HoldingDetailPage').then((m) => ({ default: m.HoldingDetailPage })),
);
const WalletIntelligencePage = lazy(() =>
  import('./pages/WalletIntelligencePage').then((m) => ({ default: m.WalletIntelligencePage })),
);
const RwaMarketsPage = lazy(() => import('./pages/RwaMarketsPage').then((m) => ({ default: m.RwaMarketsPage })));
const WatchlistPage = lazy(() => import('./pages/WatchlistPage').then((m) => ({ default: m.WatchlistPage })));
const BriefsPage = lazy(() => import('./pages/BriefsPage').then((m) => ({ default: m.BriefsPage })));
const AgentPage = lazy(() => import('./pages/AgentPage').then((m) => ({ default: m.AgentPage })));
const SettingsPage = lazy(() => import('./pages/SettingsPage').then((m) => ({ default: m.SettingsPage })));

export function App() {
  return (
    <BrowserRouter>
      <AppStateProvider>
        <AppShell>
          <Suspense
            fallback={
              <div className="space-y-4">
                <Skeleton className="h-10 w-64" />
                <Skeleton className="h-64 w-full" />
              </div>
            }
          >
            <Routes>
              <Route path="/" element={<OverviewPage />} />
              <Route path="/portfolio" element={<PortfolioPage />} />
              <Route path="/tokens/:address" element={<HoldingDetailPage />} />
              <Route path="/wallet" element={<WalletIntelligencePage />} />
              <Route path="/rwa" element={<RwaMarketsPage />} />
              <Route path="/watchlist" element={<WatchlistPage />} />
              <Route path="/briefs" element={<BriefsPage />} />
              <Route path="/agent" element={<AgentPage />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="*" element={<Navigate to="/" replace />} />
            </Routes>
          </Suspense>
        </AppShell>
      </AppStateProvider>
    </BrowserRouter>
  );
}
