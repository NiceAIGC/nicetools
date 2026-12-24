import { json, toolApi } from "../../api/client";

export const TOOL = "cloud-notes";

export interface UnlockInfo {
  token: string;
  expires_at: string;
}

export interface ShareInfo {
  exists: boolean;
  active: boolean;
  exhausted: boolean;
  expired: boolean;
  expires_at: string | null;
  max_reads: number;
  read_count: number;
  created_at: string | null;
  token?: string;
  password?: string;
}

export interface NoteSummary {
  id: number;
  title: string | null;
  preview: string | null;
  pinned: boolean;
  locked: boolean;
  size: number;
  version: number;
  expires_at: string | null;
  share: ShareInfo | null;
  created_at: string;
  updated_at: string;
}

export interface NoteDetail extends NoteSummary {
  content: string;
  unlock?: UnlockInfo;
}

export interface Policy {
  password_min: number;
  max_ttl_days: number;
  unlock_minutes: number;
  max_share_ttl_days: number;
  share_default_ttl_days: number;
  max_share_reads: number;
  share_default_reads: number;
}

export interface NotesList {
  items: NoteSummary[];
  used_notes: number;
  max_notes: number;
  used_bytes: number;
  max_bytes: number;
  note_bytes: number;
  policy: Policy;
}

export interface SharePutResult {
  token: string;
  share: ShareInfo;
}

export interface ShareOpenResult {
  title: string;
  content: string;
  created_at: string;
  expires_at: string | null;
  max_reads: number;
  read_count: number;
  reads_left: number;
}

export interface PatchBody {
  version: number;
  title?: string;
  content?: string;
  pinned?: boolean;
  expires_at?: string | null;
}

function auth(token?: string): Record<string, string> | undefined {
  return token ? { "X-Note-Unlock": token } : undefined;
}

export const listNotes = (signal?: AbortSignal) =>
  toolApi<NotesList>(TOOL, "/notes", { signal });

export const createNote = (
  body: { title: string; content: string; pinned: boolean; expires_at: string | null },
  signal?: AbortSignal,
) => toolApi<NoteDetail>(TOOL, "/notes", { ...json("POST", body), signal });

export const getNote = (id: number, token?: string, signal?: AbortSignal) =>
  toolApi<NoteDetail>(TOOL, `/notes/${id}`, { headers: auth(token), signal });

export const updateNote = (
  id: number,
  body: PatchBody,
  token?: string,
  signal?: AbortSignal,
) => toolApi<NoteDetail>(TOOL, `/notes/${id}`, { ...json("PATCH", body), headers: auth(token), signal });

export const deleteNote = (id: number, version: number, token?: string) =>
  toolApi<void>(TOOL, `/notes/${id}?version=${version}`, { method: "DELETE", headers: auth(token) });

export const unlockNote = (id: number, password: string) =>
  toolApi<{ unlock: UnlockInfo }>(TOOL, `/notes/${id}/unlock`, json("POST", { password }));

export const revokeUnlock = (id: number, token: string) =>
  toolApi<void>(TOOL, `/notes/${id}/unlock`, { method: "DELETE", headers: auth(token) });

export const setLock = (id: number, version: number, password: string, token?: string) =>
  toolApi<{ version: number; locked: boolean; unlock: UnlockInfo }>(
    TOOL,
    `/notes/${id}/lock`,
    { ...json("PUT", { version, password }), headers: auth(token) },
  );

export const removeLock = (id: number, version: number, token: string) =>
  toolApi<{ version: number; locked: boolean }>(TOOL, `/notes/${id}/lock?version=${version}`, {
    method: "DELETE",
    headers: auth(token),
  });

export const resetLock = (id: number, version: number, accountPassword: string) =>
  toolApi<{ version: number; locked: boolean }>(TOOL, `/notes/${id}/lock/reset`, json("POST", {
    version,
    account_password: accountPassword,
  }));

export const putShare = (
  id: number,
  body: { password?: string; expires_at: string | null; max_reads: number },
  token?: string,
) => toolApi<SharePutResult>(TOOL, `/notes/${id}/share`, { ...json("PUT", body), headers: auth(token) });

export const removeShare = (id: number) =>
  toolApi<void>(TOOL, `/notes/${id}/share`, { method: "DELETE" });

export const openShare = (token: string, password: string, signal?: AbortSignal) =>
  toolApi<ShareOpenResult>(TOOL, "/shares/open", { ...json("POST", { token, password }), signal });
