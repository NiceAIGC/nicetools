import { useCallback, useEffect, useState } from "react";
import {
  addToast,
  Button,
  Card,
  CardBody,
  Chip,
  Input,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableColumn,
  TableHeader,
  TableRow,
} from "@heroui/react";

import { json, toolApi } from "../../api/client";

// 与 tools-impl/cloud-notes/api.ts 同构；管理后台不能引用 tools-impl（懒加载隔离）。
const TOOL = "cloud-notes";

interface NoteConfig {
  max_notes: number;
  note_bytes: number;
  user_bytes: number;
  max_ttl_days: number;
  unlock_minutes: number;
  max_share_ttl_days: number;
  share_default_ttl_days: number;
  max_share_reads: number;
  share_default_reads: number;
  cleanup_minutes: number;
  password_min: number;
}

type ConfigKey = keyof NoteConfig;

interface ShareInfo {
  exists: boolean;
  active: boolean;
  exhausted: boolean;
  expired: boolean;
  expires_at: string | null;
  max_reads: number;
  read_count: number;
  created_at: string | null;
}

interface CloudNotesStats {
  totals: {
    notes: number;
    bytes: number;
    locked: number;
    owners: number;
    active_shares: number;
    exhausted_shares: number;
    expired_shares: number;
    share_reads: number;
    expired_pending: number;
  };
  users: {
    user_id: number;
    username: string;
    display_name: string;
    notes: number;
    bytes: number;
    locked: number;
    active_shares: number;
    share_reads: number;
  }[];
  recent: {
    id: number;
    user_id: number;
    username: string;
    size: number;
    locked: boolean;
    pinned: boolean;
    version: number;
    expires_at: string | null;
    expired: boolean;
    share: ShareInfo | null;
    created_at: string;
    updated_at: string;
  }[];
  now: string;
}

