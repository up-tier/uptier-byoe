// Writes stdout in controlled chunks so the stdio coalescing can be observed.
// Modes (all exit after writing):
//   burst <count> <bytes> <gapMs>  - <count> chunks of <bytes> bytes, <gapMs> apart, no newlines.
//                                    chunk i is one letter (a, b, c, ...) repeated.
//   line-then-partial <gapMs>      - one complete JSON-RPC line, then <gapMs> later a partial chunk.
//   big <total> <piece> <gapMs>    - <total> bytes in <piece>-byte pieces, <gapMs> apart, no newlines.
//   split-emoji <gapMs>            - the 4 bytes of U+1F600 in two 2-byte writes, <gapMs> apart.
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const write = (data) => new Promise((resolve) => process.stdout.write(data, resolve));
const letter = (i) => String.fromCharCode(97 + (i % 26));
const mode = process.argv[2];
if (mode === 'burst') {
  const count = Number(process.argv[3]);
  const bytes = Number(process.argv[4]);
  const gapMs = Number(process.argv[5]);
  for (let i = 0; i < count; i += 1) {
    await write(letter(i).repeat(bytes));
    if (i + 1 < count) await sleep(gapMs);
  }
} else if (mode === 'line-then-partial') {
  const gapMs = Number(process.argv[3]);
  await write('{"jsonrpc":"2.0","id":1,"result":"ok"}\n');
  await sleep(gapMs);
  await write('partial-chunk-no-newline');
} else if (mode === 'big') {
  const total = Number(process.argv[3]);
  const piece = Number(process.argv[4]);
  const gapMs = Number(process.argv[5]);
  let left = total;
  let i = 0;
  while (left > 0) {
    const n = Math.min(piece, left);
    await write(letter(i).repeat(n));
    left -= n;
    i += 1;
    if (left > 0) await sleep(gapMs);
  }
} else if (mode === 'split-emoji') {
  const gapMs = Number(process.argv[3]);
  const bytes = Buffer.from('\u{1F600}', 'utf-8');
  await write(bytes.subarray(0, 2));
  await sleep(gapMs);
  await write(bytes.subarray(2));
} else {
  throw new Error(`unknown chunk-writer mode: ${mode}`);
}
