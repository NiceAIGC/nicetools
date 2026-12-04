import { useEffect, useState } from "react";
import { Button, Input, Modal, ModalBody, ModalContent, ModalFooter, ModalHeader } from "@heroui/react";
import { json, toolApi } from "../../api/client";

type KeyStatus = { personal: boolean; shared: boolean; can_save: boolean; provider?: string; base_url?: string; model?: string };
const defaults: Record<string, string> = { 智谱: "https://open.bigmodel.cn/api/paas/v4", Kimi: "https://api.moonshot.cn/v1" };
const getStatus = () => toolApi<KeyStatus>("llm-admission", "/official-key");

export default function OfficialKeySettings() {
  const [status, setStatus] = useState<KeyStatus>();
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState("");
  const [provider, setProvider] = useState("");
  const [baseURL, setBaseURL] = useState("");
  const [model, setModel] = useState("");
  const [connection, setConnection] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void getStatus().then(setStatus).catch(() => setError("无法读取官方 Key 配置状态"));
  }, []);

  const description = status?.personal ? "已配置个人 Key" : status?.shared ? "使用共享 Key" : status ? "未配置" : error || "读取中";
  const change = async (remove: boolean) => {
    setBusy(true);
    setError("");
    try {
      setStatus(await toolApi<KeyStatus>("llm-admission", "/official-key", remove ? { method: "DELETE" } : json("PUT", { key, provider, base_url: baseURL, model })));
      setKey("");
      setOpen(false);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const testConnection = async () => {
    setBusy(true);
    setConnection("");
    setError("");
    try {
      const result = await toolApi<{ok: boolean; http_status: number}>("llm-admission", "/official-key/test", json("POST", {key, provider, base_url: baseURL, model}));
      setConnection(result.ok ? "连接成功" : `连接验证未通过（HTTP ${result.http_status}）`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const ready = Boolean(provider.trim() && baseURL.trim() && model.trim() && key.trim());

  return <>
    <Button size="sm" variant="flat" onPress={() => {
      setOpen(true);
      setError("");
      setConnection("");
      setProvider(status?.provider || "");
      setBaseURL(status?.base_url || "");
      setModel(status?.model || "");
    }} aria-label="官方配置" title={description}>官方配置</Button>
    <Modal isOpen={open} isDismissable={!busy} isKeyboardDismissDisabled={busy} onOpenChange={(next) => {
      if (!next && !busy) { setOpen(false); setKey(""); }
    }}>
      <ModalContent>
        <ModalHeader>官方基准配置</ModalHeader>
        <ModalBody>
          <p className="text-sm text-default-600">{description}。有个人 Key 时优先使用，删除后恢复共享配置。</p>
          {status?.can_save && <>
            <Input label="服务商" list="official-provider-options" value={provider} onValueChange={(value) => {
              setProvider(value);
              if (Object.prototype.hasOwnProperty.call(defaults, value)) setBaseURL(defaults[value]);
            }} isDisabled={busy} />
            <datalist id="official-provider-options">{Object.keys(defaults).map((name) => <option key={name} value={name} />)}</datalist>
            <Input label="Base URL" value={baseURL} onValueChange={setBaseURL} isDisabled={busy} />
            <Input label="模型名称" value={model} onValueChange={setModel} isDisabled={busy} />
            <Input type="password" label={status.personal ? "新的个人 Key" : "个人 Key"} value={key}
              onValueChange={setKey} maxLength={256} autoComplete="off" isDisabled={busy} />
          </>}
          {connection && <p role="status" className="text-sm">{connection}</p>}
          {status && !status.can_save && <p className="text-sm text-warning">请登录并确认服务端已启用个人 Key 加密存储。</p>}
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        </ModalBody>
        <ModalFooter>
          {status?.personal && <Button color="danger" variant="light" isDisabled={busy} onPress={() => void change(true)}>删除个人 Key</Button>}
          <Button variant="flat" isDisabled={busy || !ready} onPress={() => void testConnection()}>测试连接</Button>
          <Button color="primary" isLoading={busy} isDisabled={!status?.can_save || !ready} onPress={() => void change(false)}>保存</Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  </>;
}
