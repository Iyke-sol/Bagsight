import { EventEmitter } from 'node:events';
import WebSocket from 'ws';
import { config } from '../../config/env.js';
import { logger } from '../../lib/logger.js';

/**
 * Optional CoinGecko Pro WebSocket client (`OnchainSimpleTokenPrice` — channel G1).
 *
 * - Authenticated server-side via `x-cg-pro-api-key` header (key never leaves server).
 * - Activated only when `COINGECKO_WS_ENABLED=true` and `COINGECKO_API_KEY` is present.
 * - Automatic exponential-backoff reconnect; when disabled or disconnected, callers
 *   seamlessly fall back to cached REST snapshots.
 */

export interface LiveTokenTick {
  tokenAddress: string;
  priceUsd: number | null;
  priceChange24hPct: number | null;
  marketCapUsd: number | null;
  volume24hUsd: number | null;
  topPoolReserveUsd: number | null;
  totalReserveUsd: number | null;
  updatedAt: string;
}

const CHANNEL_ID = JSON.stringify({ channel: 'OnchainSimpleTokenPrice' });

class CoingeckoLiveStream extends EventEmitter {
  private ws: WebSocket | null = null;
  private subscribedTokens = new Set<string>();
  private latestTicks = new Map<string, LiveTokenTick>();
  private connected = false;
  private channelConfirmed = false;
  private reconnectAttempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopped = false;

  start() {
    if (!config.COINGECKO_WS_ENABLED || !config.COINGECKO_API_KEY || this.ws) return;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.connected = false;
    this.channelConfirmed = false;
  }

  trackSolanaTokens(addresses: string[]) {
    const fresh = addresses.filter((a) => !this.subscribedTokens.has(a));
    for (const a of fresh) {
      if (this.subscribedTokens.size >= 95) break; // Analyst cap = 100 subscriptions/channel/socket
      this.subscribedTokens.add(a);
    }
    if (fresh.length > 0 && this.channelConfirmed) {
      this.sendSetTokens(fresh);
    }
  }

  getLatestTick(address: string): LiveTokenTick | undefined {
    return this.latestTicks.get(address);
  }

  status() {
    return {
      enabled: config.COINGECKO_WS_ENABLED,
      connected: this.connected && this.channelConfirmed,
      trackedTokens: this.subscribedTokens.size,
      fallbackMode: !config.COINGECKO_WS_ENABLED || !this.connected ? 'rest_cached_polling' : 'websocket_g1',
    };
  }

  private connect() {
    if (this.stopped || !config.COINGECKO_API_KEY) return;
    try {
      const ws = new WebSocket('wss://stream.coingecko.com/v1', {
        headers: { 'x-cg-pro-api-key': config.COINGECKO_API_KEY },
      });
      this.ws = ws;

      ws.on('open', () => {
        this.connected = true;
        this.reconnectAttempts = 0;
        logger.info('CoinGecko WebSocket (G1) connected');
        ws.send(JSON.stringify({ command: 'subscribe', identifier: CHANNEL_ID }));
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw)) as Record<string, unknown>;
          if (msg.type === 'ping') return;
          if (msg.type === 'confirm_subscription') {
            this.channelConfirmed = true;
            if (this.subscribedTokens.size > 0) {
              this.sendSetTokens([...this.subscribedTokens]);
            }
            return;
          }
          const payload = (msg.message ?? msg) as Record<string, unknown>;
          if (payload && payload.c === 'G1' && typeof payload.ta === 'string') {
            const tick: LiveTokenTick = {
              tokenAddress: payload.ta,
              priceUsd: typeof payload.p === 'number' ? payload.p : null,
              priceChange24hPct: typeof payload.pp === 'number' ? payload.pp : null,
              marketCapUsd: typeof payload.m === 'number' ? payload.m : null,
              volume24hUsd: typeof payload.v === 'number' ? payload.v : null,
              topPoolReserveUsd: typeof payload.r === 'number' ? payload.r : null,
              totalReserveUsd: typeof payload.tr === 'number' ? payload.tr : null,
              updatedAt:
                typeof payload.t === 'number' ? new Date(payload.t * 1000).toISOString() : new Date().toISOString(),
            };
            this.latestTicks.set(tick.tokenAddress, tick);
            this.emit('tick', tick);
          }
        } catch {
          // Ignore non-JSON frames
        }
      });

      ws.on('close', () => {
        this.connected = false;
        this.channelConfirmed = false;
        this.ws = null;
        this.scheduleReconnect();
      });

      ws.on('error', (err) => {
        logger.warn({ reason: err.message }, 'CoinGecko WebSocket error; falling back to REST polling');
      });
    } catch {
      this.scheduleReconnect();
    }
  }

  private sendSetTokens(addresses: string[]) {
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
    const formatted = addresses.map((a) => `solana:${a}`);
    this.ws.send(
      JSON.stringify({
        command: 'message',
        identifier: CHANNEL_ID,
        data: JSON.stringify({ 'network_id:token_addresses': formatted, action: 'set_tokens' }),
      }),
    );
  }

  private scheduleReconnect() {
    if (this.stopped || !config.COINGECKO_WS_ENABLED) return;
    this.reconnectAttempts++;
    const delay = Math.min(60_000, 1500 * 2 ** Math.min(this.reconnectAttempts, 5));
    this.reconnectTimer = setTimeout(() => this.connect(), delay);
  }
}

export const liveStream = new CoingeckoLiveStream();
