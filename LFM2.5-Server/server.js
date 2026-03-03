import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import { modelsRouter } from './src/routes/models.js';
import { chatRouter } from './src/routes/chat.js';
import { errorHandler } from './src/middleware/error-handler.js';
import { SERVER_CONFIG, AVAILABLE_MODELS } from './src/config.js';
import { getModel } from './src/models/model-registry.js';
import { logger } from './src/utils/logger.js';

const app = express();
app.use(cors());
app.use(express.json({ limit: '50mb' }));

// HTTP request logging — skip /health to reduce noise
app.use(morgan(':method :url :status :res[content-length]b :response-time ms', {
  skip: (req) => req.path === '/health',
}));

app.use('/v1/models', modelsRouter);
app.use('/v1/chat/completions', chatRouter);

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

app.use(errorHandler);

app.listen(SERVER_CONFIG.port, async () => {
  logger.info(`LFM2.5 API server running on http://localhost:${SERVER_CONFIG.port}`);
  logger.info(`Available models: ${AVAILABLE_MODELS.map(m => m.id).join(', ')}`);
  logger.info(`Device: ${SERVER_CONFIG.device}`);

  if (SERVER_CONFIG.eagerLoad) {
    logger.info('Eager loading models...');
    for (const m of AVAILABLE_MODELS) {
      try {
        await getModel(m.id).ensureLoaded();
      } catch (err) {
        logger.error(`Failed to eager-load ${m.id}:`, err.message);
      }
    }
  } else {
    logger.info('Models will load on first request (~600 MB download if not cached).');
  }
});
