# Dots Computer Use

[English](README.md)

把 Lexmount Runtime 的 HTTP 请求、云浏览器、持久存储和远程客户端能力提供给 MCP 客户端。服务使用 OAuth 授权，入口为 `main.mjs`，在 Runtime 中运行，无需安装 npm 依赖。

## 用 Runtime CLI 部署

### 1. 配置 CLI

安装 `runtime-cli`，从已开通 Runtime 的项目获取 API Key 和项目 ID。将以下变量设到终端环境，或填入用户主目录的 `lexmount.env`。API 地址要与凭证所属站点一致。中国站使用 `https://api.lexmount.cn`。 [CLI 安装与配置](https://browser.lexmount.cn/docs/runtime/cli)

```dotenv
LEXMOUNT_API_KEY=<你的 API Key>
LEXMOUNT_PROJECT_ID=<你的项目 ID>
LEXMOUNT_BASE_URL=https://api.lexmount.com
```

### 2. 初始化部署目录

如果 `runtime-cli init --help` 中有 `--import`，且终端可以运行 Git，就可以把 GitHub 上的案例导入展示仓库之外的新目录或空目录。CLI 会创建已停止的云实例，并把实例 ID 写入导入后的 `.runtime.config`。

```sh
runtime-cli init --import https://github.com/lexmount/awesome-runtime/tree/main/projects/dots-computer-use ./dots-computer-use
cd ./dots-computer-use
```

如果从本地检出的代码部署，或手上的 CLI 尚未支持 `--import`，在 `awesome-runtime` 的根目录执行下面的命令。目标目录须为新目录或空目录。PowerShell 中用 `Copy-Item` 代替 `cp`。

```sh
runtime-cli init ../dots-computer-use-deploy --name dots-computer-use
cp projects/dots-computer-use/*.mjs ../dots-computer-use-deploy/
cd ../dots-computer-use-deploy
```

走本地复制方式时，把生成的 `.runtime.config` 中的 `entry` 改为 `main.mjs`。保留生成的 `instance_id`，把 `max_runtime_ms` 设为 `0`，服务会持续运行到手动停止。

### 3. 设置 OAuth 密码并部署

在 macOS 或 Linux 上用 `uuidgen` 生成一个新的随机 UUID，PowerShell 中用 `[guid]::NewGuid().ToString()`。将部署目录 `.runtime.config` 中的 `env` 改成下面的对象，并填入生成的 UUID。含有密码的配置文件保存在本地。

```json
{
  "MCP_OAUTH_PASSWORD": "<替换为生成的 UUID>"
}
```

```sh
runtime-cli deploy
runtime-cli log --no-follow
runtime-cli instance list
```

实例运行后，从实例列表复制公开 HTTPS 地址。如果地址还未出现，查看日志并重新查询实例列表。在部署目录执行 `runtime-cli stop` 可停止服务。

## 验证并接入 MCP 客户端

将下面的地址换成实例的公开 HTTPS Origin，结尾不加斜杠。未授权访问 `/mcp` 会收到 HTTP 401 和 `WWW-Authenticate` 响应头。资源发现路径返回包含 MCP 资源及授权服务器地址的 JSON。

```sh
origin='https://<你的 Runtime 服务主机>'
curl -i "$origin/mcp"
curl -fsS "$origin/.well-known/oauth-protected-resource/mcp"
```

1. 在支持 OAuth 的 MCP 客户端添加 `https://<你的 Runtime 服务主机>/mcp`，传输选择 **Streamable HTTP**。
2. 在授权页核对客户端和回调主机，再输入部署时设置的 UUID 密码。
3. 检查客户端能否列出 `fetch`、`browser_create` 等工具。可以用 `{"url":"https://example.com/"}` 调用 `fetch`，确认能返回 HTTP 状态和响应句柄。用 `response_text` 读取正文，或用 `response_discard` 释放句柄。
4. 想试云浏览器时，先调用 `browser_create`。将返回的 `handle` 和示例 URL 传给 `browser_session_openUrl`，再用同一个句柄调用 `browser_session_screenshot` 截图，最后调用 `browser_session_destroy` 关闭会话。

服务支持 OAuth 授权码、S256 PKCE 和动态客户端注册。访问令牌有效期为 15 分钟。支持刷新令牌的客户端可轮换令牌，最长为授权后的 7 天。客户端注册和令牌保存在本次运行的内存中，实例重启后需要重新连接并授权。授权客户端可以调用全部工具，共享实例数据和已连接客户端的权限。 [MCP 授权规范](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)

### 可选环境变量

将这些变量写入部署目录中 `.runtime.config` 的 `env`，然后重新执行 `runtime-cli deploy`。

| 变量 | 用途 |
| --- | --- |
| `MCP_PUBLIC_URL` | 覆盖根据请求推断的公开 Origin。填写完整 HTTPS Origin，例如 `https://mcp.example.com`，不带路径。 |
| `MCP_ALLOWED_ORIGINS` | 允许来自其他 Origin 的浏览器请求访问 `/mcp`。多个 Origin 用逗号分隔。 |
| `MCP_CLIENT_METADATA_ORIGINS` | 启用指定提供方的客户端元数据文档。填写受信任的 HTTPS Origin，例如元数据托管在 ChatGPT 时填写 `https://chatgpt.com`。Runtime 必须能访问该文档。 |

### 启用存储和远程客户端工具

- **持久存储。** 按需运行 `runtime-cli storage db create dots-db`、`runtime-cli storage kv create dots-kv` 或 `runtime-cli storage oss create dots-files`。已有资源可直接使用其准确名称。停止实例，将资源名称填入 `.runtime.config` 中对应的 `storage.db`、`storage.kv` 或 `storage.oss` 数组，再执行 `runtime-cli deploy`。
- **远程客户端。** 在需要连接的电脑或服务器上运行 `runtime-cli daemon start`。用 `runtime-cli daemon list` 确认在线，再通过 `runtime-cli daemon config <client-id>` 配置所需权限。在 MCP 中调用 `remote_hosts` 获取 `hostId`。 [Runtime CLI 指南](https://browser.lexmount.cn/docs/runtime/cli)

## 工具与调用参数

| 工具 | 用途 |
| --- | --- |
| `fetch`、`response_*` | 发起 HTTP 请求，通过响应句柄读取或丢弃正文。 |
| `env_*` | 读取执行环境变量，OAuth 密码会被过滤。 |
| `kv_*`、`object_*`、`idb_*` | 读写已关联的 KV、对象和 IndexedDB 存储。 |
| `browser_*` | 创建或接入云浏览器会话、操作页面、截图及导出 PDF。 |
| `remote_*`、`stream_*` | 操作连接客户端上允许访问的文件、进程、HTTP 和 TCP 连接，并按句柄读写流。 |

`tools/list` 返回各工具的参数定义。`options` 采用对应 Runtime API 的字段。 [Runtime 接口参考](https://browser.lexmount.cn/docs/runtime/capabilities)
