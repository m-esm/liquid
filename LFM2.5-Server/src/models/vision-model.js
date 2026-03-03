/**
 * LFM2.5-VL Node.js Model Runner
 *
 * Port of LFM2.5-VL-1.6B-WebGPU/vl-model.js with:
 *  - onnxruntime-node  (replaces onnxruntime-web)
 *  - @huggingface/hub  (replaces browser fetch + Cache API for model files)
 *  - vision-processor  (replaces browser Canvas image preprocessing)
 */

import * as ort from 'onnxruntime-node';
import { AutoTokenizer, env } from '@huggingface/transformers';
import { createWriteStream, existsSync, mkdirSync } from 'fs';
import { readFile } from 'fs/promises';
import { join } from 'path';
import { pipeline as streamPipeline } from 'stream/promises';
import { processImage, loadImage } from './vision-processor.js';
import { SERVER_CONFIG } from '../config.js';

// External data file counts — matches VL browser demo config.js
const EXTERNAL_DATA_FILE_COUNTS = {
  'decoder_fp16': 2,
};

/**
 * Download a file from URL to local path with progress logging.
 */
async function downloadFile(url, destPath, label) {
  mkdirSync(destPath.split('/').slice(0, -1).join('/'), { recursive: true });
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to download ${label}: ${res.status}`);
  const total = parseInt(res.headers.get('content-length') || '0', 10);
  let received = 0;
  const ws = createWriteStream(destPath);
  const reader = res.body.getReader();
  await streamPipeline(
    (async function* () {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        received += value.length;
        if (total) process.stdout.write(`\r  ${label}: ${Math.round(received / total * 100)}%   `);
        yield value;
      }
      process.stdout.write('\n');
    })(),
    ws
  );
}

/**
 * Get or download a model file, using local cache under env.cacheDir.
 */
async function getModelFile(hfModelId, relativePath, label) {
  const cacheDir = env.cacheDir ?? `${process.env.HOME}/.cache/lfm2.5`;
  const safeName = hfModelId.replace('/', '--');
  const localPath = join(cacheDir, safeName, relativePath);

  if (!existsSync(localPath)) {
    const url = `https://huggingface.co/${hfModelId}/resolve/main/${relativePath}`;
    console.log(`Downloading ${label || relativePath}...`);
    await downloadFile(url, localPath, label || relativePath);
  }
  return localPath;
}

export class VisionModel {
  constructor(modelConfig) {
    this.modelConfig = modelConfig;
    this.tokenizer = null;
    this.embedTokensSession = null;
    this.embedImagesSession = null;
    this.decoderSession = null;
    this.hiddenSize = 1024;
    this.numKVHeads = 8;
    this.headDim = 64;
    this.imageTokenId = null;
    this.imageStartTokenId = null;
    this.imageEndTokenId = null;
    this.eosTokenId = null;
    this.imageCache = new Map();
    this._loadPromise = null;
    this._isGenerating = false;
  }

  async load() {
    if (this._loadPromise) return this._loadPromise;
    this._loadPromise = this._doLoad();
    return this._loadPromise;
  }

  async ensureLoaded() {
    await this.load();
  }

  async _doLoad() {
    const { hfModelId, quantization } = this.modelConfig;
    console.log(`Loading VL model: ${hfModelId}`);

    // Load tokenizer via HF transformers (uses env.cacheDir automatically)
    this.tokenizer = await AutoTokenizer.from_pretrained(hfModelId);

    // Extract special token IDs
    const vocab = this.tokenizer.get_vocab();
    this.imageTokenId      = vocab['<image>']         ?? null;
    this.imageStartTokenId = vocab['<|image_start|>'] ?? null;
    this.imageEndTokenId   = vocab['<|image_end|>']   ?? null;
    this.eosTokenId        = this.tokenizer.eos_token_id;

    // Load config for hidden size / kv heads
    const configPath = await getModelFile(hfModelId, 'config.json', 'config');
    const cfg = JSON.parse(await readFile(configPath, 'utf8'));
    const textCfg = cfg.text_config || cfg;
    this.hiddenSize = textCfg.hidden_size || 1024;
    this.numKVHeads = textCfg.num_key_value_heads || 8;
    this.headDim    = Math.floor(this.hiddenSize / (textCfg.num_attention_heads || 16));

    // Parse quantization config
    const qCfg = typeof quantization === 'object' ? quantization : {
      decoder: quantization,
      embedImages: quantization === 'q4' ? 'q8' : quantization,
    };
    const embedTokensQuant = qCfg.decoder ? 'fp16' : null;
    const embedImagesQuant = qCfg.embedImages || null;
    const decoderQuant     = qCfg.decoder || null;

    this.embedTokensSession = await this._loadSession(hfModelId, 'embed_tokens', embedTokensQuant);
    this.embedImagesSession = await this._loadSession(hfModelId, 'embed_images', embedImagesQuant);
    this.decoderSession     = await this._loadSession(hfModelId, 'decoder',      decoderQuant);

    console.log(`VL model ready: ${hfModelId}`);
  }

