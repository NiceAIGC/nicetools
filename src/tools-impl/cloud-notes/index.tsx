import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { Button, Card, CardBody, Spinner } from "@heroui/react";

import { useAuth } from "../../auth/AuthContext";
import ShareOpen from "./ShareOpen";
import Workspace from "./Workspace";

function readShareToken(): string {
  const hash = window.location.hash.replace(/^#/, "");
  if (!hash) return "";
  return new URLSearchParams(hash).get("share")?.trim() ?? "";
}

export default function CloudNotes() {
  const { session, loading } = useAuth();
  const [shareToken, setShareToken] = useState(readShareToken);

  useEffect(() => {
    const onHash = () => setShareToken(readShareToken());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  function dismissShare() {
    window.history.replaceState(null, "", window.location.pathname + window.location.search);
    setShareToken("");
  }

  if (shareToken) {
    return <ShareOpen token={shareToken} onDismiss={dismissShare} />;
  }
  if (loading) {
    return <div className="flex justify-center py-20"><Spinner label="加载登录状态…" /></div>;
  }
  if (!session?.user) {
    return (
      <Card shadow="none" className="border border-default-200">
        <CardBody className="items-start gap-3 py-8">
          <h2 className="text-lg font-semibold">登录后管理你的云便签</h2>
          <p className="max-w-2xl text-sm leading-6 text-default-500">
            游客可以直接打开别人发来的分享链接（形如
            <code className="mx-1 rounded bg-default-100 px-1 py-0.5 text-xs">#share=…</code>
            ）并输入提取密码查看内容。创建、保存便签以及生成分享链接需要登录账号。
          </p>
          <Button as={Link} to="/login?next=%2Ftools%2Fcloud-notes" color="primary" size="sm">
            登录 / 前往账号登录
          </Button>
        </CardBody>
      </Card>
    );
  }
  return <Workspace key={session.user.id} />;
}
