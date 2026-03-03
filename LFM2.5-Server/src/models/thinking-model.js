import {
  pipeline,
  TextStreamer,
  InterruptableStoppingCriteria,
  env,
} from '@huggingface/transformers';

// Cache models in ~/.cache/lfm2.5 so they survive node_modules wipes.
// Override with HF_CACHE_DIR env var.
env.cacheDir = process.env.HF_CACHE_DIR ?? `${process.env.HOME}/.cache/lfm2.5`;
import { ThinkStreamParser } from '../utils/think-parser.js';
import { SERVER_CONFIG } from '../config.js';

export class ThinkingModel {
  constructor(modelConfig) {
    this.modelConfig = modelConfig;
    this._pipeline = null;
    this._loadPromise = null;
    this._stoppingCriteria = new InterruptableStoppingCriteria();
    this._isGenerating = false;
  }

  async load() {
    if (this._loadPromise) return this._loadPromise;

    this._loadPromise = (async () => {
      console.log(`Loading ${this.modelConfig.hfModelId} (dtype=${this.modelConfig.dtype}, device=${SERVER_CONFIG.device})...`);
      const gen = await pipeline(
        'text-generation',
        this.modelConfig.hfModelId,
        {
          dtype: this.modelConfig.dtype,
          device: SERVER_CONFIG.device,
          progress_callback: (p) => {
            if (p.status === 'progress' && p.file?.endsWith('.onnx_data')) {
              process.stdout.write(`\rDownloading ${p.file}: ${Math.round(p.progress || 0)}%   `);
            } else if (p.status === 'done') {
              process.stdout.write('\n');
            }
          },
        }
      );
      console.log(`Model ready: ${this.modelConfig.id}`);
      return gen;
    })();

    return this._loadPromise;
  }

  async ensureLoaded() {
    if (!this._pipeline) {
      this._pipeline = await this.load();
    }
    return this._pipeline;
  }

  interrupt() {
    this._stoppingCriteria.interrupt();
  }

  /**
   * Generate a response with optional streaming.
   *
   * @param {Array<{role: string, content: string}>} messages
   * @param {object} options
   * @param {number} [options.maxNewTokens=4096]
   * @param {(delta: {type: 'reasoning'|'content', textDelta: string}) => void} [options.onDelta]
   * @param {() => void} [options.onDone]
   * @returns {Promise<{content: string, reasoning: string}>}
   */
  async generate(messages, options = {}) {
    const { maxNewTokens = 4096, onDelta, onDone } = options;

    if (this._isGenerating) {
      const err = new Error('Model busy: only one concurrent generation supported.');
      err.status = 503;
      throw err;
    }

    const gen = await this.ensureLoaded();
    this._isGenerating = true;
    this._stoppingCriteria.reset();

    const parser = new ThinkStreamParser();

    const streamer = new TextStreamer(gen.tokenizer, {
      skip_prompt: true,
      skip_special_tokens: false,
      callback_function: (output) => {
        if (output === '<|im_end|>') return;
        const deltas = parser.push(output);
        for (const delta of deltas) {
          onDelta?.(delta);
        }
      },
    });

    try {
      await gen(messages, {
        max_new_tokens: maxNewTokens,
        streamer,
        stopping_criteria: this._stoppingCriteria,
        do_sample: false,
      });
    } finally {
      const remaining = parser.flush();
      for (const delta of remaining) {
        onDelta?.(delta);
      }
      this._isGenerating = false;
      onDone?.();
    }

    return {
      content: parser.content.trim(),
      reasoning: parser.reasoning.trim(),
    };
  }
}
