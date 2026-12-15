// `npm run cli:build`: the command line (src/cli/main.ts, phase P8) as one ES module for Node 22,
// dist-cli/repackshot-cli.mjs, with everything it uses from src/ inside it and no npm dependency at run time.
import { defineConfig } from 'vite';

export default defineConfig({
  // The command line is one file: the interface's public/ folder (and the libraries in it) is not copied beside it.
  publicDir: false,
  build: {
    ssr: 'src/cli/main.ts',
    outDir: 'dist-cli',
    emptyOutDir: true,
    target: 'node22',
    minify: false,
    rolldownOptions: {
      output: {
        entryFileNames: 'repackshot-cli.mjs',
        codeSplitting: false,
        banner: '#!/usr/bin/env node',
      },
    },
  },
  ssr: { noExternal: true },
});
