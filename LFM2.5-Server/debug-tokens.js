/**
 * Debug script: print every raw token emitted by the model.
 * Run: node debug-tokens.js
 */
import { pipeline, TextStreamer, env } from '@huggingface/transformers';

env.cacheDir = `${process.env.HOME}/.cache/lfm2.5`;

console.log('Loading model...');
const gen = await pipeline('text-generation', 'LiquidAI/LFM2.5-1.2B-Thinking-ONNX', {
  dtype: 'q4',
  device: 'cpu',
});
console.log('Model ready. Running generation...\n');

const messages = [{ role: 'user', content: 'Say hello in one sentence.' }];

const tokens = [];
const streamer = new TextStreamer(gen.tokenizer, {
  skip_prompt: true,
  skip_special_tokens: false,
  callback_function: (output) => {
    tokens.push(output);
    process.stdout.write(JSON.stringify(output) + ' ');
  },
});

await gen(messages, {
  max_new_tokens: 512,
  streamer,
  do_sample: false,
});

console.log('\n\n--- Full token list ---');
tokens.forEach((t, i) => console.log(`[${i}] ${JSON.stringify(t)}`));
console.log('\n--- Joined output ---');
console.log(tokens.join(''));
