// Shows how to use Twiggy from any MCP client with a personal token.
import { useState } from "react";
import { api } from "../api";
import { primary } from "./ui";

function Snippet({ title, code }: { title: string; code: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="mt-7">
      <div className="flex items-center justify-between text-sm font-medium">
        {title}
        <button type="button" className="text-xs text-brand-700 underline"
          onClick={() => navigator.clipboard?.writeText(code).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1500); }, () => {})}>
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="mt-1 overflow-x-auto rounded-lg bg-stone-900 p-3 text-xs text-stone-100"><code>{code}</code></pre>
    </div>
  );
}

export function ConnectScreen() {
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState("");
  const endpoint = `${window.location.origin}/mcp`;
  const t = token ?? "<your token>";

  const create = async () => {
    setError("");
    try {
      setToken((await api<{ token: string }>("/api/me/mcp-token", { method: "POST" })).token);
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <div className="h-full overflow-y-auto px-4 py-6">
      <div className="mx-auto max-w-2xl">
        <h1 className="text-2xl font-semibold tracking-tight">Order from any AI assistant</h1>
        <p className="mt-1 text-sm text-stone-600">
          Twiggy is a remote MCP server at <code className="rounded bg-stone-100 px-1">{endpoint}</code>. Connect Claude Desktop, Cursor or MCP Inspector
          with a personal token. Your diet, allergies and the confirm-before-ordering rule apply there too.
        </p>
        <button onClick={create} className={`mt-5 h-11 px-5 ${primary}`}>
          {token ? "Create another token" : "Create MCP token"}
        </button>
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
        {token && (
          <div className="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
            <div className="font-medium">Your token (shown once, valid 30 days)</div>
            <code className="mt-1 block break-all text-xs">{token}</code>
          </div>
        )}
        <Snippet title="Cursor: ~/.cursor/mcp.json" code={JSON.stringify({ mcpServers: { twiggy: { url: endpoint, headers: { Authorization: `Bearer ${t}` } } } }, null, 2)} />
        <Snippet title="Claude Desktop: claude_desktop_config.json (via mcp-remote)" code={JSON.stringify({
          mcpServers: { twiggy: { command: "npx", args: ["-y", "mcp-remote", endpoint, "--header", "Authorization:${AUTH_HEADER}"], env: { AUTH_HEADER: `Bearer ${t}` } } },
        }, null, 2)} />
        <Snippet title="MCP Inspector" code={`npx @modelcontextprotocol/inspector\n# Transport: Streamable HTTP\n# URL: ${endpoint}\n# Authentication > Header: Authorization = Bearer ${t}`} />
      </div>
    </div>
  );
}
