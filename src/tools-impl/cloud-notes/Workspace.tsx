import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  addToast,
  Button,
  Card,
  CardBody,
  Chip,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Spinner,
  Textarea,
} from "@heroui/react";

import { ApiError } from "../../api/client";
import { LockIcon } from "../../components/icons";
import { copyText } from "../../utils/copyText";
import {
  createNote,
  deleteNote,
  getNote,
  listNotes,
  putShare,
  removeLock,
  removeShare,
  revokeUnlock,
  setLock,
  updateNote,
  type NoteDetail,
  type NoteSummary,
  type Policy,
  type ShareInfo,
  type UnlockInfo,
} from "./api";
import UnlockModal, { type UnlockTarget } from "./dialogs";
import {
  formatBytes,
  formatTime,
  fromLocalInput,
  localInputFromISO,
  noteTitle,
  randomSharePassword,
  remaining,
  shareCopyText,
  toLocalInput,
} from "./format";

interface Draft {
  id: number | null;
  title: string;
  content: string;
  pinned: boolean;
  expiresAt: string | null;
  createdAt: string;
  version: number;
  locked: boolean;
  share: ShareInfo | null;
}

interface Baseline {
  title: string;
  content: string;
  pinned: boolean;
  expiresAt: string | null;
}

const emptyDraft = (): Draft => ({
  id: null, title: "", content: "", pinned: false, expiresAt: null,
  createdAt: new Date().toISOString(), version: 0, locked: false, share: null,
});

const toDraft = (detail: NoteDetail): Draft => ({
  id: detail.id, title: detail.title ?? "", content: detail.content, pinned: detail.pinned,
  expiresAt: detail.expires_at, createdAt: detail.created_at, version: detail.version,
  locked: detail.locked, share: detail.share,
});

function shareLinkOf(share: ShareInfo | null | undefined): string {
  if (!share?.active || !share.token) return "";
  return `${window.location.origin}/tools/cloud-notes#share=${share.token}`;
}

function summaryTitle(item: NoteSummary | null | undefined): string {
  if (!item) return "已锁定便签";
  return item.locked ? "已锁定便签" : noteTitle(item.title, item.created_at);
}

const toBaseline = (draft: Draft): Baseline => ({
  title: draft.title, content: draft.content, pinned: draft.pinned, expiresAt: draft.expiresAt,
});

const USAGE_INIT = { used_notes: 0, max_notes: 0, used_bytes: 0, max_bytes: 0, note_bytes: 0 };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : "操作失败，请稍后重试";
}

function isStatus(error: unknown, status: number): error is ApiError {
  return error instanceof ApiError && error.status === status;
}

