import { useEffect, useState, type FormEvent } from "react";
import {
  Button,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
} from "@heroui/react";

import { ApiError } from "../../api/client";
import { resetLock, unlockNote, type UnlockInfo } from "./api";

export interface UnlockTarget {
  id: number;
  title: string;
  version: number;
}

interface Props {
  target: UnlockTarget | null;
  onClose: () => void;
  onUnlocked: (target: UnlockTarget, unlock: UnlockInfo) => void | Promise<void>;
  onReset: (target: UnlockTarget, version: number) => void | Promise<void>;
}

export default function UnlockModal({ target, onClose, onUnlocked, onReset }: Props) {
  const [password, setPassword] = useState("");
  const [accountPassword, setAccountPassword] = useState("");
  const [resetMode, setResetMode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (target) {
      setPassword("");
      setAccountPassword("");
      setResetMode(false);
      setError("");
    }
  }, [target?.id]);

  if (!target) return null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!target) return;
    setBusy(true);
    setError("");
    try {
      if (resetMode) {
        if (!accountPassword) {
          setError("请输入当前账号密码");
          return;
        }
        const res = await resetLock(target.id, target.version, accountPassword);
        await onReset(target, res.version);
      } else {
        if (!password) {
          setError("请输入便签访问密码");
          return;
        }
        const res = await unlockNote(target.id, password);
        await onUnlocked(target, res.unlock);
      }
      onClose();
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : "操作失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal isOpen={!!target} onClose={() => { if (!busy) onClose(); }} isDismissable={!busy} hideCloseButton={busy}>
      <ModalContent>
        <ModalHeader className="flex flex-col gap-1">
          <span>{resetMode ? "用账号密码重置便签锁" : "输入访问密码"}</span>
          <span className="text-small font-normal text-default-500 break-words">{target.title || "已锁定便签"}</span>
        </ModalHeader>
        <form onSubmit={(e) => void submit(e)}>
          <ModalBody>
            {resetMode ? (
              <>
                <p className="text-sm text-default-500">重置会移除该便签的访问密码并保留内容，需要验证当前登录账号的密码。</p>
                <Input
                  aria-label="账号密码"
                  label="当前账号密码"
                  type="password"
                  autoComplete="current-password"
                  autoFocus
                  value={accountPassword}
                  onValueChange={setAccountPassword}
                  isDisabled={busy}
                />
              </>
            ) : (
              <Input
                aria-label="便签访问密码"
                label="便签访问密码"
                type="password"
                autoComplete="off"
                autoFocus
                value={password}
                onValueChange={setPassword}
                isDisabled={busy}
              />
            )}
            {error && <p role="alert" className="mt-2 rounded-large bg-danger-50 p-3 text-sm text-danger">{error}</p>}
            <div className="mt-2">
              <Button
                size="sm"
                variant="light"
                isDisabled={busy}
                onPress={() => { setResetMode((v) => !v); setError(""); }}
              >
                {resetMode ? "返回输入访问密码" : "忘记访问密码？用账号密码重置"}
              </Button>
            </div>
          </ModalBody>
          <ModalFooter>
            <Button variant="light" isDisabled={busy} onPress={onClose}>取消</Button>
            <Button type="submit" color="primary" isLoading={busy}>
              {resetMode ? "验证并重置" : "解锁"}
            </Button>
          </ModalFooter>
        </form>
      </ModalContent>
    </Modal>
  );
}