  async _loadSession(hfModelId, name, quant) {
    const suffix   = quant ? `_${quant}` : '';
    const fileName = `${name}${suffix}`;
    const onnxRel  = `onnx/${fileName}.onnx`;
    const onnxPath = await getModelFile(hfModelId, onnxRel, `${fileName}.onnx`);

    const sessionOpts = { executionProviders: ['cpu'] };

    // External data file(s)
    const fileCount = EXTERNAL_DATA_FILE_COUNTS[fileName] ?? 1;
    const dataFiles = [];
    for (let i = 0; i < fileCount; i++) {
      const rel = i === 0 ? `onnx/${fileName}.onnx_data` : `onnx/${fileName}.onnx_data_${i}`;
      try {
        const p = await getModelFile(hfModelId, rel, rel.split('/').pop());
        dataFiles.push({ path: `${fileName}.onnx_data${i > 0 ? '_' + i : ''}`, data: p });
      } catch { break; }
    }

    if (dataFiles.length) {
      // onnxruntime-node supports file path strings for external data
      sessionOpts.externalData = dataFiles;
    }

    return await ort.InferenceSession.create(onnxPath, sessionOpts);
  }

  // ── Image embeddings ────────────────────────────────────────────────────

  async getImageEmbeddings(imageUrls) {
    const allEmb = [], tokensPerImg = [];
    let total = 0;
    for (const url of imageUrls) {
      if (this.imageCache.has(url)) {
        const c = this.imageCache.get(url);
        allEmb.push(c.embeddings); tokensPerImg.push(c.numTokens); total += c.numTokens;
        continue;
      }
      const imgData = await loadImage(url);
      const processed = await processImage(imgData);
      const ppt = processed.shape[1];
      const pv = new ort.Tensor('float32', processed.pixelValues, processed.shape);
      const am = new ort.Tensor('int64', processed.attentionMask, [processed.numTiles, ppt]);
      const ss = new ort.Tensor('int64', processed.spatialShapes, [processed.numTiles, 2]);
      const out = await this.embedImagesSession.run({ pixel_values: pv, pixel_attention_mask: am, spatial_shapes: ss });
      const feats = out.image_features;
      const numTokens = feats.dims[0];
      const copy = new Float32Array(feats.data);
      this.imageCache.set(url, { embeddings: copy, numTokens });
      allEmb.push(copy); tokensPerImg.push(numTokens); total += numTokens;
    }
    const combined = new Float32Array(allEmb.reduce((s, e) => s + e.length, 0));
    let off = 0;
    for (const e of allEmb) { combined.set(e, off); off += e.length; }
    return { embeddings: combined, numTokens: total, tokensPerImage: tokensPerImg };
  }

  async getTextEmbeddings(inputIds) {
    const t = new ort.Tensor('int64', new BigInt64Array(inputIds.map(BigInt)), [1, inputIds.length]);
    const out = await this.embedTokensSession.run({ input_ids: t });
    return out.inputs_embeds;
  }

  buildCombinedEmbeddings(inputIds, textEmb, imgEmb) {
    const [, seqLen, hDim] = textEmb.dims;
    const result = new Float32Array(textEmb.data);
    const positions = inputIds.reduce((a, id, i) => { if (id === this.imageTokenId) a.push(i); return a; }, []);
    const nImg = imgEmb.length / hDim;
    for (let i = 0; i < Math.min(positions.length, nImg); i++) {
      result.set(imgEmb.slice(i * hDim, (i + 1) * hDim), positions[i] * hDim);
    }
    return new ort.Tensor('float32', result, [1, seqLen, hDim]);
  }

