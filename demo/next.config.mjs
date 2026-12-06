import path from "node:path";
import { fileURLToPath } from "node:url";
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
/** The demo reads the package straight from ../src (in your app: `transpilePackages: ["mcpunified-whatsapp"]`). */
export default {
  outputFileTracingRoot: root,
  turbopack: { root },
  experimental: { externalDir: true },
  typescript: { tsconfigPath: "./tsconfig.json" },
};
