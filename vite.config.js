import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import http from "node:http";
import https from "node:https";

function deviceProxyPlugin() {
  return {
    name: "device-proxy",
    // configureServer is a plugin hook — this is the correct place for it
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        // Match /proxy/{protocol}/{host}/{port}{path}
        const m = req.url?.match(/^\/proxy\/(https?)\/([^/]+)\/(\d+)(\/.*)?$/);
        if (!m) return next();

        const [, proto, host, portStr, tail = "/"] = m;
        const port = parseInt(portStr);
        const mod  = proto === "https" ? https : http;

        // Use plain host for default ports — ESP32 WebServer rejects "ip:80"
        const isDefaultPort = (proto === "http" && port === 80) || (proto === "https" && port === 443);
        const hostHeader    = isDefaultPort ? host : `${host}:${portStr}`;

        // Drop hop-by-hop headers that must not be forwarded
        const { host: _h, connection: _c, "transfer-encoding": _te, ...forwardHeaders } = req.headers;

        const proxyReq = mod.request(
          {
            hostname: host,
            port,
            path: tail,
            method: req.method,
            headers: { ...forwardHeaders, host: hostHeader },
          },
          (proxyRes) => {
            res.writeHead(proxyRes.statusCode, proxyRes.headers);
            proxyRes.pipe(res, { end: true });
          }
        );

        proxyReq.on("error", (err) => {
          res.writeHead(502, { "Content-Type": "text/plain" });
          res.end(`Proxy error: ${err.message}`);
        });

        req.pipe(proxyReq, { end: true });
      });
    },
  };
}

export default defineConfig({
  plugins: [react(), deviceProxyPlugin()],
  server: {
    port: 5173,
  },
});
