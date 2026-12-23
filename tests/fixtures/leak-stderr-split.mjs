// Writes the MY_SECRET env value to stderr in TWO chunks, split in the
// middle of the secret, then exits with code 3. Used to verify that
// stderr secret scrubbing works across chunk boundaries: neither chunk
// alone contains the whole secret, so per-chunk scrubbing would leak it.
const secret = process.env.MY_SECRET ?? '';
const half = Math.ceil(secret.length / 2);
process.stderr.write('leaked: ' + secret.slice(0, half), () => {
  setTimeout(() => {
    process.stderr.write(secret.slice(half) + '\n');
    process.exit(3);
  }, 50);
});
