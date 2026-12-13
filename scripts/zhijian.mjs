#!/usr/bin/env node
// Dependency-free local client. Read mutations from stdin to keep note bodies out of shell history.
import { request } from 'node:http';
import { homedir } from 'node:os';
import path from 'node:path';
import { text } from 'node:stream/consumers';

const socketPath = process.env.ZHIJIAN_SOCKET || path.join(homedir(),'Library/Application Support/Zhijian/Agent/notes.sock');
const help = `纸间 · 本地 Agent
  health                         检查服务及访问权限
  folders                        列出文件夹和摘要
  folder ID                      读取文件夹摘要
  notes [关键词] [文件夹ID]       搜索标题与正文，省略关键词返回全部
  read 笔记ID                    读取正文、摘要与 revision
  new-folder 名称                创建文件夹
  create 文件夹ID 标题            从标准输入读取新笔记正文
  append 笔记ID revision          从标准输入追加 Markdown
  replace 笔记ID revision         从标准输入替换全文
  move 笔记ID revision 文件夹ID   移动笔记
  rename 笔记ID revision 标题     修改标题
  trash                          查看最近删除
  delete 笔记ID revision          移到最近删除
  restore 回收项ID               恢复至原位置
`;

function id(value) {
  if (!/^[a-f0-9-]{36}$/i.test(value || '')) throw new Error('请提供有效的 ID');
  return value;
}
function revision(value) {
  if (!/^[a-f0-9]{64}$/.test(value || '')) throw new Error('请先读取笔记并提供 revision');
  return value;
}
async function input() {
  if (process.stdin.isTTY) throw new Error('请通过管道或 < 文件名 传入 Markdown');
  const markdown = await text(process.stdin);
  if (!markdown.trim()) throw new Error('正文为空，已取消写入');
  return markdown;
}
function call(method, resource, body, headers = {}) {
  return new Promise((resolve,reject) => {
    const req = request({socketPath, method, path:'/v1/'+resource, headers:{'Content-Type':'application/json',...headers}}, res => {
      const chunks = [];
      res.on('error',reject);
      res.on('data', chunk => chunks.push(chunk));
      res.on('end',()=>{
        const value = Buffer.concat(chunks).toString();
        if (res.statusCode >= 400) reject(new Error(`HTTP ${res.statusCode} ${value}`));
        else resolve(value);
      });
    });
    req.setTimeout(15000, () => req.destroy(new Error('本地接口响应超时')));
    req.on('error',reject);
    req.end(body && JSON.stringify(body));
  });
}

async function main([op,a,b,c,...extra]) {
  const n = {health:[0],folders:[0],folder:[1],notes:[0,1,2],read:[1],'new-folder':[1],
    create:[2],append:[2],replace:[2],move:[3],rename:[3],trash:[0],delete:[2],restore:[1]};
  if (!op || op === 'help' || op === '--help') return help;
  if (!Object.hasOwn(n,op) || !n[op].includes([a,b,c,...extra].filter(x => x !== undefined).length)) throw new Error(help);
  if (['health','folders','trash'].includes(op)) return call('GET',op);
  if (op === 'notes') {
    const query = new URLSearchParams();
    if (a) query.set('q',a);
    if (b) query.set('folderId',id(b));
    return call('GET','notes?'+query.toString());
  }
  if (op === 'new-folder') return call('POST','folders',{name:a});
  if (op === 'folder') return call('GET','folders/'+id(a));
  if (op === 'restore') return call('POST','trash/'+id(a)+'/restore');
  if (op === 'create') return call('POST','notes',{folderId:id(a),title:b,markdown:await input()});
  const resource = 'notes/'+id(a);
  if (op === 'read') return call('GET',resource);
  if (op === 'delete') return call('DELETE',resource,null,{'If-Match':revision(b)});
  const patch = {revision:revision(b)};
  if (op === 'append') patch.append = await input();
  if (op === 'replace') patch.markdown = await input();
  if (op === 'rename') patch.title = c;
  if (op === 'move') patch.folderId = id(c);
  return call('PATCH',resource,patch);
}

try { console.log(await main(process.argv.slice(2))); }
catch (error) {
  console.error(['ENOENT','ECONNREFUSED'].includes(error.code) ? '未连接到纸间，请先打开 Mac 应用。' : error.message);
  process.exitCode = 1;
}
