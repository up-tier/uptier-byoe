// Writes the MY_SECRET env value to stderr, then exits with code 3.
// Used to verify that stdio stderr is scrubbed before it reaches the renderer.
console.error('leaked: ' + process.env.MY_SECRET);
process.exit(3);
