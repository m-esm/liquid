import { Router } from 'express';
import { getAvailableModels } from '../models/model-registry.js';

export const modelsRouter = Router();

modelsRouter.get('/', (_req, res) => {
  const data = getAvailableModels().map(m => ({
    id: m.id,
    object: 'model',
    created: m.created,
    owned_by: 'LiquidAI',
  }));
  res.json({ object: 'list', data });
});
