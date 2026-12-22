import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createServer, type ServerOptions } from "../../src/mcp/server.js";

export interface Harness {
  /** Calls a tool on a JSON-mode server and parses the payload. */
  call(name: string, args?: Record<string, unknown>): Promise<any>;
  /** Calls a tool on a rich-mode server and returns the rendered text. */
  text(name: string, args?: Record<string, unknown>): Promise<string>;
  tools(): Promise<string[]>;
  close(): Promise<void>;
}

async function link(opts: ServerOptions): Promise<Client> {
  const server = createServer(opts);
  const client = new Client({ name: "citator-test", version: "0.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

function firstText(result: any): string {
  const item = result?.content?.[0];
  if (!item || item.type !== "text") throw new Error(`tool returned no text content: ${JSON.stringify(result)}`);
  return item.text as string;
}

/** Two in-memory clients (json + rich) against servers sharing one project root. */
export async function connect(opts: Partial<ServerOptions> & { root: string }): Promise<Harness> {
  const json = await link({ ...opts, output: "json" });
  const rich = await link({ ...opts, output: "rich" });
  return {
    async call(name, args = {}) {
      const text = firstText(await json.callTool({ name, arguments: args }));
      try {
        return JSON.parse(text);
      } catch {
        throw new Error(`tool ${name} returned non-JSON text in json mode: ${text.slice(0, 300)}`);
      }
    },
    async text(name, args = {}) {
      return firstText(await rich.callTool({ name, arguments: args }));
    },
    async tools() {
      const { tools } = await json.listTools();
      return tools.map(t => t.name);
    },
    async close() {
      await json.close();
      await rich.close();
    },
  };
}
