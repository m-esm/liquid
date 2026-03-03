/**
 * LFM2-VL Image Processor — Node.js port of vl-processor.js
 *
 * All browser Canvas API replaced with sharp.
 * Logic, constants, and output shapes are identical to the browser version.
 */

import sharp from 'sharp';

// Configuration from preprocessor_config.json (unchanged from browser version)
const CONFIG = {
  tileSize: 512,
  maxTiles: 10,
  minTiles: 2,
  rescaleFactor: 1 / 255,
  useThumbnail: true,
  patchSize: 16,
  patchesPerTile: 32,   // 512 / 16
  downsampleFactor: 2,
  minImageTokens: 64,
  maxImageTokens: 256,
  maxPixelsTolerance: 2.0,
};

const NORM_SCALE = 1 / 127.5;
const NORM_OFFSET = -1.0;

// ── Geometry helpers (unchanged from browser version) ──────────────────────

function roundByFactor(n, f) { return Math.round(n / f) * f; }
function ceilByFactor(n, f)  { return Math.ceil(n / f) * f; }
function floorByFactor(n, f) { return Math.floor(n / f) * f; }

function findClosestAspectRatio(aspectRatio, targetRatios, width, height, imageSize) {
  let bestDiff = Infinity, bestRatio = [1, 1];
  const area = width * height;
  for (const ratio of targetRatios) {
    const diff = Math.abs(aspectRatio - ratio[0] / ratio[1]);
    if (diff < bestDiff) { bestDiff = diff; bestRatio = ratio; }
    else if (diff === bestDiff) {
      if (area > 0.5 * imageSize * imageSize * ratio[0] * ratio[1]) bestRatio = ratio;
    }
  }
  return bestRatio;
}

function isImageTooLarge(w, h) {
  const { patchSize, maxImageTokens, downsampleFactor, maxPixelsTolerance } = CONFIG;
  const hBar = Math.max(patchSize, roundByFactor(h, patchSize));
  const wBar = Math.max(patchSize, roundByFactor(w, patchSize));
  return hBar * wBar > maxImageTokens * patchSize ** 2 * downsampleFactor ** 2 * maxPixelsTolerance;
}

function smartResize(w, h) {
  const { patchSize, downsampleFactor, minImageTokens, maxImageTokens } = CONFIG;
  const f = patchSize * downsampleFactor;  // 32
  const minPx = minImageTokens * patchSize ** 2 * downsampleFactor ** 2;
  const maxPx = maxImageTokens * patchSize ** 2 * downsampleFactor ** 2;
  let hBar = Math.max(f, roundByFactor(h, f));
  let wBar = Math.max(f, roundByFactor(w, f));
  if (hBar * wBar > maxPx) {
    const beta = Math.sqrt((h * w) / maxPx);
    hBar = Math.max(f, floorByFactor(h / beta, f));
    wBar = Math.max(f, floorByFactor(w / beta, f));
  } else if (hBar * wBar < minPx) {
    const beta = Math.sqrt(minPx / (h * w));
    hBar = ceilByFactor(h * beta, f);
    wBar = ceilByFactor(w * beta, f);
  }
  return { width: wBar, height: hBar };
}

function calculateTileGrid(w, h) {
  const { tileSize, minTiles, maxTiles } = CONFIG;
  const seen = new Set(), ratios = [];
  for (let n = minTiles; n <= maxTiles; n++)
    for (let a = 1; a <= n; a++)
      for (let b = 1; b <= n; b++) {
        const t = a * b;
        if (t >= minTiles && t <= maxTiles) {
          const key = `${a},${b}`;
          if (!seen.has(key)) { seen.add(key); ratios.push([a, b]); }
        }
      }
  ratios.sort((a, b) => a[0] * a[1] - b[0] * b[1]);
  if (!ratios.length) return { rows: 1, cols: 1 };
  const [cols, rows] = findClosestAspectRatio(w / h, ratios, w, h, tileSize);
  return { rows, cols };
}

// ── Patch extraction (works on raw RGB Buffer from sharp) ──────────────────

function extractPatches(rgbBuffer, imgWidth, patchesH, patchesW, pixelValues, attentionMask, tileOffset, maskOffset, maxPatchesPerTile) {
  const { patchSize } = CONFIG;
  const patchDim = patchSize * patchSize * 3;
  let patchIdx = 0;

  for (let py = 0; py < patchesH; py++) {
    for (let px = 0; px < patchesW; px++) {
      attentionMask[maskOffset + patchIdx] = 1n;
      const patchBase = tileOffset + patchIdx * patchDim;
      let out = 0;
      for (let dy = 0; dy < patchSize; dy++) {
        const rowBase = ((py * patchSize + dy) * imgWidth + px * patchSize) * 3;
        for (let dx = 0; dx < patchSize; dx++) {
          const src = rowBase + dx * 3;
          pixelValues[patchBase + out++] = rgbBuffer[src]     * NORM_SCALE + NORM_OFFSET;
          pixelValues[patchBase + out++] = rgbBuffer[src + 1] * NORM_SCALE + NORM_OFFSET;
          pixelValues[patchBase + out++] = rgbBuffer[src + 2] * NORM_SCALE + NORM_OFFSET;
        }
      }
      patchIdx++;
    }
  }

  // Pad remaining slots with zeros (attentionMask already 0n by default)
  for (let i = patchIdx; i < maxPatchesPerTile; i++) {
    attentionMask[maskOffset + i] = 0n;
  }
}

