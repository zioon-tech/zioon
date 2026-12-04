import { startVitest } from "vitest/node";
import config from "../vitest.config.ts";

// Load the existing config with Node's native TypeScript support. This avoids
// esbuild's filesystem-based config bundling on hosts where that open stalls.
const context = await startVitest("test", process.argv.slice(2), {
  ...config.test,
  root: process.cwd(),
  config: false,
  run: true
}, { ...config, configFile: false });
await context?.close();
