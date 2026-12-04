import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import rateLimit from 'express-rate-limit';
import { ZodError } from 'zod';
import { config } from './config/env.js';
import { isAppError } from './lib/errors.js';
import { logger, scrubSecrets } from './lib/logger.js';
import { workspaceSessionMiddleware } from './middleware/workspaceSession.js';
import { apiRouter } from './routes/api.js';

export function createApp() {
  const app = express();

  if (config.TRUST_PROXY) {
    app.set('trust proxy', 1);
  }
  app.disable('x-powered-by');

  // Security headers
  app.use(
    helmet({
      crossOriginResourcePolicy: { policy: 'same-site' },
    }),
  );

  // Strict CORS whitelist
  app.use(
    cors({
      origin: (origin, cb) => {
        if (!origin) return cb(null, true); // same-origin / server-to-server
        if (config.corsOrigins.includes(origin)) return cb(null, true);
        return cb(new Error('Origin not allowed by CORS policy'));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'Accept'],
    }),
  );

  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use(workspaceSessionMiddleware);

  // Global baseline rate limit
  app.use(
    '/api',
    rateLimit({
      windowMs: 60_000,
      limit: 180,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: { code: 'RATE_LIMITED', message: 'Too many API requests. Please slow down.' } },
    }),
  );

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'long-tail-api', timestamp: new Date().toISOString() });
  });

  app.use('/api', apiRouter);

  // 404 handler
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'API route not found.' } });
  });

  // Safe error boundary — never leaks secrets or stack traces
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof ZodError) {
      const msg = err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
      res.status(400).json({
        error: {
          code: 'VALIDATION_ERROR',
          message: scrubSecrets(msg),
        },
      });
      return;
    }

    if (isAppError(err)) {
      res.status(err.status).json({
        error: {
          code: err.code,
          message: scrubSecrets(err.publicMessage),
          details: err.details ?? undefined,
        },
      });
      return;
    }

    const rawMsg = (err as Error)?.message ?? 'Unexpected server error';
    logger.error({ path: req.path, method: req.method, reason: scrubSecrets(rawMsg) }, 'Unhandled API error');

    if (rawMsg.includes('CORS')) {
      res.status(403).json({ error: { code: 'VALIDATION_ERROR', message: 'Origin denied by CORS policy.' } });
      return;
    }

    res.status(500).json({
      error: {
        code: 'INTERNAL_ERROR',
        message: 'An unexpected server error occurred.',
      },
    });
  });

  return app;
}
