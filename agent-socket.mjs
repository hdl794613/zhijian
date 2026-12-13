import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import { createConnection } from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';

// Only a small, versioned document API is exposed. No web assets, model or settings routes.
const routes = [
  ['GET', /^\/(?:folders|notes|trash)$/],
  ['GET', /^\/(?:folders|notes)\/[a-f0-9-]{36}$/i],
  ['POST', /^\/(?:folders|notes)$/],
  ['PATCH', /^\/(?:folders|notes)\/[a-f0-9-]{36}$/i],
  ['DELETE', /^\/notes\/[a-f0-9-]{36}$/i],
  ['POST', /^\/trash\/[a-f0-9-]{36}\/restore$/i],
  ['GET', /^\/notes\/[a-f0-9-]{36}\/assets\/[a-f0-9-]{36}\.(?:png|jpg|gif|webp|avif)$/i],
  ['POST', /^\/notes\/[a-f0-9-]{36}\/assets$/i],
];

async function clearStoppedSocket(file) {
  const info = await fs.lstat(file).catch(error => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!info) return;
  if (!info.isSocket() || info.uid !== process.getuid()) throw new Error('连接路径已被占用');
  const probe = createConnection(file);
  try {
    await once(probe, 'connect');
    throw new Error('已有一个纸间窗口提供本地接口');
  } catch (error) {
    if (error.code !== 'ECONNREFUSED') throw error;
    await fs.unlink(file);
  } finally { probe.destroy(); }
}

export async function startAgentSocket(file, handle, json, ready) {
  const dir = path.dirname(file);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const info = await fs.lstat(dir);
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o077)) {
    throw new Error('Agent 接口需要当前用户独享的目录');
  }
  if (Buffer.byteLength(file) > 103) throw new Error('本地连接路径过长');
  await clearStoppedSocket(file);
  const accessFile = path.join(dir, 'access');
  const modes = ['off','read','write'];
  let access = await fs.readFile(accessFile, 'utf8').then(value => value.trim(), error => {
    if (error.code === 'ENOENT') return 'off';
    throw error;
  });
  if (!modes.includes(access)) access = 'off';
  const service = createServer((req, res) => {
    const pathname = req.url.split('?')[0];
    if (req.headers.origin || !pathname.startsWith('/v1/')) return json(res, 403, { error: 'Local clients only' });
    const resource = pathname.slice(3);
    if (req.method === 'GET' && resource === '/health') return json(res, 200, { service: 'zhijian', version: 1, uiReady: ready(), access });
    if (access === 'off' || (access === 'read' && req.method !== 'GET')) {
      return json(res, 403, { error: access === 'off' ? '本地 Agent 访问已关闭' : '本地 Agent 当前只读' });
    }
    if (!routes.some(([method, pattern]) => method === req.method && pattern.test(resource))) {
      return json(res, 404, { error: 'Unknown operation' });
    }
    req.agentClient = true;
    req.url = '/api' + req.url.slice(3);
    handle(req, res);
  });
  service.getAccess = () => access;
  service.setAccess = async mode => {
    if (!modes.includes(mode)) throw Object.assign(new Error('访问设置无效'), { status: 400 });
    const tmp = accessFile + '.' + randomUUID();
    try {
      await fs.writeFile(tmp, mode, { flag: 'wx', mode: 0o600 });
      await fs.rename(tmp, accessFile);
      access = mode;
    } finally { await fs.rm(tmp, { force: true }).catch(() => {}); }
    return { access };
  };
  service.listen(file);
  await once(service, 'listening');
  await fs.chmod(file, 0o600);
  return service;
}
