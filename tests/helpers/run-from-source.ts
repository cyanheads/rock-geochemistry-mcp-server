/**
 * @fileoverview Loaded before `src/index.ts` in a child process, so that the server runs from its
 * TypeScript source and can send nothing. Bun reads the sources as they are. Node strips the types
 * itself, but looks for the `.js` files that the imports name.
 * @module tests/helpers/run-from-source
 */

import module from 'node:module';

if (!process.versions.bun) {
  module.registerHooks({
    resolve(specifier, context, next) {
      const isOwn = !context.parentURL?.includes('/node_modules/');
      const path =
        isOwn && specifier.startsWith('.') ? specifier.replace(/\.js$/, '.ts') : specifier;
      return next(path, context);
    },
  });
}

// Standard output carries the protocol, so a request shows on standard error.
globalThis.fetch = Object.assign(
  (input: string | URL | Request) => {
    const url = input instanceof Request ? input.url : String(input);
    process.stderr.write(`REQUEST ${url}\n`);
    return Promise.reject(new TypeError('This server runs without a network.'));
  },
  { preconnect: () => {} },
);
