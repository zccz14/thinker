import { Hono } from 'hono';
import { DEFAULT_NORM_BASE_URL, SERVICE_NAME, SERVICE_VERSION, type Env } from './env';
import { HttpError, redactSecrets } from './http';
import { createAiRoutes, type AiRouteOptions } from './routes/ai';
import { documentRoutes } from './routes/documents';

export function createApp(options: AiRouteOptions = {}) {
  const app = new Hono<{ Bindings: Env }>();

  app.onError((err, c) => {
    if (err instanceof HttpError) {
      return c.json(
        {
          error: err.code,
          message: redactSecrets(err.message),
          ...(err.details !== undefined ? { details: err.details } : {}),
        },
        err.status as 400 | 401 | 402 | 403 | 404 | 409 | 413 | 429 | 502 | 503 | 504,
      );
    }
    return c.json({ error: 'internal_error', message: 'Unexpected server error' }, 500);
  });

  app.use('/api/*', async (c, next) => {
    await next();
    c.header('Cache-Control', 'no-store');
    c.header('X-Content-Type-Options', 'nosniff');
  });

  app.get('/api/health', (c) =>
    c.json({
      ok: true,
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      norm_base_url: c.env.NORM_BASE_URL?.trim() || DEFAULT_NORM_BASE_URL,
      now: Math.floor(Date.now() / 1000),
    }),
  );

  app.get('/api/attestation', (c) =>
    c.json({
      service: SERVICE_NAME,
      version: SERVICE_VERSION,
      commit: c.env.ATTEST_COMMIT || '',
      source_sha256: c.env.ATTEST_SOURCE_SHA256 || '',
      assets_sha256: c.env.ATTEST_ASSETS_SHA256 || '',
      built_at: c.env.ATTEST_BUILT_AT || '',
      run_url: c.env.ATTEST_RUN_URL || '',
      policy: {
        norm_keys: 'memory-only-by-default-never-persisted-to-d1',
        markup: 'thinker-markup-v3-atoms',
        isolation: 'workspace-hash-scoped',
      },
    }),
  );

  app.route('/api', documentRoutes);
  app.route('/api', createAiRoutes(options));

  app.all('/api/*', (c) => c.json({ error: 'not_found', message: 'API route not found' }, 404));

  app.all('*', async (c) => {
    if (c.env.ASSETS) {
      return c.env.ASSETS.fetch(c.req.raw);
    }
    return c.text('Thinker Worker is running.', 200);
  });

  return app;
}

const app = createApp();
export default app;
