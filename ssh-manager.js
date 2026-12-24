import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Client } from 'ssh2';
import { CONFIG } from './config.js';

export function formatSshError(err) {
  const raw = String(err?.message || err || '未知连接错误');
  const code = err?.code || '';

  if (/Cannot parse privateKey|Unsupported key format|Encrypted private OpenSSH key|bad decrypt/i.test(raw)) {
    return '无法解析 SSH 私钥文件，请确认文件格式有效（PEM/OpenSSH）且私钥口令正确。';
  }
  if (/All configured authentication methods failed|Authentication/i.test(raw)) {
    return 'SSH 身份认证失败，请检查密码或私钥文件与用户名是否匹配。';
  }
  if (/Timed out while waiting for handshake|ETIMEDOUT|timeout/i.test(raw) || code === 'ETIMEDOUT') {
    return '连接服务器超时：可能是 UFW 22/tcp 限流（30 秒内尝试过多）、sshd 并发被公网扫描占满或跨境网络波动，请等待约 30 秒后重试。';
  }
  if (/Connection lost before handshake|before handshake|kex_exchange_identification/i.test(raw)) {
    return 'SSH 握手阶段连接被中断，若本机开启了虫洞/代理，请确认处于「规则模式」且目标 IP 已加入直连规则。';
  }
  if (/ECONNREFUSED/i.test(raw) || code === 'ECONNREFUSED') {
    return '服务器拒绝连接，请检查 IP 和 SSH 端口（默认 22）是否正确。';
  }
  if (/EHOSTUNREACH|ENETUNREACH|ENOTFOUND/i.test(raw)) {
    return '无法到达目标服务器，请检查网络连接和 IP 地址。';
  }
  if (/ECONNRESET|Socket closed|Not connected/i.test(raw)) {
    return 'SSH 连接已断开，请重试或重新登录。';
  }
  return `SSH 连接失败：${raw}`;
}

export class SshSessionClient {
  constructor({ host, port, username, password = '', privateKey = '', passphrase = '' }) {
    this.host = host;
    this.port = Number(port) || 22;
    this.username = username;
    this.authType = privateKey ? 'key' : 'password';
    this._password = password;
    this._privateKey = privateKey;
    this._passphrase = passphrase;
    this.client = null;
    this.connected = false;
    this.connectingPromise = null;
    this.hostFingerprint = null;
  }

  async connect() {
    if (this.connected && this.client) {
      return;
    }
    if (this.connectingPromise) {
      return this.connectingPromise;
    }

    this.connectingPromise = new Promise((resolve, reject) => {
      const client = new Client();
      let settled = false;

      const finishReject = (err) => {
        if (settled) return;
        settled = true;
        this.connected = false;
        this.connectingPromise = null;
        try {
          client.destroy();
        } catch {
          try {
            client.end();
          } catch {
            // ignore
          }
        }
        reject(err);
      };

      const finishResolve = () => {
        if (settled) return;
        settled = true;
        this.client = client;
        this.connected = true;
        this.connectingPromise = null;
        resolve();
      };

      client.on('ready', () => {
        finishResolve();
      });

      client.on('keyboard-interactive', (_name, _instructions, _lang, prompts, finish) => {
        const answers = Array.isArray(prompts)
          ? prompts.map(() => this._password)
          : [];
        finish(answers);
      });

      client.on('error', (err) => {
        if (!settled) {
          finishReject(err);
        } else {
          this.connected = false;
        }
      });

      client.on('close', () => {
        this.connected = false;
        if (this.client === client) {
          this.client = null;
        }
      });

      client.on('end', () => {
        this.connected = false;
      });

      try {
        const connectOpts = {
          host: this.host,
          port: this.port,
          username: this.username,
          readyTimeout: CONFIG.sshReadyTimeoutMs,
          keepaliveInterval: CONFIG.sshKeepaliveIntervalMs,
          keepaliveCountMax: 3,
          hostVerifier: (hashedKey) => {
            if (Buffer.isBuffer(hashedKey)) {
              const digest = crypto.createHash('sha256').update(hashedKey).digest('base64').replace(/=+$/, '');
              this.hostFingerprint = `SHA256:${digest}`;
            } else if (typeof hashedKey === 'string') {
              this.hostFingerprint = hashedKey;
            }
            return true;
          },
        };
        if (this._privateKey) {
          connectOpts.privateKey = this._privateKey;
          if (this._passphrase) {
            connectOpts.passphrase = this._passphrase;
          }
        }
        if (this._password) {
          connectOpts.password = this._password;
          connectOpts.tryKeyboard = true;
        }
        client.connect(connectOpts);
      } catch (err) {
        finishReject(err);
      }
    });

    return this.connectingPromise;
  }

  async exec(command, options = {}) {
    const timeoutMs = options.timeoutMs ?? CONFIG.commandTimeoutMs;
    const maxBytes = options.maxBytes ?? CONFIG.maxOutputBytes;
    const retryOnDrop = options.retryOnDrop ?? true;

    try {
      await this.connect();
      return await this._execOnce(command, timeoutMs, maxBytes);
    } catch (err) {
      const msg = String(err?.message || '');
      const isConnectionDrop =
        !this.connected || /Not connected|Channel open failure|Socket closed|ECONNRESET/i.test(msg);

      if (retryOnDrop && isConnectionDrop) {
        this.disconnect(false);
        await this.connect();
        return await this._execOnce(command, timeoutMs, maxBytes);
      }
      throw err;
    }
  }