export default function Workspace() {
  const [list, setList] = useState<NoteSummary[]>([]);
  const [usage, setUsage] = useState(USAGE_INIT);
  const [policy, setPolicy] = useState<Policy | null>(null);
  const [listLoading, setListLoading] = useState(true);
  const [listError, setListError] = useState("");
  const [query, setQuery] = useState("");

  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [baseline, setBaseline] = useState<Baseline | null>(null);
  const [lockedTarget, setLockedTarget] = useState<UnlockTarget | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [editorError, setEditorError] = useState("");
  const [saving, setSaving] = useState(false);
  const [unlockTarget, setUnlockTarget] = useState<UnlockTarget | null>(null);
  const tokens = useRef<Map<number, string>>(new Map());
  const detailSeq = useRef(0);

  const [lockOpen, setLockOpen] = useState(false);
  const [lockPassword, setLockPassword] = useState("");
  const [lockConfirm, setLockConfirm] = useState("");
  const [lockBusy, setLockBusy] = useState(false);
  const [lockError, setLockError] = useState("");

  const [expiryOpen, setExpiryOpen] = useState(false);
  const [expiryValue, setExpiryValue] = useState("");
  const [expiryError, setExpiryError] = useState("");

  const [shareOpen, setShareOpen] = useState(false);
  const [sharePassword, setSharePassword] = useState("");
  const [shareExpiry, setShareExpiry] = useState("");
  const [shareMaxReads, setShareMaxReads] = useState("0");
  const [shareBusy, setShareBusy] = useState(false);
  const [shareError, setShareError] = useState("");
  const [shareEditPassword, setShareEditPassword] = useState(false);

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState("");

  const [conflictOpen, setConflictOpen] = useState(false);
  const [conflictBusy, setConflictBusy] = useState(false);

  const [, setTick] = useState(0);

  const refreshList = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await listNotes(signal);
      setList(data.items);
      setUsage({
        used_notes: data.used_notes, max_notes: data.max_notes, used_bytes: data.used_bytes,
        max_bytes: data.max_bytes, note_bytes: data.note_bytes,
      });
      setPolicy(data.policy);
      setListError("");
    } catch (e) {
      if (signal?.aborted) return;
      if (e instanceof DOMException && e.name === "AbortError") return;
      setListError(messageOf(e));
    }
  }, []);

  useEffect(() => {
    const ac = new AbortController();
    setListLoading(true);
    void refreshList(ac.signal).finally(() => { if (!ac.signal.aborted) setListLoading(false); });
    const onFocus = () => { if (!document.hidden) void refreshList(); };
    const onVisible = () => { if (!document.hidden) void refreshList(); };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      ac.abort();
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [refreshList]);

  useEffect(() => {
    const timer = window.setInterval(() => setTick((v) => v + 1), 60000);
    return () => window.clearInterval(timer);
  }, []);

  const dirty = useMemo(() => {
    if (!draft) return false;
    if (draft.id === null) return draft.title !== "" || draft.content !== "" || draft.pinned || draft.expiresAt !== null;
    const b = baseline;
    return !b || b.title !== draft.title || b.content !== draft.content || b.pinned !== draft.pinned || b.expiresAt !== draft.expiresAt;
  }, [draft, baseline]);

  useEffect(() => {
    if (!dirty) return;
    const handler = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", handler);
    return () => window.removeEventListener("beforeunload", handler);
  }, [dirty]);

  const byteLength = useMemo(() => (draft ? new TextEncoder().encode(draft.content).length : 0), [draft?.content]);
  const overLimit = draft !== null && usage.note_bytes > 0 && byteLength > usage.note_bytes;

  function patchDraft(patch: Partial<Draft>) {
    setDraft((prev) => (prev ? { ...prev, ...patch } : prev));
  }

  function applyDetail(detail: NoteDetail, token?: string) {
    const next = toDraft(detail);
    if (!detail.locked) tokens.current.delete(detail.id);
    else if (detail.unlock?.token) tokens.current.set(detail.id, detail.unlock.token);
    else if (token) tokens.current.set(detail.id, token);
    setSelectedId(detail.id);
    setDraft(next);
    setBaseline(toBaseline(next));
    setLockedTarget(null);
    setDetailLoading(false);
    setEditorError("");
  }

  async function loadDetail(id: number, token?: string): Promise<boolean> {
    const seq = ++detailSeq.current;
    setDetailLoading(true);
    setEditorError("");
    try {
      const detail = await getNote(id, token);
      if (seq !== detailSeq.current) return false;
      applyDetail(detail, token);
      return true;
    } catch (e) {
      if (seq !== detailSeq.current) return false;
      setDetailLoading(false);
      if (isStatus(e, 423)) {
        tokens.current.delete(id);
        const summary = list.find((item) => item.id === id);
        const target: UnlockTarget = { id, title: summaryTitle(summary), version: summary?.version ?? 0 };
        setSelectedId(id);
        setDraft(null);
        setBaseline(null);
        setLockedTarget(target);
        setUnlockTarget(target);
        return false;
      }
      if (isStatus(e, 404)) {
        addToast({ title: "便签不存在或已过期", color: "warning" });
        detailSeq.current++;
        setSelectedId(null);
        setDraft(null);
        setBaseline(null);
        setLockedTarget(null);
        void refreshList();
        return false;
      }
      setEditorError(messageOf(e));
      return false;
    }
  }

  async function saveDraft(): Promise<boolean> {
    if (!draft || saving) return false;
    if (draft.id === null && draft.content === "") {
      setEditorError("便签内容不能为空");
      return false;
    }
    if (draft.id !== null && !dirty) return true;
    setSaving(true);
    setEditorError("");
    try {
      if (draft.id === null) {
        const created = await createNote({
          title: draft.title, content: draft.content, pinned: draft.pinned, expires_at: draft.expiresAt,
        });
        applyDetail(created);
        addToast({ title: "便签已保存", color: "success" });
      } else {
        const token = tokens.current.get(draft.id);
        const updated = await updateNote(draft.id, {
          version: draft.version, title: draft.title, content: draft.content,
          pinned: draft.pinned, expires_at: draft.expiresAt,
        }, token);
        applyDetail(updated, token);
        addToast({ title: "已保存", color: "success" });
      }
      void refreshList();
      return true;
    } catch (e) {
      if (draft.id !== null && isStatus(e, 423)) {
        tokens.current.delete(draft.id);
        setUnlockTarget({ id: draft.id, title: noteTitle(draft.title, draft.createdAt), version: draft.version });
        setEditorError("便签已重新锁定，请输入访问密码后再次保存；本地内容已保留。");
        return false;
      }
      if (isStatus(e, 409)) {
        setConflictOpen(true);
        return false;
      }
      setEditorError(messageOf(e));
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function flushSave(): Promise<boolean> {
    if (!draft) return true;
    if (!dirty) return true;
    return saveDraft();
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (draft && dirty && !saving) void saveDraft();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  async function selectNote(summary: NoteSummary) {
    if (draft && draft.id === summary.id) return;
    if (!(await flushSave())) return;
    setEditorError("");
    const token = tokens.current.get(summary.id);
    if (summary.locked && !token) {
      detailSeq.current++;
      const target: UnlockTarget = { id: summary.id, title: summaryTitle(summary), version: summary.version };
      setSelectedId(summary.id);
      setDraft(null);
      setBaseline(null);
      setDetailLoading(false);
      setLockedTarget(target);
      setUnlockTarget(target);
      return;
    }
    setSelectedId(summary.id);
    await loadDetail(summary.id, token);
  }

  async function newNote() {
    if (!(await flushSave())) return;
    detailSeq.current++;
    setSelectedId(null);
    setLockedTarget(null);
    setDraft(emptyDraft());
    setBaseline(null);
    setEditorError("");
  }

  async function onUnlocked(target: UnlockTarget, unlock: UnlockInfo) {
    tokens.current.set(target.id, unlock.token);
    if (draft && draft.id === target.id) {
      addToast({ title: "已解锁，请再次保存本地修改", color: "success" });
      return;
    }
    await loadDetail(target.id, unlock.token);
  }

  async function onReset(target: UnlockTarget, newVersion: number) {
    tokens.current.delete(target.id);
    if (draft && draft.id === target.id) {
      patchDraft({ version: newVersion, locked: false });
      addToast({ title: "已移除访问密码，请重新保存", color: "success" });
      return;
    }
    setLockedTarget(null);
    const loaded = await loadDetail(target.id);
    if (loaded) addToast({ title: "已移除访问密码", color: "success" });
    void refreshList();
  }

  function reopenLocked() {
    if (lockedTarget) setUnlockTarget(lockedTarget);
  }

  async function openLockModal() {
    if (!draft || draft.id === null) return;
    if (!(await flushSave())) return;
    setLockPassword("");
    setLockConfirm("");
    setLockError("");
    setLockOpen(true);
  }

  async function submitLock() {
    if (!draft || draft.id === null) return;
    if (!lockPassword) { setLockError("请输入新密码"); return; }
    const min = policy?.password_min ?? 6;
    if (lockPassword.length < min) { setLockError(`密码至少 ${min} 个字符`); return; }
    if (lockPassword !== lockConfirm) { setLockError("两次输入的密码不一致"); return; }
    setLockBusy(true);
    setLockError("");
    try {
      const token = tokens.current.get(draft.id);
      const res = await setLock(draft.id, draft.version, lockPassword, token);
      tokens.current.set(draft.id, res.unlock.token);
      patchDraft({ version: res.version, locked: true });
      setLockOpen(false);
      setLockPassword("");
      setLockConfirm("");
      addToast({ title: draft.locked ? "访问密码已更新" : "已设置访问密码", color: "success" });
      void refreshList();
    } catch (e) {
      if (isStatus(e, 423) && draft.id !== null) {
        tokens.current.delete(draft.id);
        setLockOpen(false);
        setUnlockTarget({ id: draft.id, title: noteTitle(draft.title, draft.createdAt), version: draft.version });
      } else {
        setLockError(messageOf(e));
      }
    } finally {
      setLockBusy(false);
    }
  }

  async function submitRemoveLock() {
    if (!draft || draft.id === null) return;
    const token = tokens.current.get(draft.id);
    if (!token) { setLockError("请先解锁后再取消访问密码"); return; }
    setLockBusy(true);
    setLockError("");
    try {
      const res = await removeLock(draft.id, draft.version, token);
      tokens.current.delete(draft.id);
      patchDraft({ version: res.version, locked: false });
      setLockOpen(false);
      addToast({ title: "已取消访问密码", color: "success" });
      void refreshList();
    } catch (e) {
      if (isStatus(e, 423)) {
        tokens.current.delete(draft.id);
        setLockOpen(false);
        setUnlockTarget({ id: draft.id, title: noteTitle(draft.title, draft.createdAt), version: draft.version });
      } else {
        setLockError(messageOf(e));
      }
    } finally {
      setLockBusy(false);
    }
  }

  async function lockNow() {
    if (!draft || draft.id === null || !draft.locked) return;
    const token = tokens.current.get(draft.id);
    if (!token) { setLockOpen(false); return; }
    setLockBusy(true);
    setLockError("");
    try {
      await revokeUnlock(draft.id, token);
      tokens.current.delete(draft.id);
      const target: UnlockTarget = { id: draft.id, title: noteTitle(draft.title, draft.createdAt), version: draft.version };
      setLockOpen(false);
      detailSeq.current++;
      setDraft(null);
      setBaseline(null);
      setSelectedId(target.id);
      setLockedTarget(target);
      addToast({ title: "已重新锁定便签", color: "success" });
      void refreshList();
    } catch (e) {
      setLockError(messageOf(e));
    } finally {
      setLockBusy(false);
    }
  }

  function openExpiry() {
    if (!draft) return;
    setExpiryValue(localInputFromISO(draft.expiresAt));
    setExpiryError("");
    setExpiryOpen(true);
  }

  function setPreset(ms: number | null) {
    setExpiryValue(ms === null ? "" : toLocalInput(new Date(Date.now() + ms)));
    setExpiryError("");
  }

  function applyExpiry() {
    if (!draft) return;
    const iso = expiryValue ? fromLocalInput(expiryValue) : null;
    if (expiryValue && !iso) { setExpiryError("过期时间格式无效"); return; }
    if (iso) {
      const time = new Date(iso).getTime();
      const now = Date.now();
      const maxDays = policy?.max_ttl_days ?? 365;
      if (time <= now) { setExpiryError("过期时间必须晚于当前时间"); return; }
      if (time > now + maxDays * 86400000 + 60000) { setExpiryError(`过期时间不能超过 ${maxDays} 天`); return; }
    }
    patchDraft({ expiresAt: iso });
    setExpiryOpen(false);
  }

  async function openShareModal() {
    if (!draft || draft.id === null) return;
    if (!(await flushSave())) return;
    const share = draft.share;
    setShareError("");
    setShareEditPassword(false);
    const defaultDays = policy?.share_default_ttl_days ?? 7;
    const noteExpiry = draft.expiresAt ? new Date(draft.expiresAt).getTime() : Number.POSITIVE_INFINITY;
    const fallbackExpiry = Date.now() + defaultDays * 86400000;
    if (share?.active && share.expires_at) {
      setShareExpiry(toLocalInput(new Date(share.expires_at)));
    } else {
      const target = Math.min(fallbackExpiry, noteExpiry);
      setShareExpiry(Number.isFinite(target) ? toLocalInput(new Date(target)) : "");
    }
    setShareMaxReads(String(share?.max_reads ?? policy?.share_default_reads ?? 0));
    if (share) {
      // 提取密码只设置一次：已有分享默认沿用，不要求重新输入。
      setSharePassword("");
    } else {
      setSharePassword(randomSharePassword(Math.max(6, policy?.password_min ?? 6)));
    }
    setShareOpen(true);
  }

  function closeShareModal() {
    setShareOpen(false);
    setSharePassword("");
    setShareEditPassword(false);
    setShareError("");
  }

  async function submitShare() {
    if (!draft || draft.id === null) return;
    const min = policy?.password_min ?? 6;
    if (sharePassword && sharePassword.length < min) { setShareError(`提取密码至少 ${min} 个字符`); return; }
    const expiresAt = shareExpiry ? fromLocalInput(shareExpiry) : null;
    if (shareExpiry && !expiresAt) { setShareError("分享有效期格式无效"); return; }
    const maxReads = Number(shareMaxReads);
    if (!Number.isInteger(maxReads) || maxReads < 0) { setShareError("阅读次数须为不小于 0 的整数（0 表示不限）"); return; }
    setShareBusy(true);
    setShareError("");
    try {
      const token = tokens.current.get(draft.id);
      const body: { password?: string; expires_at: string | null; max_reads: number } = {
        expires_at: expiresAt, max_reads: maxReads,
      };
      if (sharePassword) body.password = sharePassword;
      const res = await putShare(draft.id, body, token);
      patchDraft({ share: res.share });
      setSharePassword("");
      setShareEditPassword(false);
      addToast({
        title: draft.share ? "分享链接已更新，可随时再次打开查看" : "分享已生成，可随时再次打开查看",
        color: "success",
      });
      void refreshList();
    } catch (e) {
      if (isStatus(e, 423) && draft.id !== null) {
        tokens.current.delete(draft.id);
        closeShareModal();
        setUnlockTarget({ id: draft.id, title: noteTitle(draft.title, draft.createdAt), version: draft.version });
      } else {
        setShareError(messageOf(e));
      }
    } finally {
      setShareBusy(false);
    }
  }

  async function revokeShare() {
    if (!draft || draft.id === null) return;
    setShareBusy(true);
    setShareError("");
    try {
      await removeShare(draft.id);
      patchDraft({ share: null });
      setSharePassword("");
      setShareEditPassword(false);
      addToast({ title: "分享链接已撤销", color: "success" });
      void refreshList();
    } catch (e) {
      setShareError(messageOf(e));
    } finally {
      setShareBusy(false);
    }
  }

  async function copyShareAll() {
    const share = draft?.share;
    const link = shareLinkOf(share);
    const password = share?.password ?? "";
    if (!share?.active || !link || !password) { addToast({ title: "当前分享没有可复制的链接或密码", color: "warning" }); return; }
    const ok = await copyText(shareCopyText(link, password));
    addToast({ title: ok ? "已复制链接、提取密码和使用说明" : "复制失败，请手动复制", color: ok ? "success" : "danger" });
  }

  async function copyShareLink() {
    const link = shareLinkOf(draft?.share);
    if (!link) { addToast({ title: "当前分享没有可复制的链接", color: "warning" }); return; }
    const ok = await copyText(link);
    addToast({ title: ok ? "分享链接已复制" : "复制失败，请手动复制", color: ok ? "success" : "danger" });
  }

  async function copySharePassword() {
    const password = draft?.share?.password ?? "";
    if (!password || !draft?.share?.active) { addToast({ title: "当前分享没有可复制的密码", color: "warning" }); return; }
    const ok = await copyText(password);
    addToast({ title: ok ? "提取密码已复制" : "复制失败，请手动复制", color: ok ? "success" : "danger" });
  }

  async function copyContent() {
    if (!draft) return;
    const ok = await copyText(draft.content);
    addToast({ title: ok ? "已复制正文" : "复制失败，请手动选择文本", color: ok ? "success" : "danger" });
  }

  async function confirmDelete() {
    if (!draft || draft.id === null) return;
    setDeleteBusy(true);
    setDeleteError("");
    try {
      await deleteNote(draft.id, draft.version, tokens.current.get(draft.id));
      tokens.current.delete(draft.id);
      setDeleteOpen(false);
      setDraft(null);
      setBaseline(null);
      setSelectedId(null);
      setLockedTarget(null);
      addToast({ title: "便签已删除", color: "success" });
      void refreshList();
    } catch (e) {
      if (isStatus(e, 423) && draft.id !== null) {
        tokens.current.delete(draft.id);
        const target: UnlockTarget = { id: draft.id, title: noteTitle(draft.title, draft.createdAt), version: draft.version };
        setDeleteOpen(false);
        setLockedTarget(target);
        setDraft(null);
        setBaseline(null);
        setUnlockTarget(target);
      } else {
        setDeleteError(messageOf(e));
      }
    } finally {
      setDeleteBusy(false);
    }
  }

  async function reloadLatest() {
    if (!draft || draft.id === null) return;
    setConflictBusy(true);
    try {
      const token = tokens.current.get(draft.id);
      const detail = await getNote(draft.id, token);
      applyDetail(detail, token);
      setConflictOpen(false);
      addToast({ title: "已载入最新版本", color: "success" });
    } catch (e) {
      if (isStatus(e, 423) && draft.id !== null) {
        tokens.current.delete(draft.id);
        setConflictOpen(false);
        setUnlockTarget({ id: draft.id, title: noteTitle(draft.title, draft.createdAt), version: draft.version });
      } else {
        addToast({ title: messageOf(e), color: "danger" });
      }
    } finally {
      setConflictBusy(false);
    }
  }

  async function saveAsNew() {
    if (!draft) return;
    setConflictBusy(true);
    try {
      const created = await createNote({
        title: draft.title, content: draft.content, pinned: draft.pinned, expires_at: draft.expiresAt,
      });
      applyDetail(created);
      setConflictOpen(false);
      addToast({ title: "已另存为新便签", color: "success" });
      void refreshList();
    } catch (e) {
      addToast({ title: messageOf(e), color: "danger" });
    } finally {
      setConflictBusy(false);
    }
  }

  const filtered = list.filter((item) => {
    const needle = query.trim().toLowerCase();
    if (!needle) return true;
    if (item.locked) return false;
    return `${noteTitle(item.title, item.created_at)} ${item.preview ?? ""}`.toLowerCase().includes(needle);
  });
  const lockedCount = list.filter((item) => item.locked).length;
  const lockMin = policy?.password_min ?? 6;
  const selectedSummary = list.find((item) => item.id === selectedId) ?? null;
  const activeShare = draft?.share?.active ? draft.share : null;
  const activeShareLink = shareLinkOf(activeShare);

  if (listLoading && list.length === 0) {
    return <div className="flex justify-center py-20"><Spinner label="加载便签…" /></div>;
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2 text-sm text-default-500">
          <Chip size="sm" variant="flat">便签 {usage.used_notes} / {usage.max_notes}</Chip>
          <Chip size="sm" variant="flat">空间 {formatBytes(usage.used_bytes)} / {formatBytes(usage.max_bytes)}</Chip>
          {policy && <Chip size="sm" variant="bordered">单条上限 {formatBytes(usage.note_bytes)}</Chip>}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="flat" onPress={() => void refreshList()}>刷新</Button>
          <Button size="sm" color="primary" onPress={() => void newNote()}>新建便签</Button>
        </div>
      </div>

      {listError && (
        <p role="alert" className="rounded-large bg-danger-50 p-3 text-sm text-danger">{listError}</p>
      )}

      <div className="grid min-w-0 gap-4 lg:grid-cols-[320px_minmax(0,1fr)]">
        <Card shadow="none" className="border border-default-200">
          <CardBody className="gap-3">
            <Input
              aria-label="搜索便签"
              placeholder="搜索标题或摘要"
              value={query}
              onValueChange={setQuery}
              isClearable
              onClear={() => setQuery("")}
              size="sm"
              variant="bordered"
            />
            <div className="flex max-h-[62vh] min-h-24 flex-col gap-2 overflow-y-auto pr-1">
              {!list.length && (
                <div className="rounded-large border border-dashed border-default-300 p-5 text-center text-sm text-default-500">
                  还没有便签。点击右上角「新建便签」开始记录，或直接粘贴文本后保存。
                </div>
              )}
              {list.length > 0 && !filtered.length && (
                <p className="p-3 text-center text-sm text-default-500">
                  {lockedCount > 0 ? "没有匹配的便签（已锁定便签不参与搜索）" : "没有匹配的便签"}
                </p>
              )}
              {filtered.map((item) => {
                const active = item.id === selectedId || item.id === draft?.id;
                const title = item.locked ? "已锁定便签" : noteTitle(item.title, item.created_at);
                return (
                  <Card
                    key={item.id}
                    shadow="none"
                    isPressable
                    onPress={() => void selectNote(item)}
                    className={`w-full border ${active ? "border-primary bg-primary-50/60" : "border-default-200"}`}
                  >
                    <CardBody className="gap-1.5 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <p className="min-w-0 flex-1 truncate text-sm font-medium">{title}</p>
                        {item.pinned && <Chip size="sm" variant="flat" color="warning">置顶</Chip>}
                      </div>
                      {item.locked ? (
                        <p className="inline-flex items-center gap-1 text-xs text-default-500"><LockIcon size={12} />输入访问密码后可查看正文</p>
                      ) : (
                        <p className="line-clamp-2 whitespace-pre-wrap break-words text-xs text-default-500">
                          {item.preview || "（空摘要）"}
                        </p>
                      )}
                      <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-default-400">
                        <span>{formatTime(item.updated_at)}</span>
                        {item.expires_at && <span>· {remaining(item.expires_at)}</span>}
                        {item.share?.active && <Chip size="sm" variant="flat" color="primary">分享中</Chip>}
                        {item.share && !item.share.active && item.share.exhausted && <Chip size="sm" variant="flat">分享已用尽</Chip>}
                      </div>
                    </CardBody>
                  </Card>
                );
              })}
            </div>
          </CardBody>
        </Card>

        <Card shadow="none" className="min-w-0 border border-default-200">
          <CardBody className="gap-4">
            {detailLoading && (
              <div className="flex justify-center py-16"><Spinner label="加载便签内容…" /></div>
            )}

            {!detailLoading && !draft && lockedTarget && (
              <div className="flex flex-col items-start gap-3 py-6">
                <div className="flex items-center gap-2">
                  <span aria-hidden="true" className="text-primary"><LockIcon size={28} /></span>
                  <div>
                    <p className="font-medium">{lockedTarget.title || "已锁定便签"}</p>
                    <p className="text-xs text-default-500">该便签设置了访问密码。解锁后可查看与编辑正文。</p>
                  </div>
                </div>
                {selectedSummary && (
                  <div className="flex flex-wrap gap-2 text-xs text-default-500">
                    <span>更新于 {formatTime(selectedSummary.updated_at)}</span>
                    {selectedSummary.expires_at && <span>· {remaining(selectedSummary.expires_at)}</span>}
                    {selectedSummary.share?.active && <Chip size="sm" variant="flat" color="primary">分享中</Chip>}
                  </div>
                )}
                <div className="flex flex-wrap gap-2">
                  <Button color="primary" size="sm" onPress={reopenLocked}>输入访问密码</Button>
                </div>
              </div>
            )}

            {!detailLoading && !draft && !lockedTarget && (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-center">
                <p className="text-sm font-medium">选择一条便签查看或编辑</p>
                <p className="text-sm text-default-500">可新建便签保存多段剪切板文本；支持访问密码、过期自动删除与带密码的分享链接。</p>
              </div>
            )}

            {!detailLoading && draft && (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    {draft.id === null ? (
                      <Chip size="sm" color="primary" variant="flat">新便签（未保存）</Chip>
                    ) : (
                      <Chip size="sm" variant="flat">{dirty ? "编辑中" : "已保存"}</Chip>
                    )}
                    {draft.id === null && (
                      <Button size="sm" variant="light" onPress={() => { setDraft(null); setBaseline(null); setEditorError(""); }}>放弃草稿</Button>
                    )}
                    {draft.locked && draft.id !== null && <Chip size="sm" color="warning" variant="flat">访问密码已开启</Chip>}
                    {draft.id !== null && draft.expiresAt && <Chip size="sm" variant="bordered">{remaining(draft.expiresAt)}</Chip>}
                    {draft.id !== null && draft.share?.active && <Chip size="sm" color="primary" variant="flat">分享中</Chip>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button size="sm" variant="flat" color={draft.pinned ? "warning" : "default"} onPress={() => patchDraft({ pinned: !draft.pinned })}>
                      {draft.pinned ? "已置顶" : "置顶"}
                    </Button>
                    <Button size="sm" variant="flat" onPress={openExpiry}>过期：{formatTime(draft.expiresAt)}</Button>
                    <Button size="sm" variant="flat" isDisabled={draft.id === null} onPress={() => void openLockModal()}>
                      {draft.locked ? "访问密码" : "设置访问密码"}
                    </Button>
                    <Button size="sm" variant="flat" isDisabled={draft.id === null} onPress={() => void openShareModal()}>
                      分享
                    </Button>
                    <Button size="sm" variant="flat" onPress={() => void copyContent()} isDisabled={!draft.content}>
                      复制
                    </Button>
                  </div>
                </div>

                <Input
                  aria-label="便签标题"
                  placeholder="标题（可选，留空时以创建时间作为标题）"
                  value={draft.title}
                  onValueChange={(value) => patchDraft({ title: value })}
                  maxLength={100}
                  variant="bordered"
                  isDisabled={saving}
                />

                <Textarea
                  aria-label="便签正文"
                  placeholder="粘贴或输入要保存的文本…"
                  value={draft.content}
                  onValueChange={(value) => patchDraft({ content: value })}
                  minRows={14}
                  maxRows={26}
                  variant="bordered"
                  classNames={{ input: "font-mono text-sm" }}
                  isDisabled={saving}
                />

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-default-500">
                    <span className={overLimit ? "text-danger" : ""}>
                      {formatBytes(byteLength)} / {formatBytes(usage.note_bytes)}
                    </span>
                    {draft.id !== null && (
                      <span>更新于 {formatTime(list.find((i) => i.id === draft.id)?.updated_at)}</span>
                    )}
                    {dirty && <Chip size="sm" color="warning" variant="flat">有未保存修改</Chip>}
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {draft.id !== null && (
                      <Button size="sm" variant="light" color="danger" isDisabled={saving} onPress={() => { setDeleteError(""); setDeleteOpen(true); }}>
                        删除
                      </Button>
                    )}
                    <Button size="sm" color="primary" isLoading={saving} isDisabled={!dirty || saving || overLimit} onPress={() => void saveDraft()}>
                      保存
                    </Button>
                  </div>
                </div>

                {editorError && <p role="alert" className="rounded-large bg-danger-50 p-3 text-sm text-danger">{editorError}</p>}
                {overLimit && <p className="text-xs text-danger">正文超过单条字节上限，请缩短后再保存。</p>}
              </>
            )}
          </CardBody>
        </Card>
      </div>

      <UnlockModal
        target={unlockTarget}
        onClose={() => setUnlockTarget(null)}
        onUnlocked={onUnlocked}
        onReset={onReset}
      />

      <Modal isOpen={lockOpen} onClose={() => { if (!lockBusy) setLockOpen(false); }} isDismissable={!lockBusy} hideCloseButton={lockBusy}>
        <ModalContent>
          <ModalHeader>{draft?.locked ? "管理访问密码" : "设置访问密码"}</ModalHeader>
          <ModalBody>
            <p className="text-sm text-default-500">
              {draft?.locked
                ? "可更新或取消访问密码。修改后此前的解锁状态会立即失效；忘记密码时可在锁定界面用账号密码重置。"
                : `设置后打开该便签需要输入访问密码（至少 ${lockMin} 个字符）。密码遗失可通过账号密码重置。`}
            </p>
            <Input
              aria-label="新访问密码"
              label="新访问密码"
              type="password"
              autoComplete="new-password"
              value={lockPassword}
              onValueChange={setLockPassword}
              isDisabled={lockBusy}
            />
            <Input
              aria-label="确认新访问密码"
              label="确认新访问密码"
              type="password"
              autoComplete="new-password"
              value={lockConfirm}
              onValueChange={setLockConfirm}
              isDisabled={lockBusy}
            />
            {lockError && <p role="alert" className="mt-1 rounded-large bg-danger-50 p-3 text-sm text-danger">{lockError}</p>}
            {draft?.locked && (
              <div className="mt-1 flex flex-wrap gap-2">
                <Button size="sm" variant="flat" color="danger" isDisabled={lockBusy} onPress={() => void submitRemoveLock()}>
                  取消访问密码
                </Button>
                <Button size="sm" variant="flat" color="warning" isDisabled={lockBusy} onPress={() => void lockNow()}>
                  立即重新锁定
                </Button>
              </div>
            )}
          </ModalBody>
          <ModalFooter>
            <Button variant="light" isDisabled={lockBusy} onPress={() => setLockOpen(false)}>取消</Button>
            <Button color="primary" isLoading={lockBusy} onPress={() => void submitLock()}>
              {draft?.locked ? "更新密码" : "设置密码"}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal isOpen={expiryOpen} onClose={() => setExpiryOpen(false)}>
        <ModalContent>
          <ModalHeader>便签过期时间</ModalHeader>
          <ModalBody>
            <p className="text-sm text-default-500">
              到期后便签立即不可访问并被清理；最长 {policy?.max_ttl_days ?? 365} 天。留空表示永久有效。修改正文不会自动延长过期时间。
            </p>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="flat" onPress={() => setPreset(null)}>永久</Button>
              <Button size="sm" variant="flat" onPress={() => setPreset(60 * 60 * 1000)}>1 小时</Button>
              <Button size="sm" variant="flat" onPress={() => setPreset(24 * 60 * 60 * 1000)}>1 天</Button>
              <Button size="sm" variant="flat" onPress={() => setPreset(7 * 24 * 60 * 60 * 1000)}>7 天</Button>
              <Button size="sm" variant="flat" onPress={() => setPreset(30 * 24 * 60 * 60 * 1000)}>30 天</Button>
            </div>
            {/* HeroUI 未提供无额外国际化依赖的简单日期时间输入，这里用原生 datetime-local 兜底。 */}
            <Input
              aria-label="自定义过期时间"
              label="过期时间（本地时间，留空为永久）"
              type="datetime-local"
              value={expiryValue}
              onValueChange={setExpiryValue}
            />
            {expiryError && <p role="alert" className="rounded-large bg-danger-50 p-3 text-sm text-danger">{expiryError}</p>}
          </ModalBody>
          <ModalFooter>
            <Button variant="light" onPress={() => setExpiryOpen(false)}>取消</Button>
            <Button color="primary" onPress={applyExpiry}>应用</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal isOpen={shareOpen} onClose={() => { if (!shareBusy) closeShareModal(); }} isDismissable={!shareBusy} hideCloseButton={shareBusy} size="lg">
        <ModalContent>
          <ModalHeader>分享便签</ModalHeader>
          <ModalBody>
            <p className="text-sm text-default-500">
              提取密码默认随机 6 位数字+小写字母，每条分享只需设置一次；链接、密码与使用说明可随时再次打开复制。重新生成链接会保留当前提取密码并重置阅读次数；撤销分享后旧链接立即失效。分享内容会随便签修改同步更新，直到撤销或到期。
            </p>
            {draft?.share && (
              <div className="rounded-large border border-default-200 p-3 text-sm">
                {draft.share.active ? (
                  <p>
                    当前分享有效：已阅读 {draft.share.read_count} 次{draft.share.max_reads > 0 ? ` / 上限 ${draft.share.max_reads} 次` : "（不限次数）"}
                    {draft.share.expires_at ? ` · 有效期至 ${formatTime(draft.share.expires_at)}` : ""}。
                  </p>
                ) : draft.share.exhausted ? (
                  <p>上次分享已用完阅读次数（共 {draft.share.read_count} 次）；提取密码已保留，重新生成链接即可继续使用。</p>
                ) : (
                  <p>上次分享已失效（已阅读 {draft.share.read_count} 次）；提取密码已保留，重新生成链接即可继续使用。</p>
                )}
                {draft.share.active && activeShare?.token && activeShare.password ? (
                  <div className="mt-3 flex flex-col gap-2">
                    <Input
                      aria-label="当前分享链接"
                      label="分享链接"
                      value={activeShareLink}
                      isReadOnly
                      size="sm"
                      classNames={{ input: "font-mono text-xs" }}
                    />
                    <Input
                      aria-label="当前提取密码"
                      label="提取密码"
                      value={activeShare.password}
                      isReadOnly
                      size="sm"
                      classNames={{ input: "font-mono text-sm" }}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button size="sm" color="primary" onPress={() => void copyShareAll()}>一键复制链接+密码+使用说明</Button>
                      <Button size="sm" variant="flat" onPress={() => void copyShareLink()}>复制链接</Button>
                      <Button size="sm" variant="flat" onPress={() => void copySharePassword()}>复制密码</Button>
                    </div>
                    <p className="text-xs text-default-500">使用方式：接收者打开链接并输入提取密码即可查看内容；链接与密码可随时再次打开本窗口复制。</p>
                  </div>
                ) : draft.share.active ? (
                  <p className="mt-2 text-xs text-warning-600">该分享由旧版本创建，缺少可显示的凭据；重新生成链接后会显示完整链接和提取密码。</p>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="flat" color="danger" isDisabled={shareBusy} onPress={() => void revokeShare()}>撤销分享</Button>
                </div>
              </div>
            )}
            {(!draft?.share || shareEditPassword) ? (
              <div className="flex flex-wrap items-end gap-2">
                <Input
                  aria-label="提取密码"
                  className="min-w-56 flex-1"
                  label={draft?.share ? "新的提取密码" : "提取密码（默认随机）"}
                  type="text"
                  autoComplete="off"
                  placeholder={draft?.share ? "留空沿用当前提取密码" : "留空自动生成 6 位随机密码"}
                  description={draft?.share ? "留空即沿用当前提取密码，无需重复设置。" : "默认随机 6 位数字+小写字母；可自行修改或重新生成。"}
                  value={sharePassword}
                  onValueChange={setSharePassword}
                  isDisabled={shareBusy}
                />
                <Button
                  size="sm"
                  variant="flat"
                  isDisabled={shareBusy}
                  onPress={() => setSharePassword(randomSharePassword(Math.max(6, policy?.password_min ?? 6)))}
                >
                  {draft?.share ? "随机新密码" : "随机生成"}
                </Button>
                {shareEditPassword && (
                  <Button
                    size="sm"
                    variant="light"
                    isDisabled={shareBusy}
                    onPress={() => { setShareEditPassword(false); setSharePassword(""); }}
                  >
                    取消更换
                  </Button>
                )}
              </div>
            ) : (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-large border border-default-200 p-3">
                <p className="text-sm text-default-500">提取密码已保存，后续更新设置无需重新设置。</p>
                <Button
                  size="sm"
                  variant="light"
                  isDisabled={shareBusy}
                  onPress={() => {
                    setSharePassword(randomSharePassword(Math.max(6, policy?.password_min ?? 6)));
                    setShareEditPassword(true);
                  }}
                >
                  更换提取密码
                </Button>
              </div>
            )}
            <Input
              aria-label="分享有效期"
              label="分享有效期（本地时间，留空表示不过期）"
              type="datetime-local"
              value={shareExpiry}
              onValueChange={setShareExpiry}
              isDisabled={shareBusy}
            />
            <Input
              aria-label="最大阅读次数"
              label="最大阅读次数（0 表示不限）"
              type="number"
              min={0}
              max={policy?.max_share_reads ?? 1000}
              value={shareMaxReads}
              onValueChange={setShareMaxReads}
              isDisabled={shareBusy}
              description={`上限 ${policy?.max_share_reads ?? 1000} 次；设为 1 即阅后即焚。`}
            />
            {shareError && <p role="alert" className="rounded-large bg-danger-50 p-3 text-sm text-danger">{shareError}</p>}
          </ModalBody>
          <ModalFooter>
            <Button variant="light" isDisabled={shareBusy} onPress={closeShareModal}>关闭</Button>
            <Button color="primary" isLoading={shareBusy} onPress={() => void submitShare()}>
              {draft?.share?.active ? "更新设置并重新生成链接" : draft?.share ? "重新生成分享链接" : "生成分享链接"}
            </Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal isOpen={deleteOpen} onClose={() => { if (!deleteBusy) setDeleteOpen(false); }} isDismissable={!deleteBusy} hideCloseButton={deleteBusy}>
        <ModalContent>
          <ModalHeader>删除便签</ModalHeader>
          <ModalBody>
            <p>删除后正文与分享链接将立即失效且无法恢复；未保存的修改也会一并丢弃。</p>
            {deleteError && <p role="alert" className="mt-2 rounded-large bg-danger-50 p-3 text-sm text-danger">{deleteError}</p>}
          </ModalBody>
          <ModalFooter>
            <Button variant="light" isDisabled={deleteBusy} onPress={() => setDeleteOpen(false)}>取消</Button>
            <Button color="danger" isLoading={deleteBusy} onPress={() => void confirmDelete()}>确认删除</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>

      <Modal isOpen={conflictOpen} onClose={() => { if (!conflictBusy) setConflictOpen(false); }} isDismissable={!conflictBusy} hideCloseButton={conflictBusy}>
        <ModalContent>
          <ModalHeader>便签已更新</ModalHeader>
          <ModalBody>
            <p>该便签已在其他设备或标签页被修改（版本冲突）。你的本地内容仍保留在编辑器中，请选择处理方式：</p>
            <p className="text-sm text-default-500">“载入最新版本”会丢弃本地未保存修改；“另存为新便签”会保留当前内容为一条新便签。</p>
          </ModalBody>
          <ModalFooter>
            <Button variant="light" isDisabled={conflictBusy} onPress={() => setConflictOpen(false)}>稍后处理</Button>
            <Button variant="flat" color="warning" isDisabled={conflictBusy} onPress={() => void reloadLatest()}>载入最新版本</Button>
            <Button color="primary" isLoading={conflictBusy} onPress={() => void saveAsNew()}>另存为新便签</Button>
          </ModalFooter>
        </ModalContent>
      </Modal>
    </div>
  );
}
