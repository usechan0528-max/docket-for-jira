import { createRequire } from "node:module";

// Atlaskit CommonJS entry points require CSS. Vite handles it in browser builds.
createRequire(process.cwd() + "/package.json").extensions[".css"] = () => {};
