import { defineConfig } from 'tsup'

export default defineConfig([
  {
    entry: { runtime: 'src/browser/runtime.ts' },
    format: ['iife'],
    globalName: 'OpenFoxVoiceRuntime',
    target: 'es2022',
    outDir: 'assets',
    outExtension: () => ({ js: '.js' }),
    clean: false,
    sourcemap: false,
    dts: false,
  },
  {
    entry: { 'voice-worklet': 'src/browser/voice-worklet.ts' },
    format: ['iife'],
    target: 'es2022',
    outDir: 'assets',
    outExtension: () => ({ js: '.js' }),
    clean: false,
    sourcemap: false,
    dts: false,
  },
])
