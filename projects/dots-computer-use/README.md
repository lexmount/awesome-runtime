# Dots Computer Use

[简体中文](README.zh-CN.md)

An OAuth-protected MCP server for Lexmount Runtime. Connect an MCP client to use cloud browsers, HTTP requests, persistent storage, and tools on connected computers or servers. The service runs `main.mjs` in Lexmount Runtime and uses built-in modules without npm dependencies.

## Deploy with Runtime CLI

### 1. Connect the CLI

Install `runtime-cli` and use an API key and project ID from a project with Runtime access. Set the three connection values in your shell or in `lexmount.env` in your home directory. Use the API origin for the site that issued your credentials. For the China site, use `https://api.lexmount.cn`. [CLI installation and configuration](https://browser.lexmount.com/docs/runtime/cli)

```dotenv
LEXMOUNT_API_KEY=<your-api-key>
LEXMOUNT_PROJECT_ID=<your-project-id>
LEXMOUNT_BASE_URL=https://api.lexmount.com
```

### 2. Initialize a deployment directory

If `runtime-cli init --help` lists `--import` and Git is on your PATH, import this GitHub directory into a new or empty directory outside the showcase checkout. The CLI creates a stopped cloud instance and writes its ID to the imported `.runtime.config`.

```sh
runtime-cli init --import https://github.com/lexmount/awesome-runtime/tree/main/projects/dots-computer-use ./dots-computer-use
cd ./dots-computer-use
```

To deploy from a local checkout, or with a CLI build that lacks `--import`, run this from the root of `awesome-runtime`. Use a new or empty destination. In PowerShell, use `Copy-Item` in place of `cp`.

```sh
runtime-cli init ../dots-computer-use-deploy --name dots-computer-use
cp projects/dots-computer-use/*.mjs ../dots-computer-use-deploy/
cd ../dots-computer-use-deploy
```

For the local-copy route, change `entry` to `main.mjs` in the generated `.runtime.config`. Keep the generated `instance_id` and set `max_runtime_ms` to `0` to keep serving until you stop the instance.

### 3. Set the OAuth password and deploy

Generate a random UUID for this deployment with `uuidgen` on macOS or Linux, or `[guid]::NewGuid().ToString()` in PowerShell. In the initialized deployment directory, set `env` in `.runtime.config` to the object below and paste in your UUID. Keep the file containing the password local.

```json
{
  "MCP_OAUTH_PASSWORD": "<paste-your-generated-uuid>"
}
```

```sh
runtime-cli deploy
runtime-cli log --no-follow
runtime-cli instance list
```

When the instance is running, copy its public HTTPS URL from the instance list. If the URL is still missing, check the logs and list the instances again. Stop the service with `runtime-cli stop` from the deployment directory.

## Verify and connect

Replace the origin with your instance URL, without a trailing slash. An unauthenticated request to `/mcp` returns HTTP 401 with a `WWW-Authenticate` header. The discovery URL returns JSON with the MCP resource and authorization server.

```sh
origin='https://<your-runtime-host>'
curl -i "$origin/mcp"
curl -fsS "$origin/.well-known/oauth-protected-resource/mcp"
```

1. Add `https://<your-runtime-host>/mcp` to an OAuth-capable MCP client and select **Streamable HTTP**.
2. Check the client and callback host on the authorization page, then enter your deployment UUID password.
3. Confirm that the client lists tools such as `fetch` and `browser_create`. For a simple check, call `fetch` with `{"url":"https://example.com/"}` and confirm the tool returns the HTTP status and a response handle. Use `response_text` to read the body or `response_discard` to release it.
4. To try a cloud browser, call `browser_create`. Pass its `handle` and the example URL to `browser_session_openUrl`, use the same handle with `browser_session_screenshot`, then close the session with `browser_session_destroy`.

OAuth uses authorization code with S256 PKCE and supports dynamic client registration. Access lasts 15 minutes. Clients that request refresh tokens can rotate them for up to seven days from authorization. Registration and tokens are held in memory, so reconnect and reauthorize after restarting the service. Authorized clients can use every exposed tool and share the instance's data and connected-client access. [MCP authorization specification](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

### Optional settings

Set these under `env` in the deployment directory's `.runtime.config`, then run `runtime-cli deploy` again.

| Variable | When to set it |
| --- | --- |
| `MCP_PUBLIC_URL` | Override the origin inferred from the incoming HTTPS URL. Use an HTTPS origin such as `https://mcp.example.com`, with no path. |
| `MCP_ALLOWED_ORIGINS` | Allow additional browser request origins for `/mcp`. Use a comma-separated list of exact origins. |
| `MCP_CLIENT_METADATA_ORIGINS` | Enable client metadata documents for trusted providers. List their HTTPS origins, for example `https://chatgpt.com` for a metadata URL served there. Runtime must be able to reach the document. |

### Enable storage and connected-client tools

- **Storage.** Use `runtime-cli storage db create dots-db`, `runtime-cli storage kv create dots-kv`, or `runtime-cli storage oss create dots-files` for the resources you want. For an existing resource, use its exact name. Stop the instance and put the names in the matching `storage.db`, `storage.kv`, or `storage.oss` arrays in `.runtime.config` before running `runtime-cli deploy` again.
- **Connected clients.** Run `runtime-cli daemon start` on the computer or server you want to connect. Confirm it is online with `runtime-cli daemon list` and set the permissions the project needs with `runtime-cli daemon config <client-id>`. Call `remote_hosts` from MCP to find its `hostId`. [Runtime CLI guide](https://browser.lexmount.com/docs/runtime/cli)

## What the tools cover

| Tools | Use |
| --- | --- |
| `fetch`, `response_*` | Make HTTP requests and read or discard the response body by handle. |
| `env_*` | Read execution environment values. The OAuth password is excluded. |
| `kv_*`, `object_*`, `idb_*` | Read and write associated KV, object, and IndexedDB stores. |
| `browser_*` | Create or attach to a cloud browser session, control pages, take screenshots, and export PDFs. |
| `remote_*`, `stream_*` | Access permitted files, processes, HTTP and TCP connections on a connected client, and read or write streams by handle. |

`tools/list` returns the parameter schemas. Runtime methods supply the fields for each tool's `options` object. [Runtime API reference](https://browser.lexmount.com/docs/runtime/capabilities)
