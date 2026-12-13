# 纸间 · 本地 Agent 接口 v1

纸间 1.6 在 Mac 应用打开期间提供 HTTP over Unix domain socket。可以把这份文档直接交给本机 Agent。数据来自「文稿 / Zhijian」。使用接口时由纸间处理保存、附件路径和版本检查，请勿同时直接改同一篇笔记的磁盘文件。

## 连接

```bash
SOCKET="$HOME/Library/Application Support/Zhijian/Agent/notes.sock"
curl -sS --unix-socket "$SOCKET" http://localhost/v1/health
```

健康检查返回 `{"service":"zhijian","version":1,"uiReady":true,"access":"off"}`。`uiReady` 表示这个服务进程已收到桌面工作区首次加载完成的信号。连接失败时先打开纸间。Agent 接口无 TCP 端口，使用上述 socket 请求时，localhost 是请求中的主机名。请勿转发到网络。

权限可在右下角的「本地 Agent」或「外观与偏好」里修改，重启保留。默认 `off` 仅保留健康检查，`read` 只允许读取，`write` 允许读写。限制适用于之后的请求。它按当前 Mac 用户的文件访问权限控制，目录 0700、套接字 0600，同一用户下能访问套接字的进程无需单独的密钥。接口不提供 DeepSeek、AI 密钥、个人设置或任意路径读写。关闭接口不会改变操作系统对笔记文件的访问权限。

## 命令行

先在应用中选择只读或读写，再运行笔记相关命令。

在项目根目录执行 `node scripts/zhijian.mjs help`。也可以直接用应用内置的 Node 和脚本。应用挪动过时，按实际位置调整 APP。

```bash
APP="$PWD/dist/纸间.app"
RES="$APP/Contents/Resources"
zhijian_notes() { "$RES/runtime/node" "$RES/app/zhijian.mjs" "$@"; }
zhijian_notes health
zhijian_notes folders
zhijian_notes notes '会议'
```

以下示例需要替换大写 ID 和版本号。写入会直接改变本机笔记库。脚本只接受从标准输入传入的非空正文，避免意外清空旧笔记。

```bash
zhijian_notes read 'NOTE_ID'
printf '\n\n## 下一步\n\n周五回顾。\n' | zhijian_notes append 'NOTE_ID' 'REVISION'
zhijian_notes create 'FOLDER_ID' '读书记录' < ./draft.md
zhijian_notes trash
```

## 请求与返回

前缀为 `http://localhost/v1`。包含请求体时使用 UTF-8 JSON 对象并发送 `Content-Type: application/json`。错误以 HTTP 状态和 `{"error":"..." }` 返回。

| 方法 | 路径 | 用法 |
|---|---|---|
| GET | `/health` | 连接、权限、工作区状态 |
| GET | `/folders` | 返回 `folders` 数组，包含 id、name 和摘要 |
| GET | `/folders/{id}` | 单个文件夹及摘要状态 |
| POST | `/folders` | `{"name":"读书笔记"}` |
| PATCH | `/folders/{id}` | 用 `name` 重命名文件夹 |
| GET | `/notes` | 返回 `notes` 数组，支持 `q` 搜索标题和全文，`folderId` 限定范围。关键词上限 256 字符 |
| GET | `/notes/{id}` | 读取完整笔记，含 markdown、revision、folderId、title、pinned、layout、summary、summaryStale、updatedAt |
| POST | `/notes` | `{"folderId":"...","title":"...","markdown":"..."}`，folderId 必填，返回新笔记 |
| PATCH | `/notes/{id}` | 必填 `revision`。可传 title、folderId、pinned、layout、markdown 或 append，返回更新后的笔记 |
| POST | `/notes/{id}/assets` | 传 name 和 dataUrl，例如 `data:image/png;base64,...`。PNG、JPEG、GIF、WebP、AVIF，每张至多 15 MB |
| GET | `/notes/{id}/assets/{文件名}` | 返回该笔记的附件字节 |
| DELETE | `/notes/{id}` | 请求头 `If-Match: REVISION`，返回 `entry`。笔记及附件一起移到最近删除 |
| GET | `/trash` | 返回 `entries`，含回收项 id、originalId、kind、name、deletedAt |
| POST | `/trash/{回收项id}/restore` | 不需要请求体。原文件夹也已删除时先恢复文件夹 |

## 写入规则

1. 先读目标笔记，确认 id、原文与 revision。标题可能重名。每次写入都用本次读取的版本。若响应超时，先读回检查，避免重复追加或创建。
2. 局部补充优先用 `append`。它原样追加，包括传入的换行。`markdown` 会覆盖整篇，二者不能同时提供。要替换段落，请先在读取的原文中确认匹配位置唯一，保留其余 Markdown 和附件引用，再携带相同的 revision 提交。正文上限 500 万 UTF-16 代码单元，标题上限 200。
3. 缺少版本返回 428。409 通常表示已被修改，请重读并核对差异，避免拿新版本号强行覆盖。403 请检查权限。若人在编辑时发生冲突，应用将尝试把编辑器的内容及附件另存为「本地副本」。
4. 上传图片后，正文中用 `![图注](assets/文件名.png)` 引用响应的 `relativePath`。上传本身不会替你修改正文。可追加 `{width=60%}`，宽度 25–100%。图组、预览卡片和表格原文块请保留已有起止标记。
5. 读取、搜索、写入不会调用模型。`summaryStale` 为 true 时，摘要可能缺失或已过时，需要准确内容时读取正文。摘要仍由用户手动刷新。清空回收站与删除整个文件夹未开放给 Agent。

```bash
# 只读搜索
curl -sS --unix-socket "$SOCKET" -G 'http://localhost/v1/notes' --data-urlencode 'q=会议'
# 下面的请求会写入，需先读取笔记并替换 ID 和版本号
curl -sS --unix-socket "$SOCKET" -X PATCH 'http://localhost/v1/notes/NOTE_ID' \
  -H 'Content-Type: application/json' \
  --data-binary '{"revision":"REVISION","append":"\n\n## 补充\n\n整理好的段落。\n"}'
```
