import { useEffect, useRef, useState } from "react";
import type { MutableRefObject } from "react";
import { Button, addToast } from "@heroui/react";
import {
  assetThumbnail,
  getAsset,
  listAssets,
  materialFromDetail,
  matchesMaterialRevision,
} from "./api";
import type { AssetSummary } from "./api";
import type { Asset, Kind } from "./layers";

export const materialLabels: Record<Kind, string> = {
  signature: "签名",
  stamp: "印章",
  image: "图片水印",
  template: "水印模板",
};

export function MaterialPreview({
  kind,
  src,
  text,
}: {
  kind: Kind;
  src?: string;
  text?: string;
}) {
  const [failed, setFailed] = useState<string>();
  if (!src || src === failed)
    return (
      <span className="line-clamp-2 break-all px-1 text-center text-xs text-default-600">
        {text || materialLabels[kind]}
      </span>
    );
  return (
    <img
      src={src}
      alt=""
      className="h-full w-full object-contain"
      loading="lazy"
      decoding="async"
      draggable={false}
      onError={() => setFailed(src)}
    />
  );
}

type Props = {
  userId: number | undefined;
  local: Asset[];
  onUse: (asset: Asset) => void;
  dragAsset: MutableRefObject<Asset | undefined>;
  refreshKey: number;
  watermark: boolean;
};

type Entry = { asset?: Asset; meta?: AssetSummary };

export function Shelf(props: Props) {
  return <AccountShelf key={props.userId ?? "guest"} {...props} />;
}

function AccountShelf({
  userId,
  local,
  onUse,
  dragAsset,
  refreshKey,
  watermark,
}: Props) {
  const [cloud, setCloud] = useState<AssetSummary[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState<number>();
  const [retry, setRetry] = useState(0);
  const request = useRef<AbortController>();
  const currentDrag = useRef<Asset>();
  const [prepared, setPrepared] = useState<Asset>();

  useEffect(() => {
    if (userId === undefined) return;
    const controller = new AbortController();
    setError("");
    void listAssets(userId, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        if (data.owner !== userId) throw new Error("账号已切换");
        setCloud(data.items);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setCloud([]);
        setError("暂时无法加载云端收藏");
      });
    return () => controller.abort();
  }, [userId, refreshKey, retry]);

  useEffect(
    () => () => {
      request.current?.abort();
      if (dragAsset.current === currentDrag.current)
        dragAsset.current = undefined;
    },
    [dragAsset],
  );

  const kinds: readonly Kind[] = watermark
    ? ["image", "template"]
    : ["signature", "stamp"];
  const byId = new Map(cloud.map((meta) => [meta.id, meta]));
  const recents: Entry[] = [];
  const seen = new Set<number>();
  for (const asset of local) {
    if (!kinds.includes(asset.kind)) continue;
    if (asset.cloudId === undefined) {
      recents.push({ asset });
    } else {
      const meta = byId.get(asset.cloudId);
      if (!meta || seen.has(meta.id)) continue;
      seen.add(meta.id);
      recents.push({ asset, meta });
    }
  }
  const favorites: Entry[] = cloud
    .filter(
      (meta) =>
        meta.favorite && kinds.includes(meta.kind) && !seen.has(meta.id),
    )
    .map((meta) => ({ meta }));
  const older = recents.slice(3);
  const entries = [
    ...recents.slice(0, 3),
    ...older.filter(({ asset, meta }) => meta?.favorite ?? asset?.favorite),
    ...favorites.slice(0, 6),
    ...older.filter(({ asset, meta }) => !(meta?.favorite ?? asset?.favorite)),
  ].slice(0, 6);

  async function fetchAsset(meta: AssetSummary, use: boolean) {
    if (userId === undefined || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setLoading(meta.id);
    try {
      const item = await getAsset(meta.id, userId, controller.signal);
      if (controller.signal.aborted) return;
      if (item.version !== meta.version) {
        setRetry((n) => n + 1);
        throw new Error("素材已更新，请重试");
      }
      const asset = materialFromDetail(item);
      if (use) onUse(asset);
      else setPrepared(asset);
    } catch (e) {
      if (!controller.signal.aborted)
        addToast({
          title: e instanceof Error ? e.message : "无法打开素材，请重试",
          color: "warning",
        });
    } finally {
      request.current = undefined;
      if (!controller.signal.aborted) setLoading(undefined);
    }
  }

  if (!entries.length && !error) return null;
  return (
    <section aria-label="快捷素材" className="min-w-0 space-y-1">
      {!!entries.length && (
        <>
          <p className="text-xs font-medium text-default-600">最近使用与收藏</p>
          <div className="flex gap-1.5 overflow-x-auto p-1">
            {entries.map(({ asset, meta }, i) => {
              const item = meta ?? asset!;
              const ready =
                !meta || (asset && matchesMaterialRevision(asset, meta))
                  ? asset
                  : prepared && matchesMaterialRevision(prepared, meta)
                    ? prepared
                    : undefined;
              return (
                <div
                  key={meta?.id ?? `local-${i}`}
                  className="w-[5.5rem] shrink-0"
                >
                  <Button
                    type="button"
                    variant="flat"
                    aria-label={`使用${materialLabels[item.kind]}「${item.name}」`}
                    title={
                      ready ? `${item.name} · 点击使用或拖到页面` : item.name
                    }
                    className="h-auto w-full min-w-0 flex-col gap-1 px-1.5 py-1.5"
                    isLoading={loading !== undefined && loading === meta?.id}
                    isDisabled={loading !== undefined && loading !== meta?.id}
                    onPress={() => {
                      if (ready) onUse(ready);
                      else if (meta) void fetchAsset(meta, true);
                    }}
                    draggable={!!ready}
                    onDragStart={(e) => {
                      if (!ready) {
                        e.preventDefault();
                        return;
                      }
                      e.dataTransfer.clearData();
                      e.dataTransfer.setData(
                        "application/x-nice-material",
                        "1",
                      );
                      e.dataTransfer.effectAllowed = "copy";
                      currentDrag.current = ready;
                      dragAsset.current = ready;
                    }}
                    onDragEnd={() => {
                      if (dragAsset.current === currentDrag.current)
                        dragAsset.current = undefined;
                      currentDrag.current = undefined;
                    }}
                  >
                    <span className="block h-9 w-full overflow-hidden rounded-small bg-background p-0.5">
                      <MaterialPreview
                        kind={item.kind}
                        src={
                          meta && userId !== undefined
                            ? assetThumbnail(userId, meta)
                            : asset?.graphic?.png
                        }
                        text={meta ? undefined : asset?.template?.text}
                      />
                    </span>
                    <span className="w-full truncate text-xs">{item.name}</span>
                  </Button>
                  {!ready && meta && (
                    <Button
                      size="sm"
                      variant="light"
                      className="h-6 w-full min-w-0 px-0 text-xs"
                      isDisabled={loading !== undefined}
                      aria-label={`准备拖放「${item.name}」`}
                      onPress={() => void fetchAsset(meta, false)}
                    >
                      准备拖放
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
        </>
      )}
      {error && (
        <div
          role="status"
          className="flex items-center gap-1 text-xs text-default-600"
        >
          {error}
          <Button
            size="sm"
            variant="light"
            onPress={() => setRetry((n) => n + 1)}
          >
            重试
          </Button>
        </div>
      )}
    </section>
  );
}
