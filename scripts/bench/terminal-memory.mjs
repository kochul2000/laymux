// 이 Vite 인스턴스에서만 UI 진입점을 바꾼다. 앱 코드와 IPC는 그대로 둔다.
import { createServer } from "../../ui/node_modules/vite/dist/node/index.js";
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../ui/", import.meta.url));
const entry = readFileSync(new URL("terminal-memory-browser.js", import.meta.url), "utf8");
const server = await createServer({
  root,
  logLevel: "warn",
  cacheDir: "node_modules/.vite-terminal-memory",
  optimizeDeps: {
    noDiscovery: true,
    include: ["@xterm/xterm", "@xterm/headless", "@xterm/addon-serialize"],
  },
  server: { host: "localhost", port: 1420, strictPort: true, watch: null },
  plugins: [
    {
      name: "terminal-memory",
      enforce: "pre",
      load(id) {
        if (id.endsWith("/src/main.tsx")) return entry;
      },
      configureServer(vite) {
        vite.ws.on("memory:sample", (record) => console.log("BENCH " + JSON.stringify(record)));
      },
    },
  ],
});
await server.listen();
const pipe = createInterface({ input: process.stdin });
pipe.on("line", (line) => server.ws.send("memory:next", JSON.parse(line)));
pipe.on("close", () => server.close());
console.log("BENCH " + JSON.stringify({ stage: "listening" }));
