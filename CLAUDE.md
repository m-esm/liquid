# liquid — WebGPU Browser Demos for LFM2.5

Two in-browser demo apps for Liquid AI's LFM2.5 model family, running entirely client-side via WebGPU + ONNX Runtime. No server-side inference.

## Project structure

```
liquid/
├── LFM2.5-1.2B-Thinking-WebGPU/   # React/TS chat app with thinking/reasoning UI
└── LFM2.5-VL-1.6B-WebGPU/         # Vanilla JS webcam captioning (vision-language)
```

Both are published as Hugging Face Spaces (see each README front-matter).

---

## LFM2.5-1.2B-Thinking-WebGPU

**Stack:** React 19, TypeScript, Vite 8 (beta), Tailwind CSS 4, `@huggingface/transformers` ^4.0.0-next

**Model:** `LiquidAI/LFM2.5-1.2B-Thinking-ONNX` loaded at `q4` dtype via WebGPU

**Key files:**
- `src/hooks/LLMProvider.tsx` — model loading, streaming generation, chat state
- `src/hooks/LLMContext.ts` — context types (`ChatMessage`, `LoadingStatus`, `ReasoningEffort`)
- `src/utils/think-parser.ts` — parses `<think>...</think>` streaming tokens into `reasoning` vs `content` deltas
- `src/components/ChatApp.tsx` — main chat UI
- `src/components/ReasoningBlock.tsx` — collapsible reasoning display

**Generation params:** `max_new_tokens: 65536`, `do_sample: false`

**Dev:** `npm run dev` | **Build:** `npm run build` (tsc + vite)

---

## LFM2.5-VL-1.6B-WebGPU

**Stack:** Vanilla JS (ES modules), Vite 5, `@huggingface/transformers` ^3.7.1, `onnxruntime-web`

**Model:** `LiquidAI/LFM2.5-VL-1.6B-ONNX` — vision-language, 3 quantization tiers:
| Config ID | Label | Size |
|-----------|-------|------|
| `LFM2.5-VL-1.6B-merge-linear-Q4-Q4` | Vision Q4, Decoder Q4 | ~1.8 GB |
| `LFM2.5-VL-1.6B-merge-linear-Q4-FP16` | Vision FP16, Decoder Q4 | ~2.3 GB (default) |
| `LFM2.5-VL-1.6B-merge-linear-FP16-FP16` | Vision FP16, Decoder FP16 | ~3.5 GB |

**Key files:**
- `config.js` — model configs, HF Hub paths, quantization options
- `infer.js` — model load/generate/cache logic
- `vl-model.js` / `vl-processor.js` — vision-language model/processor wrappers
- `webgpu-inference.js` — WebGPU inference engine
- `ui.js` — DOM manipulation helpers
- `main.js` — app bootstrap, event wiring

**Feature:** Live webcam captioning with adjustable resolution (256–512px)

**Dev:** `npm run dev` | **Docker:** `Dockerfile` present (used by HF Spaces)

---

## About LFM2.5 (Liquid AI)

Released Jan 5, 2026. Hybrid architecture trained on 28T tokens with RL post-training.

| Variant | Params | Notes |
|---------|--------|-------|
| LFM2.5-1.2B-Thinking | 1.2B | Reasoning/thinking model (used here) |
| LFM2.5-VL-1.6B | 1.6B | Vision-language, multilingual (used here) |
| LFM2.5-Audio-1.5B | 1.5B | Native audio I/O |
| LFM2.5-1.2B-JP | 1.2B | Japanese-optimized |

Beats Llama 3.2 1B, Gemma 3 1B, Qwen3-1.7B on GPQA/MMLU-Pro/IFEval at same scale.
Deployment formats: ONNX, GGUF, MLX, vLLM, LEAP (Liquid's Edge AI Platform).

---

## WebGPU requirements

- Chrome with WebGPU enabled (or `chrome://flags/#enable-unsafe-webgpu`)
- ~2–4 GB GPU memory depending on quantization
- Models cached in browser after first download (Cache API)

---

## Common tasks

```bash
# Run thinking demo locally
cd LFM2.5-1.2B-Thinking-WebGPU && npm install && npm run dev

# Run VL demo locally
cd LFM2.5-VL-1.6B-WebGPU && npm install && npm run dev

# Build thinking demo for HF Spaces
cd LFM2.5-1.2B-Thinking-WebGPU && npm run build
# dist/ is the app_file root per README front-matter
```