  initCache() {
    const cache = {};
    for (const name of this.decoderSession.inputNames) {
      if (name.startsWith('past_conv')) {
        cache[name] = new ort.Tensor('float32', new Float32Array(this.hiddenSize * 3), [1, this.hiddenSize, 3]);
      } else if (name.startsWith('past_key_values')) {
        cache[name] = new ort.Tensor('float32', new Float32Array(0), [1, this.numKVHeads, 0, this.headDim]);
      }
    }
    return cache;
  }

  updateCache(cache, outputs) {
    for (const [k, v] of Object.entries(outputs)) {
      if (k.startsWith('present_conv'))
        cache[k.replace('present_conv', 'past_conv')] = v;
      else if (k.startsWith('present.'))
        cache[k.replace('present.', 'past_key_values.')] = v;
    }
  }

  // ── Generation ──────────────────────────────────────────────────────────

  interrupt() { this._interrupted = true; }

  /**
   * @param {Array<{role:string, content:string}>} messages
   * @param {{ maxNewTokens?, onDelta?, onDone?, images?, messageImageMap? }} options
   */
  async generate(messages, options = {}) {
    const { maxNewTokens = 256, onDelta, onDone, images = [], messageImageMap = new Map() } = options;

    if (this._isGenerating) {
      const err = new Error('VL model busy: only one concurrent generation supported.');
      err.status = 503;
      throw err;
    }
    this._isGenerating = true;
    this._interrupted = false;

    try {
      // Process images
      let imgEmb = null, tokensPerImg = [];
      if (images.length > 0) {
        const r = await this.getImageEmbeddings(images);
        imgEmb = r.embeddings; tokensPerImg = r.tokensPerImage;
      }

      // Build messages with <image> placeholders
      let msgs = messages;
      if (images.length > 0) {
        msgs = messages.map((m, idx) => {
          if (m.role === 'user' && messageImageMap.has(idx)) {
            const n = messageImageMap.get(idx).length;
            return { ...m, content: '<image>'.repeat(n) + m.content };
          }
          return m;
        });
      }

      const prompt = this.tokenizer.apply_chat_template(msgs, { add_generation_prompt: true, tokenize: false });
      let inputIds = [...this.tokenizer.encode(prompt)];

      // Expand <image> tokens
      if (images.length > 0) {
        const expanded = [];
        let imgIdx = 0;
        for (const id of inputIds) {
          if (id === this.imageTokenId && imgIdx < tokensPerImg.length) {
            if (this.imageStartTokenId) expanded.push(this.imageStartTokenId);
            for (let i = 0; i < tokensPerImg[imgIdx]; i++) expanded.push(this.imageTokenId);
            if (this.imageEndTokenId) expanded.push(this.imageEndTokenId);
            imgIdx++;
          } else {
            expanded.push(id);
          }
        }
        inputIds = expanded;
      }

      const textEmb = await this.getTextEmbeddings(inputIds);
      let inputsEmbeds = images.length > 0
        ? this.buildCombinedEmbeddings(inputIds, textEmb, imgEmb)
        : textEmb;

      const cache = this.initCache();
      let curLen = inputsEmbeds.dims[1];
      let currentEmbeds = inputsEmbeds;
      const generated = [];

      for (let step = 0; step < maxNewTokens; step++) {
        if (this._interrupted) break;

        const attnMask = new ort.Tensor('int64', new BigInt64Array(curLen).fill(1n), [1, curLen]);
        const outputs  = await this.decoderSession.run({ inputs_embeds: currentEmbeds, attention_mask: attnMask, ...cache });

        const logits = outputs.logits;
        const vs = logits.dims[2];
        const last = logits.data.slice((logits.dims[1] - 1) * vs);
        let maxIdx = 0, maxVal = last[0];
        for (let i = 1; i < vs; i++) if (last[i] > maxVal) { maxVal = last[i]; maxIdx = i; }

        generated.push(maxIdx);

        const tokenText = this.tokenizer.decode([maxIdx], { skip_special_tokens: false });
        onDelta?.({ type: 'content', textDelta: tokenText });

        if (maxIdx === this.eosTokenId) break;

        this.updateCache(cache, outputs);
        currentEmbeds = await this.getTextEmbeddings([maxIdx]);
        curLen++;
      }

      onDone?.();
      return { content: this.tokenizer.decode(generated, { skip_special_tokens: true }), reasoning: '' };
    } finally {
      this._isGenerating = false;
    }
  }

  clearImageCache() { this.imageCache.clear(); }
}
