# Zhijian local agent API · v1

[简体中文](local-agent.md) · [English README](../README.en.md)

Start Zhijian and keep it open. The agent API uses HTTP over a Unix domain socket on the same Mac. No provider key or account is needed to use it.

```bash
SOCKET="$HOME/Library/Application Support/Zhijian/Agent/notes.sock"
curl -sS --unix-socket "$SOCKET" http://localhost/v1/health
```

A fresh install reports `{"service":"zhijian","version":1,"uiReady":true,"access":"off"}` after the editor first loads. Click **本地 Agent** in the lower-right corner to change access. Settings persist across launches.

| Setting | Access | Allowed requests |
| --- | --- | --- |
| 关闭 | `off` | Health check only |
| 只读 | `read` | GET requests |
| 读写 | `write` | Reads, direct writes, soft deletion and restoration |

The socket directory is owner-only (0700) and the socket is 0600. Any process that can access the socket as that user has the selected permissions. There is no per-client password. Keep the socket local. It exposes no AI session, Keychain, settings or arbitrary file routes. The toggle does not change filesystem permissions.

## Command-line client

From the project root you can run `node scripts/zhijian.mjs help` or use the runtime bundled in the app.

```bash
RES="$PWD/dist/纸间.app/Contents/Resources"
zhijian_notes() { "$RES/runtime/node" "$RES/app/zhijian.mjs" "$@"; }
zhijian_notes health
zhijian_notes folders
zhijian_notes notes 'harbor'
zhijian_notes read 'NOTE_ID'
```

Substitute the returned IDs and revision below. These commands change the local library. Supply Markdown over standard input. The CLI rejects empty input.

```bash
printf '\n\n## Follow-up\n\nReturn at sunrise.\n' | zhijian_notes append 'NOTE_ID' 'REVISION'
zhijian_notes create 'FOLDER_ID' 'Field notes' < ./draft.md
```

## HTTP requests

The base URL is `http://localhost/v1` with the socket above. Use UTF-8 JSON objects and `Content-Type: application/json` for requests with bodies.

| Method | Path | Input or response |
| --- | --- | --- |
| GET | `/health` | Service, version, first workspace load and access mode |
| GET | `/folders` | `folders` array with IDs, names and summaries |
| GET | `/folders/{id}` | Folder details and summary status |
| POST | `/folders` | Create a folder with `name` |
| PATCH | `/folders/{id}` | Rename a folder with `name` |
| GET | `/notes` | `notes` array with excerpts and revisions. Optional `q` searches titles and bodies. `folderId` narrows the scope |
| GET | `/notes/{id}` | Full `markdown`, `revision`, title, folder ID, layout, pin state and summary metadata |
| POST | `/notes` | Create with `folderId` and optional `title`, `markdown` and `layout` |
| PATCH | `/notes/{id}` | Required `revision` plus at least one of `title`, `folderId`, `pinned`, `layout`, `append` or `markdown` |
| POST | `/notes/{id}/assets` | Send `name` and a base64 image `dataUrl`. PNG, JPEG, GIF, WebP and AVIF up to 15 MB each |
| GET | `/notes/{id}/assets/{filename}` | Attachment bytes |
| DELETE | `/notes/{id}` | Send the revision in the `If-Match` header. Returns a trash `entry` |
| GET | `/trash` | `entries` array, including entry IDs and original IDs |
| POST | `/trash/{entryId}/restore` | No body required. Restore the parent folder first if it was deleted |

```bash
curl -sS --unix-socket "$SOCKET" -G 'http://localhost/v1/notes' --data-urlencode 'q=harbor'
curl -sS --unix-socket "$SOCKET" -X PATCH 'http://localhost/v1/notes/NOTE_ID' \
  -H 'Content-Type: application/json' \
  --data-binary '{"revision":"REVISION","append":"\n\nA new paragraph.\n"}'
```

## Preserve the author's work

- Read the note and verify its ID before editing. Titles can repeat. `append` adds your exact text including line breaks. `markdown` replaces the full body. Pick one per request. For a partial rewrite, check that the target is unique and preserve all untouched material.
- HTTP 428 means a revision is missing. On 409, read again and reconcile changes. Never retry an old replacement with a new revision without checking. After a timeout, inspect the note before retrying. Concurrent editor changes may be saved to a separate local copy.
- An uploaded image is not automatically inserted. Reference the returned `relativePath` in Markdown, for example `![Pier](assets/FILENAME.png){width=60%}`. Keep the delimiters of existing card, group and table-source blocks intact.
- When `summaryStale` is true, consult the body for current facts. API calls do not run a model or regenerate summaries. Use the app's manual summary action when needed.
