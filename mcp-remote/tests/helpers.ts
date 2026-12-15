import type { McpRemoteConfig } from "../src/config.js";

/** Service configuration of the suites: public URL on `mcp.example.test`, synthetic internal API, no proxies. */
export const testConfig = (overrides: Partial<McpRemoteConfig> = {}): McpRemoteConfig => ({
  port: 0,
  host: "127.0.0.1",
  publicUrl: "https://mcp.example.test/mcp",
  apiUrl: "http://api.internal:3000",
  authorizationServer: "https://api.example.test",
  allowedOrigins: [],
  allowedHosts: ["mcp.example.test"],
  clientIp: { trustedProxies: [] },
  maxBodyBytes: 4096,
  ...overrides,
});
