import { ThinkingModel } from './thinking-model.js';
import { VisionModel } from './vision-model.js';
import { AudioModel } from './audio-model.js';
import { AVAILABLE_MODELS } from '../config.js';

// Singleton model instances, keyed by model ID
const instances = new Map();

// Serial promise queues per model — ensures one generation at a time
const queues = new Map();

export function getModel(modelId) {
  const config = AVAILABLE_MODELS.find(m => m.id === modelId);
  if (!config) return null;

  if (!instances.has(modelId)) {
    if (config.type === 'text') {
      instances.set(modelId, new ThinkingModel(config));
    } else if (config.type === 'vision') {
      instances.set(modelId, new VisionModel(config));
    } else if (config.type === 'audio') {
      instances.set(modelId, new AudioModel(config));
    } else {
      throw new Error(`Model type '${config.type}' not yet supported`);
    }
  }

  return instances.get(modelId);
}

export function getAvailableModels() {
  return AVAILABLE_MODELS;
}

/**
 * Enqueue a generation call so requests are serialized, not dropped.
 * If the model is busy, the next request waits in line rather than failing.
 *
 * @param {string} modelId
 * @param {() => Promise<any>} fn  async function to run when the model is free
 */
export function enqueueGeneration(modelId, fn) {
  if (!queues.has(modelId)) queues.set(modelId, Promise.resolve());
  const next = queues.get(modelId).then(fn, fn); // run fn even if prev failed
  queues.set(modelId, next.catch(() => {}));       // don't let errors block queue
  return next;
}
