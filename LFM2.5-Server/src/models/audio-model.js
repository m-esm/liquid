/**
 * LFM2.5-Audio-1.5B Model
 *
 * Uses @huggingface/transformers pipeline API.
 * Audio inputs are accepted as file:// or https:// URLs in the message content
 * using the block format: { type: "input_audio", input_audio: { url: "..." } }
 *
 * Note: The pipeline task and exact audio preprocessing will depend on what
 * the LFM2.5-Audio-1.5B model card specifies. We attempt "text-generation"
 * as the most likely task for an audio-language model.
 */

import {
  pipeline,
  TextStreamer,
  InterruptableStoppingCriteria,
  env,
} from '@huggingface/transformers';
import { SERVER_CONFIG } from '../config.js';

env.cacheDir = process.env.HF_CACHE_DIR ?? `${process.env.HOME}/.cache/lfm2.5`;

export class AudioModel {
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
      console.log(`Loading audio model: ${this.modelConfig.hfModelId} (device=${SERVER_CONFIG.device})...`);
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
      console.log(`Audio model ready: ${this.modelConfig.id}`);
      return gen;
    })();
    return this._loadPromise;
  }

  async ensureLoaded() {
    if (!this._pipeline) this._pipeline = await this.load();
    return this._pipeline;
  }

  interrupt() { this._stoppingCriteria.interrupt(); }

  /**
   * Extract audio URLs from message content blocks (if content is an array).
   * Returns the text content and list of audio URLs for this message.
   *
   * @param {string|Array} content
   * @returns {{ text: string, audioUrls: string[] }}
   */
  static extractAudio(content) {
    if (typeof content === 'string') return { text: content, audioUrls: [] };
    const text = [], audioUrls = [];
    for (const b of content) {
      if (b.type === 'text') text.push(b.text);
      else if (b.type === 'input_audio' && b.input_audio?.url) audioUrls.push(b.input_audio.url);
    }
    return { text: text.join('\n'), audioUrls };
  }

  /**
   * Generate a response. Audio inputs are embedded as references in the prompt
   * until native audio pipeline support is confirmed for this model.
   *
   * @param {Array<{role:string, content:string|Array}>} messages
   * @param {{ maxNewTokens?, onDelta?, onDone? }} options
   */
  async generate(messages, options = {}) {
    const { maxNewTokens = 4096, onDelta, onDone } = options;

    if (this._isGenerating) {
      const err = new Error('Audio model busy: only one concurrent generation supported.');
      err.status = 503;
      throw err;
    }

    const gen = await this.ensureLoaded();
    this._isGenerating = true;
    this._stoppingCriteria.reset();

    // Flatten messages — embed audio URL references into text for now
    const flatMessages = messages.map(m => {
      const { text, audioUrls } = AudioModel.extractAudio(m.content);
      const audioNote = audioUrls.length
        ? `[Audio: ${audioUrls.join(', ')}]\n`
        : '';
      return { role: m.role, content: audioNote + text };
    });

    const streamer = new TextStreamer(gen.tokenizer, {
      skip_prompt: true,
      skip_special_tokens: false,
      callback_function: (output) => {
        if (output === '<|im_end|>') return;
        onDelta?.({ type: 'content', textDelta: output });
      },
    });

    let content = '';
    try {
      await gen(flatMessages, {
        max_new_tokens: maxNewTokens,
        streamer,
        stopping_criteria: this._stoppingCriteria,
        do_sample: false,
      });
    } finally {
      this._isGenerating = false;
      onDone?.();
    }

    return { content, reasoning: '' };
  }
}
