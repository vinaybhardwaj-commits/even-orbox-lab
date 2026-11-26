import { ConfigError, loadConfig } from "./config.js";
import { createGateway } from "./gateway.js";

const path = process.env.KNOB_GATEWAY_CONFIG;
if (!path) { process.stderr.write("Set KNOB_GATEWAY_CONFIG to the path of the config file.\n"); process.exit(2); }
// Nothing one client sends may stop the gateway: an error that escapes every handler is logged (kind only) and the gateway keeps serving.
process.on("uncaughtException", (error) => process.stderr.write(`${JSON.stringify({ ev: "uncaught", kind: error?.name ?? "error", stack: String(error?.stack ?? "").slice(0, 2000) })}\n`));
process.on("unhandledRejection", (reason) => process.stderr.write(`${JSON.stringify({ ev: "unhandled", kind: reason instanceof Error ? reason.name : typeof reason, stack: reason instanceof Error ? String(reason.stack ?? "").slice(0, 2000) : undefined })}\n`));
try {
  const config = loadConfig(path);
  const gateway = createGateway(config);
  const { port } = await gateway.start();
  process.stdout.write(`${JSON.stringify({ ev: "listening", host: config.host, port, mode: config.tls ? "wss" : "ws (loopback test)" })}\n`);
  const stop = () => { void gateway.stop().then(() => process.exit(0)); };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
} catch (error) {
  process.stderr.write(`${error instanceof ConfigError ? error.message : "The gateway could not start."}\n`);
  process.exit(1);
}
