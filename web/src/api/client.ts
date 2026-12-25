import type {
  AddonsResponse,
  AiDiscoverResponse,
  AiSelectionInput,
  AiSelectResponse,
  AiTestResponse,
  ApprovalDecision,
  BootstrapResponse,
  ChatHistoryResponse,
  DoctorExportResponse,
  DoctorResponse,
  InviteResponse,
  LiveViewStatus,
  MemoryItem,
  MemoryListResponse,
  PeerItem,
  PeersResponse,
  PeerTrustLevel,
  RoutineItem,
  SafetyPreset,
  SchedulesResponse,
  SubBotItem,
  TelegramConnectResponse,
  TelegramStatusResponse,
  VaultEntry,
  VaultListResponse,
  WatcherItem,
  WhatsAppAccessPolicy,
  WhatsAppCodeResponse,
  WhatsAppQrResponse,
} from "./types";

let csrfToken = "";

export function setCsrfToken(token: string): void {
  csrfToken = token;
}

export function getCsrfToken(): string {
  return csrfToken;
}

export class ApiError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

async function parseErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: string; message?: string };
    if (typeof data.error === "string" && data.error.trim().length > 0) {
      return data.error;
    }
    if (typeof data.message === "string" && data.message.trim().length > 0) {
      return data.message;
    }
  } catch {
    // Fallback to plain text or status text
  }
  return res.statusText || `Request failed (${res.status})`;
}

async function apiGet<T>(path: string): Promise<T> {
  const res = await fetch(path, {
    method: "GET",
    headers: {
      Accept: "application/json",
    },
  });
  if (!res.ok) {
    throw new ApiError(await parseErrorMessage(res), res.status);
  }
  return (await res.json()) as T;
}

async function apiMutate<T>(
  method: "POST" | "PUT" | "DELETE",
  path: string,
  body?: unknown,
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "X-CSRF-Token": csrfToken,
  };

  const res = await fetch(path, {
    method,
    headers,
    body: JSON.stringify(body ?? {}),
  });

  if (!res.ok) {
    throw new ApiError(await parseErrorMessage(res), res.status);
  }

  const text = await res.text();
  if (!text) {
    return {} as T;
  }
  return JSON.parse(text) as T;
}

