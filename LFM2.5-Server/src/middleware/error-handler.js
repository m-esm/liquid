import { logger } from '../utils/logger.js';

export function errorHandler(err, _req, res, _next) {
  logger.error('Unhandled error:', err);
  res.status(err.status || 500).json({
    error: {
      message: err.message || 'Internal server error',
      type: 'server_error',
      code: null,
    },
  });
}
