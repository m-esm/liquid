/** @param {import('express').Response} res */
export function writeSseChunk(res, data) {
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

/** @param {import('express').Response} res */
export function writeSseDone(res) {
  res.write('data: [DONE]\n\n');
}