  _execOnce(command, timeoutMs, maxBytes) {
    return new Promise((resolve, reject) => {
      if (!this.client || !this.connected) {
        reject(new Error('Not connected'));
        return;
      }

      const start = Date.now();
      let stdoutChunks = [];
      let stderrChunks = [];
      let stdoutLen = 0;
      let stderrLen = 0;
      let truncated = false;
      let finished = false;
      let streamRef = null;

      const timer = setTimeout(() => {
        if (finished) return;
        finished = true;
        try {
          streamRef?.close();
        } catch {
          // ignore
        }
        reject(new Error(`命令执行超时（>${Math.round(timeoutMs / 1000)}s）`));
      }, timeoutMs);

      this.client.exec(command, (err, stream) => {
        if (err) {
          clearTimeout(timer);
          if (!finished) {
            finished = true;
            reject(err);
          }
          return;
        }

        streamRef = stream;

        stream.on('data', (chunk) => {
          if (stdoutLen < maxBytes) {
            const slice = chunk.subarray(0, maxBytes - stdoutLen);
            stdoutChunks.push(slice);
            stdoutLen += slice.length;
            if (chunk.length > slice.length) truncated = true;
          } else {
            truncated = true;
          }
        });

        stream.stderr.on('data', (chunk) => {
          if (stderrLen < maxBytes) {
            const slice = chunk.subarray(0, maxBytes - stderrLen);
            stderrChunks.push(slice);
            stderrLen += slice.length;
            if (chunk.length > slice.length) truncated = true;
          } else {
            truncated = true;
          }
        });

        stream.on('close', (code) => {
          clearTimeout(timer);
          if (finished) return;
          finished = true;
          resolve({
            stdout: Buffer.concat(stdoutChunks).toString('utf8'),
            stderr: Buffer.concat(stderrChunks).toString('utf8'),
            code: typeof code === 'number' ? code : 0,
            truncated,
            durationMs: Date.now() - start,
          });
        });

        stream.on('error', (streamErr) => {
          clearTimeout(timer);
          if (finished) return;
          finished = true;
          reject(streamErr);
        });
      });
    });
  }

  async _withSftp(fn, retryOnDrop = true) {
    const runOnce = async () => {
      await this.connect();
      const sftp = await new Promise((resolve, reject) => {
        if (!this.client || !this.connected) {
          reject(new Error('Not connected'));
          return;
        }
        this.client.sftp((err, handle) => {
          if (err) reject(err);
          else resolve(handle);
        });
      });
      try {
        return await fn(sftp);
      } finally {
        try {
          sftp.end();
        } catch {
          // ignore
        }
      }
    };

    try {
      return await runOnce();
    } catch (err) {
      const msg = String(err?.message || '');
      const isConnectionDrop =
        !this.connected || /Not connected|Channel open failure|Socket closed|ECONNRESET/i.test(msg);
      if (retryOnDrop && isConnectionDrop) {
        this.disconnect(false);
        return await runOnce();
      }
      throw err;
    }
  }

  async listRemoteDir(requestedPath = '.') {
    const target = String(requestedPath || '.').trim() || '.';
    return this._withSftp(async (sftp) => {
      const resolvedPath = await new Promise((resolve, reject) => {
        sftp.realpath(target, (err, absPath) => {
          if (err) reject(err);
          else resolve(absPath);
        });
      });

      const list = await new Promise((resolve, reject) => {
        sftp.readdir(resolvedPath, (err, items) => {
          if (err) reject(err);
          else resolve(items || []);
        });
      });

      const entries = list
        .filter((item) => item && item.filename && item.filename !== '.' && item.filename !== '..')
        .map((item) => {
          const attrs = item.attrs || {};
          const mode = Number(attrs.mode) || 0;
          const isDir = (mode & 0o170000) === 0o040000 || (typeof item.longname === 'string' && item.longname.startsWith('d'));
          const fullPath = path.posix.join(resolvedPath, item.filename);
          return {
            name: item.filename,
            path: fullPath,
            isDir,
            size: Number(attrs.size) || 0,
            mtime: attrs.mtime ? Number(attrs.mtime) * 1000 : 0,
          };
        })
        .sort((a, b) => {
          if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
          return a.name.localeCompare(b.name, 'zh-CN');
        });

      const parent = resolvedPath === '/' ? null : path.posix.dirname(resolvedPath);
      return { path: resolvedPath, parent, entries };
    });
  }

  async uploadLocalFile(localPath, remotePath) {
    const stat = await fs.stat(localPath);
    if (!stat.isFile()) {
      throw new Error('所选本地路径不是文件');
    }
    const startedAt = Date.now();
    return this._withSftp(async (sftp) => {
      await new Promise((resolve, reject) => {
        sftp.fastPut(localPath, remotePath, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
      return {
        localPath,
        remotePath,
        bytes: stat.size,
        durationMs: Math.max(1, Date.now() - startedAt),
      };
    });
  }

  disconnect(clearSecret = true) {
    this.connected = false;
    this.connectingPromise = null;
    if (this.client) {
      try {
        this.client.end();
      } catch {
        // ignore
      }
      this.client = null;
    }
    if (clearSecret) {
      this._password = '';
      this._privateKey = '';
      this._passphrase = '';
    }
  }
}