export const api = {
  async bootstrap(): Promise<BootstrapResponse> {
    const data = await apiGet<BootstrapResponse>("/api/bootstrap");
    if (data.csrf_token) {
      setCsrfToken(data.csrf_token);
    }
    return data;
  },

  // AI discovery and selection
  discoverAi(): Promise<AiDiscoverResponse> {
    return apiGet<AiDiscoverResponse>("/api/ai/discover");
  },

  testAiTool(toolId: string): Promise<AiTestResponse> {
    return apiMutate<AiTestResponse>("POST", "/api/ai/test-tool", {
      tool_id: toolId,
    });
  },

  testAiKey(payload: {
    provider: string;
    api_key: string;
    model?: string;
  }): Promise<AiTestResponse> {
    return apiMutate<AiTestResponse>("POST", "/api/ai/test-key", payload);
  },

  selectAi(payload: {
    primary_ai: AiSelectionInput;
    backup_ai?: AiSelectionInput | null;
    clear_backup?: boolean;
  }): Promise<AiSelectResponse> {
    return apiMutate<AiSelectResponse>("POST", "/api/ai/select", payload);
  },

  // WhatsApp
  getWhatsAppStatus(): Promise<{
    state: string;
    connected: boolean;
    phone?: string;
    qr_svg?: string;
    expires_in_seconds?: number;
    pairing_code?: string;
    last_error?: string;
  }> {
    return apiGet("/api/channels/whatsapp/status");
  },

  startWhatsAppQr(): Promise<WhatsAppQrResponse> {
    return apiMutate<WhatsAppQrResponse>("POST", "/api/channels/whatsapp/start-qr");
  },

  disconnectWhatsApp(): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>("POST", "/api/channels/whatsapp/disconnect");
  },

  startWhatsAppCode(payload: {
    country_code: string;
    phone_number: string;
  }): Promise<WhatsAppCodeResponse> {
    return apiMutate<WhatsAppCodeResponse>(
      "POST",
      "/api/channels/whatsapp/start-code",
      payload,
    );
  },

  updateWhatsAppAccess(payload: {
    policy: WhatsAppAccessPolicy;
    allowed_contacts?: string[];
  }): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>(
      "POST",
      "/api/channels/whatsapp/access",
      payload,
    );
  },

  approveWhatsAppSender(payload: {
    sender_id: string;
    decision: "approve" | "ignore";
  }): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>(
      "POST",
      "/api/channels/whatsapp/approve-sender",
      payload,
    );
  },

  // Telegram
  connectTelegram(botfatherReply: string): Promise<TelegramConnectResponse> {
    return apiMutate<TelegramConnectResponse>(
      "POST",
      "/api/channels/telegram/connect",
      { botfather_reply: botfatherReply },
    );
  },

  getTelegramStatus(): Promise<TelegramStatusResponse> {
    return apiGet<TelegramStatusResponse>("/api/channels/telegram/status");
  },

  disconnectTelegram(): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>("POST", "/api/channels/telegram/disconnect");
  },

  // Setup wizard
  completeSetup(): Promise<{ ok: boolean; setup_complete: boolean }> {
    return apiMutate<{ ok: boolean; setup_complete: boolean }>(
      "POST",
      "/api/setup/complete",
    );
  },

  // Chat
  getChatHistory(conversationId = "main"): Promise<ChatHistoryResponse> {
    const q = encodeURIComponent(conversationId);
    return apiGet<ChatHistoryResponse>(`/api/chat/history?conversation_id=${q}`);
  },

  recoverChat(payload: {
    conversation_id: string;
    run_id: string;
    action: "resume" | "cancel";
  }): Promise<{ ok: boolean; message?: string }> {
    return apiMutate<{ ok: boolean; message?: string }>(
      "POST",
      "/api/chat/recover",
      payload,
    );
  },

  stopChat(payload: {
    conversation_id: string;
    run_id?: string;
  }): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>("POST", "/api/chat/stop", payload);
  },

  decideApproval(
    approvalId: string,
    decision: ApprovalDecision,
  ): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>(
      "POST",
      `/api/approvals/${encodeURIComponent(approvalId)}`,
      { decision },
    );
  },

  // Schedules
  getSchedules(): Promise<SchedulesResponse> {
    return apiGet<SchedulesResponse>("/api/schedules");
  },

  addRoutine(payload: {
    name: string;
    schedule: string;
    prompt: string;
    timezone?: string;
  }): Promise<{ routine?: RoutineItem; ok?: boolean }> {
    return apiMutate<{ routine?: RoutineItem; ok?: boolean }>(
      "POST",
      "/api/schedules/routine",
      payload,
    );
  },

  addWatcher(payload: {
    name: string;
    target: string;
    interval: string;
    action: string;
  }): Promise<{ watcher?: WatcherItem; ok?: boolean }> {
    return apiMutate<{ watcher?: WatcherItem; ok?: boolean }>(
      "POST",
      "/api/schedules/watcher",
      payload,
    );
  },

  deleteSchedule(
    kind: "routine" | "watcher" | "task",
    id: string,
  ): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>(
      "DELETE",
      `/api/schedules/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`,
    );
  },

  // Friends & Bots
  getPeers(): Promise<PeersResponse> {
    return apiGet<PeersResponse>("/api/peers");
  },

  createPeerInvite(label: string, online: boolean, auto_reply: boolean): Promise<InviteResponse> {
    return apiMutate<InviteResponse>("POST", "/api/peers/invite", {
      label: label?.trim() || undefined, online, auto_reply,
    });
  },

  acceptPeerInvite(payload: {
    auto_reply: boolean;
    invite_code: string;
    nickname?: string;
  }): Promise<{ peer?: PeerItem; ok?: boolean }> {
    return apiMutate<{ peer?: PeerItem; ok?: boolean }>(
      "POST",
      "/api/peers/accept",
      payload,
    );
  },

  updatePeerTrust(
    peerId: string,
    payload: { trust_level: PeerTrustLevel; paused?: boolean },
  ): Promise<{ ok: boolean; peer?: PeerItem }> {
    return apiMutate<{ ok: boolean; peer?: PeerItem }>(
      "POST",
      `/api/peers/${encodeURIComponent(peerId)}/trust`,
      payload,
    );
  },

  revokePeer(peerId: string): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>(
      "DELETE",
      `/api/peers/${encodeURIComponent(peerId)}`,
    );
  },

  sendPeerMessage(
    peerId: string,
    payload: { message: string; notify?: string[] },
  ): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>(
      "POST",
      `/api/peers/${encodeURIComponent(peerId)}/send`,
      payload,
    );
  },

  addSubBot(payload: {
    name: string;
    specialty: string;
    instructions: string;
    model?: string;
  }): Promise<{ sub_bot?: SubBotItem; ok?: boolean }> {
    return apiMutate<{ sub_bot?: SubBotItem; ok?: boolean }>(
      "POST",
      "/api/peers/sub-bot",
      payload,
    );
  },

  deleteSubBot(id: string): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>(
      "DELETE",
      `/api/peers/sub-bot/${encodeURIComponent(id)}`,
    );
  },

  // Memory & Vault
  getMemories(query = ""): Promise<MemoryListResponse> {
    const q = encodeURIComponent(query);
    return apiGet<MemoryListResponse>(`/api/memory?q=${q}`);
  },

  addMemory(payload: {
    content: string;
    category?: string;
  }): Promise<{ item?: MemoryItem; ok?: boolean }> {
    return apiMutate<{ item?: MemoryItem; ok?: boolean }>(
      "POST",
      "/api/memory",
      payload,
    );
  },

  deleteMemory(id: string): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>(
      "DELETE",
      `/api/memory/${encodeURIComponent(id)}`,
    );
  },

  getVault(): Promise<VaultListResponse> {
    return apiGet<VaultListResponse>("/api/vault");
  },

  addVaultEntry(payload: {
    domain: string;
    label: string;
    username: string;
    password: string;
  }): Promise<{ item?: VaultEntry; ok?: boolean }> {
    return apiMutate<{ item?: VaultEntry; ok?: boolean }>(
      "POST",
      "/api/vault",
      payload,
    );
  },

  deleteVaultEntry(id: string): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>(
      "DELETE",
      `/api/vault/${encodeURIComponent(id)}`,
    );
  },

  // Safety & Add-ons
  setSafetyPreset(preset: SafetyPreset): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>("POST", "/api/safety/preset", {
      preset,
    });
  },

  getAddons(): Promise<AddonsResponse> {
    return apiGet<AddonsResponse>("/api/addons");
  },

  toggleAddon(id: string, enabled: boolean): Promise<{ ok: boolean }> {
    return apiMutate<{ ok: boolean }>("POST", "/api/addons/toggle", {
      id,
      enabled,
    });
  },

  // Health Doctor
  getDoctor(): Promise<DoctorResponse> {
    return apiGet<DoctorResponse>("/api/doctor");
  },

  createDoctorBackup(): Promise<{ ok: boolean; message?: string }> {
    return apiMutate<{ ok: boolean; message?: string }>("POST", "/api/doctor/backup");
  },

  exportDoctorReport(): Promise<DoctorExportResponse> {
    return apiMutate<DoctorExportResponse>("POST", "/api/doctor/export");
  },

  // Live View
  getLiveView(): Promise<LiveViewStatus> {
    return apiGet<LiveViewStatus>("/api/sandbox/live-view");
  },

  setLiveViewMode(mode: "watch" | "control" | "stop"): Promise<LiveViewStatus> {
    return apiMutate<LiveViewStatus>("POST", "/api/sandbox/live-view/mode", {
      mode,
    });
  },
};
