export const SERVER_CONFIG = {
  port: process.env.PORT || 3000,
  eagerLoad: process.env.EAGER_LOAD === 'true',
  // 'cpu' is safe everywhere; 'auto' will attempt CoreML on Apple Silicon
  device: process.env.DEVICE || 'cpu',
};

export const AVAILABLE_MODELS = [
  {
    id: 'LFM2.5-1.2B-Thinking',
    hfModelId: 'LiquidAI/LFM2.5-1.2B-Thinking-ONNX',
    dtype: 'q4',
    type: 'text',
    // Thinking models need a large budget to finish reasoning before producing output.
    // The browser demo uses 65536; we use 32768 as a practical server default.
    defaultMaxTokens: 32768,
    contextLength: 32768,
    description: 'LiquidAI 1.2B thinking/reasoning model',
    created: 1736035200,
  },
  // LFM2.5-1.2B-Instruct: no ONNX weights published yet on HuggingFace.
  // Re-enable once LiquidAI publishes LiquidAI/LFM2.5-1.2B-Instruct-ONNX.
  // {
  //   id: 'LFM2.5-1.2B-Instruct',
  //   hfModelId: 'LiquidAI/LFM2.5-1.2B-Instruct-ONNX',
  //   dtype: 'q4',
  //   type: 'text',
  //   defaultMaxTokens: 4096,
  //   contextLength: 32768,
  //   description: 'LiquidAI 1.2B instruction-tuned chat model',
  //   created: 1736035200,
  // },
  {
    id: 'LFM2.5-VL-1.6B',
    hfModelId: 'LiquidAI/LFM2.5-VL-1.6B-ONNX',
    dtype: null,
    type: 'vision',
    // Quantization config for the 3 ONNX sub-models (matches VL browser demo config.js)
    quantization: { decoder: 'q4', embedImages: 'fp16' },  // ~2.3 GB default
    description: 'LiquidAI 1.6B vision-language model',
    created: 1736035200,
  },
  {
    id: 'LFM2.5-Audio-1.5B',
    hfModelId: 'LiquidAI/LFM2.5-Audio-1.5B',
    dtype: 'q4',
    type: 'audio',
    description: 'LiquidAI 1.5B audio-language model',
    created: 1736035200,
  },
];
