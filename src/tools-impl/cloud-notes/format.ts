export function formatTime(value: string | null | undefined): string {
  if (!value) return "永久";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未知时间";
  return date.toLocaleString();
}

function pad2(value: number): string {
  return String(value).padStart(2, "0");
}

/** 未填写标题时以本地创建时间作为展示标题。 */
export function formatTitleTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "未命名便签";
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())} ${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function noteTitle(title: string | null | undefined, createdAt: string): string {
  const trimmed = title?.trim();
  return trimmed ? trimmed : formatTitleTime(createdAt);
}

const shareAlphabet = "0123456789abcdefghijklmnopqrstuvwxyz";

/** 默认提取密码：6 位数字 + 小写字母随机。 */
export function randomSharePassword(length = 6): string {
  const size = Math.max(6, length);
  const values = new Uint32Array(size);
  window.crypto.getRandomValues(values);
  return Array.from(values, (value) => shareAlphabet[value % shareAlphabet.length]).join("");
}

export function shareCopyText(link: string, password: string): string {
  return [
    "云便签分享",
    `链接：${link}`,
    `提取密码：${password}`,
    "使用方式：打开链接，输入提取密码即可查看内容。",
  ].join("\n");
}

export function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(value < 10240 ? 1 : 0)} KiB`;
  return `${(value / 1024 / 1024).toFixed(2)} MiB`;
}

/** 剩余时间的人类可读形式；已过期返回“已过期”。 */
export function remaining(value: string | null | undefined, now = Date.now()): string {
  if (!value) return "永久有效";
  const diff = new Date(value).getTime() - now;
  if (!Number.isFinite(diff)) return "";
  if (diff <= 0) return "已过期";
  const minutes = Math.floor(diff / 60000);
  if (minutes < 1) return "不足 1 分钟";
  if (minutes < 60) return `${minutes} 分钟后过期`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时后过期`;
  return `${Math.floor(hours / 24)} 天后过期`;
}

/** Date → <input type="datetime-local"> 值（本地时区，精确到分钟）。 */
export function toLocalInput(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function fromLocalInput(value: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function localInputFromISO(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : toLocalInput(date);
}
