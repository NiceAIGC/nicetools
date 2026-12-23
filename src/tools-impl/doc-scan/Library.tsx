import { useEffect, useRef, useState } from "react";
import type { Dispatch, SetStateAction } from "react";
import {
  Button,
  Checkbox,
  Chip,
  Input,
  Modal,
  ModalBody,
  ModalContent,
  ModalFooter,
  ModalHeader,
  Select,
  SelectItem,
  addToast,
} from "@heroui/react";
import {
  listAssets,
  getAsset,
  createAsset,
  updateAsset,
  deleteAsset,
  assetThumbnail,
  materialFromDetail,
} from "./api";
import type { AssetList, AssetSummary, AssetDetail } from "./api";
import type { Asset, Kind } from "./layers";
import { MaterialPreview, materialLabels as labels } from "./Shelf";

const kinds = Object.keys(labels) as Kind[];
type Props = {
  userId?: number;
  local: Asset[];
  setLocal: Dispatch<SetStateAction<Asset[]>>;
  onClose: () => void;
  onUse: (asset: Asset) => void;
  onCreate: (kind: Kind, initial?: Asset) => void;
  saveAsset?: Asset;
};
type Row = { meta: AssetSummary; asset?: Asset; recent?: number };
type Form = { asset: Asset; row?: Row; target?: AssetSummary; source?: Asset };
function body({ name, kind, tags, favorite, graphic, template }: Asset): Asset {
  return {
    name: name.trim(),
    kind,
    tags: tags?.trim(),
    favorite,
    graphic,
    template,
  };
}
function size(n: number) {
  return n >= 1048576
    ? `${(n / 1048576).toFixed(1)} MB`
    : `${Math.ceil(n / 1024)} KB`;
}