const fields: { key: ConfigKey; label: string; hint: string; min: number; max: number }[] = [
  { key: "max_notes", label: "每用户便签数量上限", hint: "1–10000，默认 200", min: 1, max: 10000 },
  { key: "note_bytes", label: "单条便签正文上限（字节）", hint: "1024–1048576，默认 262144（256 KiB）", min: 1024, max: 1048576 },
  { key: "user_bytes", label: "每用户总空间上限（字节）", hint: "不小于单条上限，最大 1073741824（1 GiB），默认 16777216", min: 1024, max: 1073741824 },
  { key: "max_ttl_days", label: "便签最长有效期（天）", hint: "1–3650，默认 365", min: 1, max: 3650 },
  { key: "unlock_minutes", label: "便签解锁有效期（分钟）", hint: "1–120，默认 15", min: 1, max: 120 },
  { key: "max_share_ttl_days", label: "分享最长有效期（天）", hint: "1–365，默认 30", min: 1, max: 365 },
  { key: "share_default_ttl_days", label: "分享默认有效期（天）", hint: "不超过分享最长有效期，默认 7", min: 1, max: 365 },
  { key: "max_share_reads", label: "单条分享最大阅读次数", hint: "1–100000，默认 1000", min: 1, max: 100000 },
  { key: "share_default_reads", label: "分享默认阅读次数", hint: "0 表示不限，默认 0", min: 0, max: 100000 },
  { key: "cleanup_minutes", label: "过期清理间隔（分钟）", hint: "1–1440，默认 5；到期瞬间即不可访问，物理删除按此间隔执行", min: 1, max: 1440 },
  { key: "password_min", label: "密码最小长度", hint: "4–32，默认 6（便签密码与分享提取密码共用；随机分享密码默认 6 位，最小长度更大时自动按该长度生成）", min: 4, max: 32 },
];

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / 1024 / 1024).toFixed(2)} MiB`;
}

function formatTime(value: string | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}

function shareLabel(share: ShareInfo | null): string {
  if (!share) return "无";
  const reads = share.max_reads > 0 ? `${share.read_count}/${share.max_reads} 次` : `${share.read_count} 次（不限）`;
  if (share.active) return `有效 · ${reads}`;
  if (share.exhausted) return `已用尽 · ${reads}`;
  if (share.expired) return `已过期 · ${reads}`;
  return `已失效 · ${reads}`;
}

const getConfig = () => toolApi<NoteConfig>(TOOL, "/admin/config");
const saveConfig = (config: NoteConfig) => toolApi<NoteConfig>(TOOL, "/admin/config", json("PUT", config));
const getStats = () => toolApi<CloudNotesStats>(TOOL, "/admin/stats");

export default function CloudNotesAdmin() {
  const [draft, setDraft] = useState<Record<ConfigKey, string> | null>(null);
  const [stats, setStats] = useState<CloudNotesStats | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const applyConfig = (config: NoteConfig) => {
    const next = {} as Record<ConfigKey, string>;
    for (const field of fields) next[field.key] = String(config[field.key]);
    setDraft(next);
  };

  const loadAll = useCallback(async () => {
    setRefreshing(true);
    try {
      const [config, nextStats] = await Promise.all([getConfig(), getStats()]);
      applyConfig(config);
      setStats(nextStats);
      setError("");
    } catch (e) {
      const message = e instanceof Error ? e.message : "加载云便签配置失败";
      setError(message);
      addToast({ title: message, color: "danger" });
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function refreshStats() {
    setRefreshing(true);
    try {
      setStats(await getStats());
      setError("");
    } catch (e) {
      addToast({ title: e instanceof Error ? e.message : "刷新统计失败", color: "danger" });
    } finally {
      setRefreshing(false);
    }
  }

  async function save() {
    if (!draft) return;
    const payload = {} as NoteConfig;
    for (const field of fields) {
      const raw = draft[field.key].trim();
      const value = Number(raw);
      if (!raw || !Number.isInteger(value)) {
        setError(`${field.label}须为整数`);
        addToast({ title: `${field.label}须为整数`, color: "danger" });
        return;
      }
      payload[field.key] = value;
    }
    setSaving(true);
    setError("");
    try {
      const saved = await saveConfig(payload);
      applyConfig(saved);
      addToast({ title: "云便签配置已保存并立即生效", color: "success" });
    } catch (e) {
      const message = e instanceof Error ? e.message : "保存配置失败";
      setError(message);
      addToast({ title: message, color: "danger" });
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return <div className="flex justify-center py-16"><Spinner /></div>;
  }

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {error && <p role="alert" className="rounded-large bg-danger-50 p-3 text-sm text-danger">{error}</p>}

      <Card shadow="none" className="border border-default-200">
        <CardBody className="gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-sm font-semibold">云便签参数</p>
              <p className="mt-1 text-xs text-default-400">
                保存后立即对新的请求生效；已存在的便签密钥、正文与过期时间不会被改动。达到上限或密钥异常时接口返回错误并记录日志。
              </p>
            </div>
            <Button size="sm" color="primary" isLoading={saving} isDisabled={!draft} onPress={() => void save()}>
              保存配置
            </Button>
          </div>
          {draft && (
            <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {fields.map((field) => (
                <Input
                  key={field.key}
                  aria-label={field.label}
                  label={field.label}
                  type="number"
                  min={field.min}
                  max={field.max}
                  size="sm"
                  variant="bordered"
                  value={draft[field.key]}
                  description={field.hint}
                  onValueChange={(value) => setDraft((prev) => (prev ? { ...prev, [field.key]: value } : prev))}
                  isDisabled={saving}
                />
              ))}
            </div>
          )}
        </CardBody>
      </Card>

      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold">云便签数据概览</p>
          <p className="mt-1 text-xs text-default-400">
            只展示统计与元数据（不含标题、正文、密码哈希或分享令牌）；最近更新最多 50 条。
          </p>
        </div>
        <Button size="sm" variant="flat" isLoading={refreshing} onPress={() => void refreshStats()}>刷新统计</Button>
      </div>

      {stats && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              ["便签总数", `${stats.totals.notes}`],
              ["占用空间", formatBytes(stats.totals.bytes)],
              ["便签所有者", `${stats.totals.owners}`],
              ["锁定便签", `${stats.totals.locked}`],
              ["有效分享", `${stats.totals.active_shares}`],
              ["累计分享阅读", `${stats.totals.share_reads}`],
              ["已用尽分享", `${stats.totals.exhausted_shares}`],
              ["已过期分享", `${stats.totals.expired_shares}`],
            ].map(([label, value]) => (
              <Card key={label} shadow="none" className="border border-default-200">
                <CardBody className="gap-1 p-3">
                  <p className="text-xs text-default-500">{label}</p>
                  <p className="text-lg font-semibold">{value}</p>
                </CardBody>
              </Card>
            ))}
          </div>
          {stats.totals.expired_pending > 0 && (
            <p className="text-xs text-warning">
              当前有 {stats.totals.expired_pending} 条便签已过期但尚未被清理任务物理删除；它们已不可访问，也不计入配额。
            </p>
          )}

          <Card shadow="none" className="border border-default-200">
            <CardBody className="gap-2">
              <p className="text-sm font-semibold">按用户统计</p>
              <div className="overflow-x-auto">
                <Table aria-label="云便签用户统计" removeWrapper>
                  <TableHeader>
                    <TableColumn>用户</TableColumn>
                    <TableColumn>便签数</TableColumn>
                    <TableColumn>占用空间</TableColumn>
                    <TableColumn>锁定便签</TableColumn>
                    <TableColumn>有效分享</TableColumn>
                    <TableColumn>累计阅读</TableColumn>
                  </TableHeader>
                  <TableBody emptyContent="暂无便签数据">
                    {stats.users.map((user) => (
                      <TableRow key={user.user_id}>
                        <TableCell>
                          <span className="font-medium">{user.display_name || user.username}</span>
                          <span className="ml-2 text-xs text-default-400">{user.username}</span>
                        </TableCell>
                        <TableCell>{user.notes}</TableCell>
                        <TableCell>{formatBytes(user.bytes)}</TableCell>
                        <TableCell>{user.locked}</TableCell>
                        <TableCell>{user.active_shares}</TableCell>
                        <TableCell>{user.share_reads}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardBody>
          </Card>

          <Card shadow="none" className="border border-default-200">
            <CardBody className="gap-2">
              <p className="text-sm font-semibold">最近更新的便签</p>
              <div className="overflow-x-auto">
                <Table aria-label="最近云便签" removeWrapper>
                  <TableHeader>
                    <TableColumn>ID</TableColumn>
                    <TableColumn>用户</TableColumn>
                    <TableColumn>大小</TableColumn>
                    <TableColumn>状态</TableColumn>
                    <TableColumn>过期时间</TableColumn>
                    <TableColumn>分享状态</TableColumn>
                    <TableColumn>更新时间</TableColumn>
                  </TableHeader>
                  <TableBody emptyContent="暂无便签">
                    {stats.recent.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell><span className="font-mono text-xs">{item.id}</span></TableCell>
                        <TableCell>{item.username}</TableCell>
                        <TableCell>{formatBytes(item.size)}</TableCell>
                        <TableCell>
                          <div className="flex flex-wrap gap-1">
                            {item.expired && <Chip size="sm" color="danger" variant="flat">已过期</Chip>}
                            {item.locked && <Chip size="sm" color="warning" variant="flat">已锁定</Chip>}
                            {item.pinned && <Chip size="sm" variant="bordered">置顶</Chip>}
                            {!item.expired && !item.locked && !item.pinned && <span className="text-xs text-default-400">普通</span>}
                          </div>
                        </TableCell>
                        <TableCell>{formatTime(item.expires_at)}</TableCell>
                        <TableCell>{shareLabel(item.share)}</TableCell>
                        <TableCell>{formatTime(item.updated_at)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </CardBody>
          </Card>
        </>
      )}
    </div>
  );
}
