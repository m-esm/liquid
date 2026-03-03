import { Router } from 'express';
import { getModel, getAvailableModels, enqueueGeneration } from '../models/model-registry.js';
import { writeSseChunk, writeSseDone } from '../utils/sse.js';
import { buildChunk, buildCompletion } from '../utils/openai-format.js';
import { logger } from '../utils/logger.js';

export const chatRouter = Router();

/**
 * Normalize messages that use OpenAI's content-array format.
 * Extracts images and audio URLs, flattens content back to a string.
 *
 * @returns {{ messages, allImages, imageMap }}
 */
function normalizeMessages(rawMessages) {
  const messages = rawMessages.map(m => ({ ...m }));  // shallow clone
  const mediaByMessage = new Map();

  for (const [idx, msg] of messages.entries()) {
    if (!Array.isArray(msg.content)) continue;
    const images = [], audio = [], text = [];
    for (const b of msg.content) {
      if (b.type === 'text') text.push(b.text);
      else if (b.type === 'image_url') images.push(b.image_url?.url);
      else if (b.type === 'input_audio') audio.push(b.input_audio?.url);
    }
    msg.content = text.join('\n');
    if (images.length || audio.length) mediaByMessage.set(idx, { images: images.filter(Boolean), audio: audio.filter(Boolean) });
  }

  const allImages = [...mediaByMessage.values()].flatMap(m => m.images);
  const imageMap  = new Map([...mediaByMessage].map(([i, m]) => [i, m.images]));

  return { messages, allImages, imageMap };
}

chatRouter.post('/', async (req, res) => {
  const {
    model: modelId,
    messages: rawMessages,
    stream = false,
    max_tokens,
  } = req.body;

  if (!modelId || !Array.isArray(rawMessages) || rawMessages.length === 0) {
    return res.status(400).json({
      error: { message: '`model` and non-empty `messages` are required', type: 'invalid_request_error' },
    });
  }

  const model = getModel(modelId);
  if (!model) {
    return res.status(404).json({
      error: { message: `Model '${modelId}' not found. Call GET /v1/models for available models.`, type: 'invalid_request_error' },
    });
  }

  const modelConfig = getAvailableModels().find(m => m.id === modelId);
  const { messages, allImages, imageMap } = normalizeMessages(rawMessages);

  // Guard: reject image input on non-vision models
  if (allImages.length > 0 && modelConfig.type !== 'vision') {
    return res.status(400).json({
      error: { message: `Model '${modelId}' does not support image inputs`, type: 'invalid_request_error' },
    });
  }

  const completionId = `chatcmpl-${crypto.randomUUID()}`;
  const created = Math.floor(Date.now() / 1000);
  // For thinking models enforce a floor so the model can exit <think> before the budget runs out.
  // A client-supplied max_tokens that is lower than the model's default is silently raised.
  const clientMax = max_tokens ?? 0;
  const modelDefault = modelConfig.defaultMaxTokens ?? 4096;
  const effectiveMaxTokens = clientMax > 0 ? Math.max(clientMax, modelDefault) : modelDefault;
  const genOpts = { maxNewTokens: effectiveMaxTokens, images: allImages, messageImageMap: imageMap };

  const imgInfo = allImages.length ? ` images=${allImages.length}` : '';
  logger.info(`generate model=${modelId} stream=${stream} max_tokens=${effectiveMaxTokens}${imgInfo}`);

  if (stream) {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders();

    writeSseChunk(res, buildChunk(completionId, modelId, created, { role: 'assistant' }));

    const t0 = Date.now();
    await enqueueGeneration(modelId, async () => {
      try {
        await model.generate(messages, {
          ...genOpts,
          onDelta: (delta) => {
            if (delta.type === 'reasoning') {
              writeSseChunk(res, buildChunk(completionId, modelId, created, { reasoning_content: delta.textDelta }));
            } else {
              writeSseChunk(res, buildChunk(completionId, modelId, created, { content: delta.textDelta }));
            }
          },
          onDone: () => {
            logger.info(`done model=${modelId} ms=${Date.now() - t0}`);
            writeSseChunk(res, buildChunk(completionId, modelId, created, {}, 'stop'));
            writeSseDone(res);
            res.end();
          },
        });
      } catch (err) {
        logger.error('Generation error:', err.message);
        writeSseChunk(res, { error: { message: err.message, type: 'server_error' } });
        res.end();
      }
    });

  } else {
    const t0 = Date.now();
    try {
      const result = await enqueueGeneration(modelId, () =>
        model.generate(messages, genOpts)
      );

      const promptTokens     = messages.reduce((n, m) => n + Math.ceil(String(m.content).length / 4), 0);
      const completionTokens = Math.ceil(((result.content?.length ?? 0) + (result.reasoning?.length ?? 0)) / 4);

      logger.info(`done model=${modelId} prompt_tokens=${promptTokens} completion_tokens=${completionTokens} ms=${Date.now() - t0}`);

      res.json(buildCompletion(completionId, modelId, created, result.content, {
        reasoning: result.reasoning || undefined,
        prompt_tokens: promptTokens,
        completion_tokens: completionTokens,
      }));
    } catch (err) {
      logger.error('Generation error:', err.message);
      res.status(err.status || 500).json({
        error: { message: err.message, type: 'server_error' },
      });
    }
  }
});