// ── Image loading ──────────────────────────────────────────────────────────

/**
 * Load an image from a URL (https://) or file path (file:///...) into a sharp instance.
 * Returns { sharpImg, width, height }.
 */
export async function loadImage(src) {
  let buffer;
  if (src.startsWith('file://')) {
    const { readFile } = await import('fs/promises');
    buffer = await readFile(new URL(src));
  } else {
    const res = await fetch(src);
    if (!res.ok) throw new Error(`Failed to fetch image ${src}: ${res.status}`);
    buffer = Buffer.from(await res.arrayBuffer());
  }
  const img = sharp(buffer);
  const meta = await img.metadata();
  return { sharpImg: img, width: meta.width, height: meta.height, buffer };
}

// ── Main processor ─────────────────────────────────────────────────────────

/**
 * Process an image into flattened patches for the VL model.
 * Drop-in replacement for processImage() from vl-processor.js.
 *
 * @param {{ sharpImg: sharp.Sharp, width: number, height: number }} image
 * @returns {Promise<{ pixelValues, attentionMask, spatialShapes, numTiles, shape }>}
 */
export async function processImage({ sharpImg, width, height, buffer }) {
  const { tileSize, patchSize, useThumbnail } = CONFIG;
  const patchesPerSide = CONFIG.patchesPerTile;  // 32
  const maxPatchesPerTile = patchesPerSide * patchesPerSide;  // 1024
  const patchDim = patchSize * patchSize * 3;  // 768

  const needsSplitting = isImageTooLarge(width, height);

  if (needsSplitting) {
    const { rows, cols } = calculateTileGrid(width, height);
    if (rows * cols > 1) {
      const numTiles = rows * cols + (useThumbnail ? 1 : 0);
      const pixelValues  = new Float32Array(numTiles * maxPatchesPerTile * patchDim);
      const attentionMask = new BigInt64Array(numTiles * maxPatchesPerTile);
      const spatialShapes = new BigInt64Array(numTiles * 2);

      // Resize full image to grid dimensions, then crop tiles
      const targetW = tileSize * cols;
      const targetH = tileSize * rows;
      const resizedBuf = await sharp(buffer)
        .resize(targetW, targetH, { fit: 'fill' })
        .raw()
        .toBuffer();

      let tileIdx = 0;
      for (let row = 0; row < rows; row++) {
        for (let col = 0; col < cols; col++) {
          // Crop tile from the resized buffer
          const tileBuf = await sharp(resizedBuf, { raw: { width: targetW, height: targetH, channels: 3 } })
            .extract({ left: col * tileSize, top: row * tileSize, width: tileSize, height: tileSize })
            .raw()
            .toBuffer();

          extractPatches(tileBuf, tileSize, patchesPerSide, patchesPerSide, pixelValues, attentionMask,
            tileIdx * maxPatchesPerTile * patchDim, tileIdx * maxPatchesPerTile, maxPatchesPerTile);

          spatialShapes[tileIdx * 2]     = BigInt(patchesPerSide);
          spatialShapes[tileIdx * 2 + 1] = BigInt(patchesPerSide);
          tileIdx++;
        }
      }

      // Thumbnail (variable size, smart-resized)
      if (useThumbnail) {
        const { width: tw, height: th } = smartResize(width, height);
        const thumbBuf = await sharp(buffer)
          .resize(tw, th, { fit: 'fill' })
          .raw()
          .toBuffer();
        const tpH = th / patchSize, tpW = tw / patchSize;
        extractPatches(thumbBuf, tw, tpH, tpW, pixelValues, attentionMask,
          tileIdx * maxPatchesPerTile * patchDim, tileIdx * maxPatchesPerTile, maxPatchesPerTile);
        spatialShapes[tileIdx * 2]     = BigInt(tpH);
        spatialShapes[tileIdx * 2 + 1] = BigInt(tpW);
        tileIdx++;
      }

      return { pixelValues, attentionMask, spatialShapes, numTiles, shape: [numTiles, maxPatchesPerTile, patchDim] };
    }
  }

  // Single-tile path
  const { width: rw, height: rh } = smartResize(width, height);
  const rgbBuf = await sharp(buffer)
    .resize(rw, rh, { fit: 'fill' })
    .raw()
    .toBuffer();

  const numTiles = 1;
  const pixelValues  = new Float32Array(numTiles * maxPatchesPerTile * patchDim);
  const attentionMask = new BigInt64Array(numTiles * maxPatchesPerTile);
  const spatialShapes = new BigInt64Array(numTiles * 2);

  const pH = rh / patchSize, pW = rw / patchSize;
  extractPatches(rgbBuf, rw, pH, pW, pixelValues, attentionMask, 0, 0, maxPatchesPerTile);
  spatialShapes[0] = BigInt(pH);
  spatialShapes[1] = BigInt(pW);

  return { pixelValues, attentionMask, spatialShapes, numTiles, shape: [numTiles, maxPatchesPerTile, patchDim] };
}
