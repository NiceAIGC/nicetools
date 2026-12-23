import { json, toolApi } from "../../api/client";
import type { Asset, Kind } from "./layers";

export type AssetSummary = {
  id: number;
  version: number;
  kind: Kind;
  name: string;
  tags: string;
  favorite: boolean;
  size: number;
  created_at: string;
  updated_at: string;
};
export type AssetDetail = AssetSummary & Asset;
export type AssetList = {
  items: AssetSummary[];
  used: number;
  limit: number;
  owner: number;
};

const path = "/assets";

function assetBody({ name, kind, tags, favorite, graphic, template }: Asset) {
  return {
    name: name.trim(),
    kind,
    tags: tags?.trim(),
    favorite,
    graphic,
    template,
  };
}

const revisions = new WeakMap<Asset, number>();

export function materialFromDetail(item: AssetDetail): Asset {
  const asset = { ...assetBody(item), cloudId: item.id };
  revisions.set(asset, item.version);
  return asset;
}

export function matchesMaterialRevision(asset: Asset, meta: AssetSummary) {
  return asset.cloudId === meta.id && revisions.get(asset) === meta.version;
}

export const listAssets = (owner: number, signal?: AbortSignal) =>
  toolApi<AssetList>("doc-scan", `${path}?owner=${owner}`, { signal });
export const getAsset = (id: number, owner: number, signal?: AbortSignal) =>
  toolApi<AssetDetail>("doc-scan", `${path}/${id}?owner=${owner}`, { signal });
export const assetThumbnail = (owner: number, { id, version }: AssetSummary) =>
  `/api/tools/doc-scan${path}/${id}/thumbnail?owner=${owner}&version=${version}`;
export const createAsset = (
  asset: Asset,
  owner: number,
  signal?: AbortSignal,
) =>
  toolApi<AssetDetail>("doc-scan", `${path}?owner=${owner}`, {
    ...json("POST", assetBody(asset)),
    signal,
  });
export const updateAsset = (
  id: number,
  asset: Asset,
  version: number,
  owner: number,
  signal?: AbortSignal,
) =>
  toolApi<AssetDetail>("doc-scan", `${path}/${id}?owner=${owner}`, {
    ...json("PUT", { ...assetBody(asset), version }),
    signal,
  });
export const deleteAsset = (
  id: number,
  version: number,
  owner: number,
  signal?: AbortSignal,
) =>
  toolApi<void>("doc-scan", `${path}/${id}?owner=${owner}&version=${version}`, {
    method: "DELETE",
    signal,
  });
