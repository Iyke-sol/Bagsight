import React, { useState } from 'react';
import { Link, NavLink, useLocation } from 'react-router-dom';
import {
  Activity,
  Bell,
  Bot,
  Briefcase,
  ChevronLeft,
  ChevronRight,
  FileText,
  Fingerprint,
  Globe2,
  Check,
  LayoutDashboard,
  Link2,
  Menu,
  Settings,
  X,
} from 'lucide-react';
import { useAppState } from '../context/AppStateContext';
import { formatUsd, shortenAddress } from '../lib/format';
import { CoinGeckoAttribution } from './ui';

const NAV_ITEMS = [
  { to: '/', label: 'Overview', icon: LayoutDashboard, end: true },
  { to: '/portfolio', label: 'Portfolio', icon: Briefcase },
  { to: '/wallet', label: 'Wallet Intelligence', icon: Fingerprint },
  { to: '/rwa', label: 'RWA Markets', icon: Globe2 },
  { to: '/watchlist', label: 'Watchlist', icon: Bell },
  { to: '/briefs', label: 'Briefs', icon: FileText },
  { to: '/agent', label: 'Research Agent', icon: Bot },
  { to: '/settings', label: 'Settings', icon: Settings },
];

export function AppShell({ children }: { children: React.ReactNode }) {
  const { status, walletReport, unreadAlerts } = useAppState();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [linkCopied, setLinkCopied] = useState(false);
  const location = useLocation();

  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setLinkCopied(true);
      setTimeout(() => setLinkCopied(false), 1800);
    } catch {
      window.prompt('Copy this link', window.location.href);
    }
  };

  const cgConnected = Boolean(status?.coingecko.configured);
  const dbConnected = Boolean(status?.database.reachable);

  return (
    <div className="min-h-screen flex bg-[#090B0E] text-[#E6EAEF]">
      {/* Desktop collapsible sidebar */}
      <aside
        className={`hidden md:flex flex-col border-r border-[#1C232D] bg-[#0B0E13] transition-all duration-150 shrink-0 ${
          collapsed ? 'w-16' : 'w-60'
        }`}
      >
        <div className="h-14 px-4 border-b border-[#1C232D] flex items-center justify-between">
          <Link to="/" className="flex items-center gap-2.5 min-w-0">
            <div className="w-7 h-7 rounded bg-emerald-500/15 border border-emerald-500/40 flex items-center justify-center shrink-0">
              <Activity className="w-4 h-4 text-emerald-400" />
            </div>
            {!collapsed && (
              <div className="truncate">
                <div className="text-xs font-bold tracking-[0.16em] text-[#EEF2F6]">BAGSIGHT</div>
                <div className="text-[10px] font-mono text-[#687588]">SOLANA INTELLIGENCE</div>
              </div>
            )}
          </Link>
          <button
            type="button"
            onClick={() => setCollapsed((v) => !v)}
            className="p-1 rounded hover:bg-[#151B24] text-[#7A8799] cursor-pointer"
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {collapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        <nav className="flex-1 py-3 px-2 space-y-0.5" aria-label="Primary">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const showAlertCount = item.to === '/watchlist' && unreadAlerts > 0;
            return (
              <NavLink
                key={item.to}
                to={item.to}
                end={item.end}
                className={({ isActive }) =>
                  `relative flex items-center justify-between gap-2.5 px-2.5 py-2 rounded text-xs font-medium transition-colors duration-150 ${
                    isActive
                      ? "bg-[#141C25] text-emerald-300 border border-[#233040] before:content-[''] before:absolute before:-left-2 before:top-1.5 before:bottom-1.5 before:w-[2px] before:rounded-full before:bg-emerald-400 before:shadow-[0_0_10px_rgba(52,211,153,0.85)]"
                      : 'text-[#94A0B2] hover:text-[#E6EAEF] hover:bg-[#11161E] border border-transparent'
                  }`
                }
                title={collapsed ? item.label : undefined}
              >
                <span className="flex items-center gap-2.5 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  {!collapsed && <span className="truncate">{item.label}</span>}
                </span>
                {!collapsed && showAlertCount && (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 font-mono text-[10px]">
                    {unreadAlerts}
                  </span>
                )}
              </NavLink>
            );
          })}
        </nav>

        {!collapsed && (
          <div className="p-3 border-t border-[#1C232D] text-[11px] space-y-1.5 bg-[#090C10]">
            <div className="flex items-center justify-between">
              <span className="text-[#6E7B8F]">CoinGecko Pro</span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px]">
                <span className={`w-1.5 h-1.5 rounded-full ${cgConnected ? 'bs-live bg-emerald-400 text-emerald-400' : 'bg-amber-400'}`} />
                <span className={cgConnected ? 'text-emerald-400' : 'text-amber-400'}>
                  {cgConnected ? 'CONNECTED' : 'SETUP REQ'}
                </span>
              </span>
            </div>
            <div className="flex items-center justify-between">
              <span className="text-[#6E7B8F]">PostgreSQL</span>
              <span className="inline-flex items-center gap-1.5 font-mono text-[10px]">
                <span className={`w-1.5 h-1.5 rounded-full ${dbConnected ? 'bs-live bg-emerald-400 text-emerald-400' : 'bg-slate-500'}`} />
                <span className={dbConnected ? 'text-[#B8C4D4]' : 'text-[#6E7B8F]'}>
                  {dbConnected ? 'ACTIVE' : 'OFFLINE'}
                </span>
              </span>
            </div>
            <p className="text-[10px] text-[#556274] pt-1 border-t border-[#161C24] leading-snug">
              Informational analytics only. Not financial advice or trade execution.
            </p>
          </div>
        )}
      </aside>

      {/* Mobile navigation drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 md:hidden flex">
          <div className="w-64 bg-[#0B0E13] border-r border-[#1C232D] h-full flex flex-col">
            <div className="h-14 px-4 border-b border-[#1C232D] flex items-center justify-between">
              <span className="text-xs font-bold tracking-[0.16em] text-[#EEF2F6]">BAGSIGHT</span>
              <button
                type="button"
                onClick={() => setMobileOpen(false)}
                className="p-1.5 rounded hover:bg-[#151B24] text-[#94A0B2]"
                aria-label="Close navigation menu"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <nav className="flex-1 py-3 px-2 space-y-1">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                return (
                  <NavLink
                    key={item.to}
                    to={item.to}
                    end={item.end}
                    onClick={() => setMobileOpen(false)}
                    className={({ isActive }) =>
                      `flex items-center gap-2.5 px-3 py-2.5 rounded text-xs font-medium ${
                        isActive ? 'bg-[#141C25] text-emerald-300' : 'text-[#94A0B2] hover:text-[#E6EAEF]'
                      }`
                    }
                  >
                    <Icon className="w-4 h-4" />
                    <span>{item.label}</span>
                  </NavLink>
                );
              })}
            </nav>
          </div>
          <div className="flex-1 bg-black/60" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      {/* Main viewport */}
      <div className="relative flex-1 flex flex-col min-w-0 overflow-x-clip">
        <div aria-hidden="true" className="bs-grid-bg pointer-events-none absolute inset-x-0 top-0 h-[520px]" />
        <header className="h-14 px-4 lg:px-6 border-b border-[#1C232D] bg-[#0B0E13] flex items-center justify-between gap-3 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0 shrink-0 sm:shrink">
            <button
              type="button"
              onClick={() => setMobileOpen(true)}
              className="md:hidden p-1.5 rounded hover:bg-[#151B24] text-[#94A0B2]"
              aria-label="Open navigation menu"
            >
              <Menu className="w-4 h-4" />
            </button>
            <div className="hidden sm:block text-xs font-medium text-[#94A0B2] truncate">
              {NAV_ITEMS.find((n) => (n.end ? location.pathname === '/' : location.pathname.startsWith(n.to)))?.label ??
                (location.pathname.startsWith('/tokens/') ? 'Holding Intelligence' : 'Terminal')}
            </div>
          </div>

          <div className="flex items-center gap-2 sm:gap-2.5 min-w-0">
            {/* Sticky header attribution: covers metric cards and any data outside a Panel at every scroll position */}
            <CoinGeckoAttribution className="whitespace-nowrap" />
            {walletReport && (
              <Link
                to={{ pathname: '/portfolio', search: location.search }}
                className="hidden sm:inline-flex items-center gap-2 px-2.5 py-1 rounded bg-[#121720] border border-[#222B38] text-[11px] font-mono hover:border-emerald-500/40"
              >
                <span className="text-[#8896A8]">
                  {walletReport.customLabel ? `${walletReport.customLabel}:` : 'Wallet:'}{' '}
                  {shortenAddress(walletReport.walletAddress)}
                </span>
                <span className="text-[#EEF2F6] font-semibold">
                  {formatUsd(walletReport.summary.totalPaperValueUsd, { compact: true })}
                </span>
                <span className="text-emerald-400">
                  → {formatUsd(walletReport.summary.estimatedExitValueUsd, { compact: true })} exit
                </span>
              </Link>
            )}

            {walletReport && (
              <button
                type="button"
                onClick={copyShareLink}
                className="inline-flex items-center gap-1.5 px-2 py-1 rounded bg-[#121720] border border-[#222B38] text-[11px] font-mono text-[#94A0B2] hover:text-[#E6EAEF] hover:border-emerald-500/40 cursor-pointer"
                aria-label="Copy a shareable link to this page and wallet"
                title="Copy a link that opens this page with this wallet"
              >
                {linkCopied ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Link2 className="w-3.5 h-3.5" />}
                <span className="hidden sm:inline">{linkCopied ? 'Copied' : 'Share'}</span>
              </button>
            )}

            <Link
              to="/watchlist"
              className="relative p-1.5 rounded bg-[#121720] hover:bg-[#18202C] border border-[#222B38] text-[#94A0B2]"
              aria-label="Watchlist notifications"
            >
              <Bell className="w-3.5 h-3.5" />
              {unreadAlerts > 0 && (
                <span className="absolute -top-1 -right-1 px-1 min-w-[15px] h-[15px] rounded-full bg-emerald-500 text-[#04130D] font-mono text-[9px] font-bold flex items-center justify-center">
                  {unreadAlerts}
                </span>
              )}
            </Link>

            <Link
              to="/settings"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded bg-[#121720] border border-[#222B38] text-[11px] font-mono text-[#94A0B2] hover:text-[#E6EAEF]"
            >
              <span className={`w-1.5 h-1.5 rounded-full ${cgConnected ? 'bs-live bg-emerald-400 text-emerald-400' : 'bg-amber-400'}`} />
              <span className="hidden sm:inline">{cgConnected ? 'API Live' : 'Configure API'}</span>
            </Link>
          </div>
        </header>

        <main key={location.pathname} className="bs-page relative flex-1 p-4 lg:p-6 max-w-[1560px] w-full mx-auto space-y-5">
          {children}
        </main>

        <footer className="px-4 lg:px-6 py-3 border-t border-[#1C232D] bg-[#0B0E13] flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#556274]">
          <span>Informational analytics only. Not financial advice or trade execution.</span>
          <CoinGeckoAttribution className="text-[11px]" />
        </footer>
      </div>
    </div>
  );
}
