// The core uses the `buffer` package's Buffer; esbuild injects it so bundled code that expects a global Buffer finds one.
export { Buffer } from 'buffer';