export function Library({
  userId,
  local,
  setLocal,
  onClose,
  onUse,
  onCreate,
  saveAsset,
}: Props) {
  const [cloud, setCloud] = useState<AssetList>();
  const [details, setDetails] = useState<Record<number, AssetDetail>>({});
  const [form, setForm] = useState<Form | undefined>(
    saveAsset ? { asset: saveAsset, source: saveAsset } : undefined,
  );
  const [confirm, setConfirm] = useState<{
    message: string;
    run: () => Promise<void>;
  }>();
  const [query, search] = useState("");
  const [kind, filter] = useState("all");
  const [sort, setSort] = useState("updated");
  const [favorites, toggle] = useState(false);
  const [ids, setIds] = useState<number[]>([]);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const session = useRef<AbortController>();
  async function refresh() {
    if (userId === undefined) return;
    const signal = session.current?.signal;
    const data = await listAssets(userId, signal);
    if (signal?.aborted) return;
    if (data.owner !== userId) throw new Error("账号已切换，请重新打开素材库");
    setCloud(data);
    setIds([]);
    setDetails((old) =>
      Object.fromEntries(
        data.items
          .filter((m) => old[m.id]?.version === m.version)
          .map((m) => [m.id, old[m.id]]),
      ),
    );
  }
  async function run(action: () => Promise<void>) {
    const signal = session.current?.signal;
    setBusy(true);
    setError("");
    setConfirm(undefined);
    try {
      await action();
    } catch (e) {
      if (!signal?.aborted)
        setError(e instanceof Error ? e.message : "操作失败，请重试");
    } finally {
      if (!signal?.aborted) setBusy(false);
    }
  }
  useEffect(() => {
    const controller = new AbortController();
    session.current = controller;
    if (userId !== undefined) void run(refresh);
    return () => controller.abort();
  }, [userId]);
  const activeCloud = cloud?.owner === userId ? cloud : undefined;
  const rows: Row[] = [];
  const cloudRecent = new Map<number, number>();
  local.forEach((asset, i) => {
    if (asset.cloudId !== undefined) {
      if (!cloudRecent.has(asset.cloudId)) cloudRecent.set(asset.cloudId, i);
      return;
    }
    rows.push({
      asset,
      recent: i,
      meta: {
        id: -i - 1,
        kind: asset.kind,
        name: asset.name,
        tags: asset.tags ?? "",
        favorite: !!asset.favorite,
        version: 0,
        created_at: "",
        updated_at: "",
        size: 0,
      },
    });
  });
  for (const meta of activeCloud?.items ?? [])
    rows.push({ meta, recent: cloudRecent.get(meta.id) });
  const needle = query.trim().toLowerCase();
  const filtered = rows.filter(
    ({ meta: m }) =>
      (kind === "all" || kind === m.kind) &&
      (!favorites || m.favorite) &&
      `${m.name} ${m.tags} ${labels[m.kind]}`.toLowerCase().includes(needle),
  );
  if (sort === "name")
    filtered.sort((a, b) => a.meta.name.localeCompare(b.meta.name, "zh"));
  else if (sort === "recent")
    filtered.sort(
      (a, b) => (a.recent ?? local.length) - (b.recent ?? local.length),
    );
  else filtered.sort((a, b) => Number(b.meta.id > 0) - Number(a.meta.id > 0));
  async function load(row: Row): Promise<Asset> {
    if (row.asset) return row.asset;
    if (userId === undefined) throw new Error("请登录后使用云端素材");
    const cached = details[row.meta.id];
    if (cached?.version === row.meta.version) return materialFromDetail(cached);
    const signal = session.current?.signal;
    const item = await getAsset(row.meta.id, userId, signal);
    signal?.throwIfAborted();
    if (item.version !== row.meta.version)
      throw new Error("素材已修改，请刷新后重试");
    setDetails((old) => ({ ...old, [item.id]: item }));
    return materialFromDetail(item);
  }
  async function store(asset: Asset, meta?: AssetSummary, source?: Asset) {
    if (meta && meta.id < 0) {
      setLocal((list) => list.map((a, i) => (i === -meta.id - 1 ? asset : a)));
      setForm(undefined);
      return;
    }
    if (userId === undefined) throw new Error("请登录后保存到云端");
    const signal = session.current?.signal;
    const item = meta
      ? await updateAsset(meta.id, asset, meta.version, userId, signal)
      : await createAsset(asset, userId, signal);
    signal?.throwIfAborted();
    setDetails((old) => ({ ...old, [item.id]: item }));
    const saved = materialFromDetail(item);
    setLocal((list) => {
      const index = list.findIndex(
        (entry) => entry === source || entry.cloudId === item.id,
      );
      if (index < 0) return list;
      return list.flatMap((entry, i) => {
        if (i === index) return [saved];
        return entry === source || entry.cloudId === item.id ? [] : [entry];
      });
    });
    setForm(undefined);
    addToast({ title: "已保存到个人云端素材库", color: "success" });
    await refresh();
  }
  function remove(items: AssetSummary[]) {
    setConfirm({
      message: `确定删除${items.length === 1 ? "「" + items[0].name + "」" : `选中的 ${items.length} 个素材`}？已放置的图层和模板副本不受影响。`,
      run: async () => {
        if (items[0].id < 0) {
          setLocal((list) => list.filter((_, i) => i !== -items[0].id - 1));
          return;
        }
        if (userId === undefined) return;
        const signal = session.current?.signal;
        try {
          for (const m of items) {
            await deleteAsset(m.id, m.version, userId, signal);
            signal?.throwIfAborted();
            setLocal((list) => list.filter((asset) => asset.cloudId !== m.id));
          }
        } catch (e) {
          if (!signal?.aborted) await refresh().catch(() => undefined);
          throw e;
        }
        await refresh();
      },
    });
  }
  return (
    <Modal
      isOpen
      size="4xl"
      scrollBehavior="inside"
      onClose={onClose}
      isDismissable={!busy}
      isKeyboardDismissDisabled={busy}
      hideCloseButton={busy}
    >
      <ModalContent>
        <ModalHeader>我的素材库</ModalHeader>
        <ModalBody className="gap-3 [&>*]:shrink-0">
          {!userId ? (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              本次素材只保存在内存中，登录后可保存到个人云端。
              <Button
                color="primary"
                size="sm"
                as="a"
                href="/login"
                target="_blank"
                rel="noopener noreferrer"
              >
                新窗口登录
              </Button>
            </div>
          ) : (
            <div className="flex items-center gap-2">
              <Chip size="sm">
                {activeCloud
                  ? `个人空间 ${size(activeCloud.used)} / ${size(activeCloud.limit)}`
                  : "个人云端"}
              </Chip>
              <Button
                size="sm"
                variant="light"
                isDisabled={busy}
                onPress={() => void run(refresh)}
              >
                刷新云端
              </Button>
            </div>
          )}
          {error && (
            <p role="alert" className="text-sm text-danger">
              {error}
            </p>
          )}
          {confirm ? (
            <div className="space-y-3">
              <p>{confirm.message}</p>
              <Button onPress={() => setConfirm(undefined)}>取消</Button>{" "}
              <Button color="danger" onPress={() => void run(confirm.run)}>
                确认
              </Button>
            </div>
          ) : form ? (
            <div className="grid gap-3">
              <div className="text-sm">
                {form.row ? "编辑" : "保存"}
                {labels[form.asset.kind]} · 只保存素材，不包含原始文档
              </div>
              {form.asset.graphic && (
                <img
                  className="mx-auto max-h-32 bg-default-100 object-contain"
                  alt="素材预览"
                  src={form.asset.graphic.png}
                />
              )}
              <Input
                label="名称"
                maxLength={80}
                value={form.asset.name}
                onValueChange={(name) =>
                  setForm({ ...form, asset: { ...form.asset, name } })
                }
              />
              <Input
                label="标签"
                maxLength={160}
                value={form.asset.tags ?? ""}
                onValueChange={(tags) =>
                  setForm({ ...form, asset: { ...form.asset, tags } })
                }
              />
              {!form.row && !!activeCloud?.items.length && (
                <Select
                  label="保存方式"
                  selectedKeys={[String(form.target?.id ?? "new")]}
                  onSelectionChange={(keys) =>
                    setForm({
                      ...form,
                      target: activeCloud.items.find(
                        (i) => i.id === Number(Array.from(keys)[0]),
                      ),
                    })
                  }
                >
                  {[
                    <SelectItem key="new">新建素材</SelectItem>,
                    ...activeCloud.items
                      .filter((m) => m.kind === form.asset.kind)
                      .map((m) => (
                        <SelectItem key={m.id}>{`替换 · ${m.name}`}</SelectItem>
                      )),
                  ]}
                </Select>
              )}
              <div className="flex flex-wrap gap-2">
                <Button size="sm" onPress={() => setForm(undefined)}>
                  返回列表
                </Button>
                {!form.row && (
                  <Button
                    size="sm"
                    isDisabled={!form.asset.name.trim()}
                    onPress={() => {
                      setLocal((list) => [
                        body(form.asset),
                        ...list.filter(
                          (a) => a !== form.source || a.cloudId !== undefined,
                        ),
                      ]);
                      setForm(undefined);
                    }}
                  >
                    仅本次使用
                  </Button>
                )}
                <Button
                  size="sm"
                  color="primary"
                  isLoading={busy}
                  isDisabled={
                    !form.asset.name.trim() ||
                    (!activeCloud && (!form.row || form.row.meta.id > 0))
                  }
                  onPress={() => {
                    const save = () =>
                      store(
                        form.asset,
                        form.row?.meta ?? form.target,
                        form.source,
                      );
                    if (form.target)
                      setConfirm({
                        message: `确定替换「${form.target.name}」？旧内容无法恢复。`,
                        run: save,
                      });
                    else void run(save);
                  }}
                >
                  {form.row
                    ? "保存"
                    : form.target
                      ? "替换已有素材"
                      : "保存为新素材"}
                </Button>
                {form.row && error && (
                  <Button
                    size="sm"
                    onPress={() => setForm({ asset: form.asset })}
                  >
                    另存副本
                  </Button>
                )}
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-2">
                <Input
                  className="min-w-40 flex-1"
                  size="sm"
                  placeholder="搜索名称或标签"
                  aria-label="搜索素材"
                  value={query}
                  onValueChange={search}
                />
                <Select
                  className="w-36"
                  size="sm"
                  aria-label="排序"
                  selectedKeys={[sort]}
                  onSelectionChange={(k) => setSort(String(Array.from(k)[0]))}
                >
                  <SelectItem key="updated">最近更新</SelectItem>
                  <SelectItem key="recent">最近使用</SelectItem>
                  <SelectItem key="name">名称</SelectItem>
                </Select>
              </div>
              <div className="flex flex-wrap gap-1">
                {Object.entries({ all: "全部", ...labels }).map(
                  ([key, label]) => (
                    <Button
                      key={key}
                      size="sm"
                      variant="flat"
                      color={kind === key ? "primary" : "default"}
                      onPress={() => filter(key)}
                    >
                      {label}
                    </Button>
                  ),
                )}
                <Button
                  size="sm"
                  color={favorites ? "primary" : "default"}
                  onPress={() => toggle(!favorites)}
                >
                  只看收藏
                </Button>
                {!!ids.length && activeCloud && (
                  <Button
                    color="danger"
                    size="sm"
                    isDisabled={busy}
                    onPress={() =>
                      remove(
                        activeCloud.items.filter((m) => ids.includes(m.id)),
                      )
                    }
                  >
                    批量删除（{ids.length}）
                  </Button>
                )}
              </div>
              {!filtered.length && (
                <p className="py-6 text-center text-sm text-default-500">
                  {busy ? "正在加载…" : "暂无匹配素材"}
                </p>
              )}
              <div className="grid gap-2 sm:grid-cols-2">
                {filtered.map((row) => {
                  const { meta: m, asset: a } = row;
                  const cloudRow = m.id > 0;
                  return (
                    <div
                      key={m.id}
                      className="min-w-0 rounded-large border border-default-200 p-3 space-y-2"
                    >
                      <div className="flex items-center gap-2">
                        <div className="flex h-16 w-20 shrink-0 items-center justify-center overflow-hidden rounded-medium bg-default-100 p-1 sm:w-24">
                          <MaterialPreview
                            kind={m.kind}
                            src={
                              cloudRow && userId !== undefined
                                ? assetThumbnail(userId, m)
                                : a?.graphic?.png
                            }
                            text={a?.template?.text}
                          />
                        </div>
                        <div className="min-w-0 text-xs text-default-500">
                          <p className="text-sm font-semibold truncate text-foreground">
                            {m.name}
                          </p>
                          <div className="my-1 flex flex-wrap gap-1">
                            <Chip size="sm" variant="flat">
                              {labels[m.kind]}
                            </Chip>
                            <Chip
                              size="sm"
                              variant="flat"
                              color={cloudRow ? "primary" : "default"}
                            >
                              {cloudRow ? "私有云端" : "本次会话"}
                            </Chip>
                            {m.favorite && (
                              <Chip size="sm" variant="flat" color="warning">
                                收藏
                              </Chip>
                            )}
                            {row.recent !== undefined && cloudRow && (
                              <Chip size="sm" variant="flat">
                                最近用过
                              </Chip>
                            )}
                          </div>
                          <p className="truncate">{m.tags}</p>
                          {cloudRow && (
                            <p
                              title={`创建于 ${new Date(m.created_at).toLocaleString()}`}
                            >
                              更新于{" "}
                              {new Date(m.updated_at).toLocaleDateString()} ·{" "}
                              {size(m.size)}
                            </p>
                          )}
                        </div>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        <Button
                          size="sm"
                          color="primary"
                          isDisabled={busy}
                          onPress={() =>
                            void run(async () => {
                              const asset = await load(row);
                              onUse(asset);
                            })
                          }
                        >
                          使用
                        </Button>
                        <Button
                          size="sm"
                          variant="flat"
                          isDisabled={busy}
                          onPress={() =>
                            void run(async () =>
                              setForm({ row, asset: await load(row) }),
                            )
                          }
                        >
                          改名称 / 标签
                        </Button>
                        <Button
                          size="sm"
                          variant="flat"
                          isDisabled={busy}
                          onPress={() =>
                            void run(async () => {
                              const asset = await load(row);
                              if (asset.kind === "template") onUse(asset);
                              else onCreate(asset.kind, asset);
                            })
                          }
                        >
                          继续编辑
                        </Button>
                        <Button
                          size="sm"
                          variant="light"
                          isDisabled={busy}
                          onPress={() =>
                            void run(async () =>
                              store(
                                { ...(await load(row)), favorite: !m.favorite },
                                m,
                              ),
                            )
                          }
                        >
                          {m.favorite ? "取消收藏" : "收藏"}
                        </Button>
                        <Button
                          size="sm"
                          variant="light"
                          isDisabled={busy || (!cloudRow && !activeCloud)}
                          title={
                            !cloudRow && !activeCloud
                              ? "登录并连接云端后可保存"
                              : undefined
                          }
                          onPress={() =>
                            void run(async () =>
                              setForm({
                                source: cloudRow ? undefined : row.asset,
                                asset: {
                                  ...(await load(row)),
                                  name: cloudRow
                                    ? `${m.name.slice(0, 76)} 副本`
                                    : m.name,
                                },
                              }),
                            )
                          }
                        >
                          {cloudRow ? "复制" : "存到云端"}
                        </Button>
                        <Button
                          size="sm"
                          color="danger"
                          variant="light"
                          isDisabled={busy}
                          onPress={() => remove([m])}
                        >
                          删除
                        </Button>
                        {cloudRow && (
                          <Checkbox
                            size="sm"
                            isSelected={ids.includes(m.id)}
                            onValueChange={(ok) =>
                              setIds((old) =>
                                ok
                                  ? [...old, m.id]
                                  : old.filter((i) => i !== m.id),
                              )
                            }
                          >
                            批选
                          </Checkbox>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </ModalBody>
        <ModalFooter className="flex-wrap">
          {!form &&
            !confirm &&
            kinds.map((k) => (
              <Button
                key={k}
                size="sm"
                variant="flat"
                isDisabled={busy}
                onPress={() => onCreate(k)}
              >
                新建{labels[k]}
              </Button>
            ))}
          <Button size="sm" isDisabled={busy} onPress={onClose}>
            完成
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
