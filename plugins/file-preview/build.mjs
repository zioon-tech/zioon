import { build, context } from "esbuild";
import { fileURLToPath } from "node:url";
const options = {
  absWorkingDir: fileURLToPath(new URL(".", import.meta.url)),
  entryPoints: ["viewer.js"], outfile: "workbench.mjs", bundle: true,
  format: "esm", platform: "browser", target: "es2022", minify: true
};
if (process.argv.includes("--watch")) {
  const ctx = await context(options); await ctx.watch();
} else await build(options);
