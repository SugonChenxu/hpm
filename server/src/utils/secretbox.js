/**
 * secretbox — 本地对称加密（AES-256-GCM）
 *
 * 用途：把 PLM 自动登录用的账号密码加密后存进 SQLite，
 *      避免明文躺在数据库文件里。
 *
 * 密钥：data/.secrets/plm.key（首次启动自动生成，权限 600）
 * 注意：这是「本机文件级」保护 —— 能读到数据库文件的人通常也能读到密钥文件。
 *      真正的机密应交给系统凭据库（Windows DPAPI）或密钥服务。
 */

import crypto from "crypto";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const KEY_DIR = path.resolve(__dirname, "../../data/.secrets");
const KEY_FILE = path.join(KEY_DIR, "plm.key");

let _key = null;

function loadKey() {
  if (_key) return _key;
  try {
    fs.mkdirSync(KEY_DIR, { recursive: true });
    if (fs.existsSync(KEY_FILE)) {
      const hex = fs.readFileSync(KEY_FILE, "utf8").trim();
      if (/^[0-9a-f]{64}$/i.test(hex)) {
        _key = Buffer.from(hex, "hex");
        return _key;
      }
    }
    const key = crypto.randomBytes(32);
    fs.writeFileSync(KEY_FILE, key.toString("hex"), { mode: 0o600 });
    try {
      fs.chmodSync(KEY_FILE, 0o600);
    } catch {
      /* Windows 上 chmod 基本无效，忽略 */
    }
    _key = key;
    return _key;
  } catch (e) {
    throw new Error("无法初始化加密密钥：" + e.message);
  }
}

/** 加密 → base64(iv|tag|cipher) */
export function seal(plain) {
  const text = String(plain ?? "");
  if (!text) return "";
  const key = loadKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const enc = Buffer.concat([cipher.update(text, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([iv, tag, enc]).toString("base64");
}

/** 解密；失败返回空串（密钥换过 / 数据损坏时不至于整页崩掉） */
export function open(payload) {
  const s = String(payload || "");
  if (!s) return "";
  try {
    const raw = Buffer.from(s, "base64");
    const iv = raw.subarray(0, 12);
    const tag = raw.subarray(12, 28);
    const data = raw.subarray(28);
    const decipher = crypto.createDecipheriv("aes-256-gcm", loadKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(data), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}
