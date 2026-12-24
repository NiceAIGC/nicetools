import { useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import {
  addToast,
  Button,
  Card,
  CardBody,
  Chip,
  Input,
  Textarea,
} from "@heroui/react";

import { ApiError } from "../../api/client";
import { useAuth } from "../../auth/AuthContext";
import { copyText } from "../../utils/copyText";
import { openShare, type ShareOpenResult } from "./api";
import { formatTime, noteTitle } from "./format";

export default function ShareOpen({ token, onDismiss }: { token: string; onDismiss: () => void }) {
  const { session } = useAuth();
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<ShareOpenResult | null>(null);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!password) {
      setError("请输入提取密码");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const next = await openShare(token, password);
      setResult(next);
      setPassword("");
    } catch (e) {
      setError(e instanceof ApiError || e instanceof Error ? e.message : "提取失败，请稍后重试");
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    if (!result) return;
    const ok = await copyText(result.content);
    addToast({ title: ok ? "已复制正文" : "复制失败，请手动选择文本", color: ok ? "success" : "danger" });
  }

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">提取分享内容</h2>
          <p className="mt-1 text-sm text-default-500">分享链接需要提取密码；链接与密码均由分享者提供。</p>
        </div>
        <Button size="sm" variant="light" onPress={onDismiss}>返回</Button>
      </div>

      {!result ? (
        <Card shadow="none" className="border border-default-200">
          <CardBody>
            <form className="flex flex-col gap-3" onSubmit={(e) => void submit(e)}>
              <Input
                aria-label="提取密码"
                label="提取密码"
                type="password"
                autoComplete="off"
                value={password}
                onValueChange={setPassword}
                isRequired
                isDisabled={busy}
                placeholder="请输入分享者设置的提取密码"
              />
              {error && <p role="alert" className="rounded-large bg-danger-50 p-3 text-sm text-danger">{error}</p>}
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" color="primary" isLoading={busy} isDisabled={!password}>提取内容</Button>
                <span className="text-xs text-default-400">单次/限次分享每次提取都会消耗一次阅读次数。</span>
              </div>
            </form>
          </CardBody>
        </Card>
      ) : (
        <Card shadow="none" className="border border-default-200">
          <CardBody className="gap-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-base font-semibold break-words">{noteTitle(result.title, result.created_at)}</p>
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  <Chip size="sm" variant="flat" color={result.max_reads > 0 ? "warning" : "default"}>
                    {result.max_reads > 0
                      ? `已阅读 ${result.read_count} / ${result.max_reads} 次`
                      : "不限阅读次数"}
                  </Chip>
                  {result.expires_at && <Chip size="sm" variant="bordered">到期：{formatTime(result.expires_at)}</Chip>}
                  {result.max_reads === 1 && result.reads_left === 0 && (
                    <Chip size="sm" color="danger" variant="flat">已阅后即焚</Chip>
                  )}
                </div>
              </div>
              <Button size="sm" color="primary" variant="flat" onPress={() => void copy()}>复制正文</Button>
            </div>
            <Textarea
              aria-label="分享内容"
              value={result.content}
              isReadOnly
              minRows={8}
              maxRows={20}
              classNames={{ input: "font-mono text-sm" }}
            />
            {result.expires_at && (
              <p className="text-xs text-default-500">内容将在 {formatTime(result.expires_at)} 到期后不可再提取。</p>
            )}
            {result.reads_left === 0 && (
              <p className="text-xs text-default-500">本条分享的阅读次数已用尽，再次打开将失效。</p>
            )}
          </CardBody>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-3 rounded-large border border-default-200 bg-default-50 p-4 text-sm">
        <span className="text-default-500">需要管理自己的便签？</span>
        {session?.user ? (
          <Button size="sm" variant="flat" color="primary" onPress={onDismiss}>进入我的便签</Button>
        ) : (
          <Button as={Link} size="sm" variant="flat" color="primary" to="/login?next=%2Ftools%2Fcloud-notes">
            登录后管理我的便签
          </Button>
        )}
      </div>
    </div>
  );
}
