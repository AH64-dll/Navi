export type NavSection =
  | "chat"
  | "connections"
  | "schedules"
  | "friends"
  | "memory"
  | "addons";

export type HealthLevel = "green" | "yellow" | "red";

export type WhatsAppAccessPolicy =
  | "just_me"
  | "selected_contacts"
  | "approve_unknown";

export type PeerTrustLevel = "ask" | "limited" | "trusted";

export type SafetyPreset =
  | "safe_default"
  | "ask_before_acting"
  | "trusted_workspace";

export type LiveViewMode = "watch" | "control" | "stopped";

export interface AiSelection {
  kind: "tool" | "api_key";
  id: string;
  label: string;
  provider?: string;
  model?: string;
}

export interface AiSelectionInput {
  kind: "tool" | "api_key";
  tool_id?: string;
  provider?: string;
  api_key?: string;
  model?: string;
  label?: string;
}

export interface PendingSender {
  id: string;
  display_name: string;
  phone_preview?: string;
  last_message_preview?: string;
  requested_at?: string;
}

export interface ChannelStatus {
  connected: boolean;
  label?: string;
  account_name?: string;
  bot_username?: string;
  access_policy?: WhatsAppAccessPolicy;
  allowed_contacts?: string[];
  pending_senders?: PendingSender[];
}

export interface DoctorSummary {
  status: HealthLevel;
  issues_count: number;
  headline?: string;
}

export interface BootstrapResponse {
  csrf_token: string;
  version: string;
  setup_complete: boolean;
  active_port: number;
  primary_ai: AiSelection | null;
  backup_ai: AiSelection | null;
  channels: {
    whatsapp: ChannelStatus;
    telegram: ChannelStatus;
  };
  doctor_summary: DoctorSummary;
}

export interface DiscoveredAiTool {
  id: string;
  name: string;
  detected: boolean;
  ready: boolean;
  summary: string;
  version?: string;
  default_model?: string;
}

export interface AiDiscoverResponse {
  tools: DiscoveredAiTool[];
}

export interface AiTestResponse {
  ok: boolean;
  message: string;
  latency_ms?: number;
  detected_provider?: string;
}

export interface AiSelectResponse {
  ok: boolean;
  primary_ai: AiSelection | null;
  backup_ai: AiSelection | null;
}

export interface WhatsAppQrResponse {
  qr_svg: string;
  expires_in_seconds?: number;
  connected?: boolean;
  message?: string;
}

export interface WhatsAppCodeResponse {
  pairing_code: string;
  expires_in_seconds?: number;
  message?: string;
}

export interface TelegramConnectResponse {
  bot_username: string;
  claim_url: string;
  claim_qr_svg: string;
  connected?: boolean;
  message?: string;
}

export interface TelegramStatusResponse {
  connected: boolean;
  bot_username?: string;
  linked_account?: string;
  message?: string;
}

export interface InterruptedRun {
  run_id: string;
  started_at?: string;
  summary: string;
}

export type ApprovalDecision = "allow_once" | "allow_always" | "deny";

export interface ApprovalCardData {
  kind: "approval_card";
  id: string;
  title: string;
  summary: string;
  action_preview?: string;
  decision?: ApprovalDecision;
}

export interface QuestionCardData {
  kind: "question_card";
  id: string;
  question: string;
  options: string[];
  allow_custom?: boolean;
  answered?: string;
}

export interface SetupCardData {
  kind: "setup_card";
  id: string;
  title: string;
  description: string;
  target: "connections" | "wizard" | "addons";
  cta_label?: string;
}

export interface LiveViewCardData {
  kind: "live_view_card";
  id: string;
  title: string;
  description: string;
  active?: boolean;
}

export type ChatCard =
  | ApprovalCardData
  | QuestionCardData
  | SetupCardData
  | LiveViewCardData;

export interface ChatMessage {
  id: string;
  role: "user" | "assistant" | "system";
  content: string;
  created_at?: string;
  streaming?: boolean;
  card?: ChatCard;
}

export interface ChatHistoryResponse {
  conversation_id: string;
  messages: ChatMessage[];
  interrupted_runs: InterruptedRun[];
}

export interface RoutineItem {
  id: string;
  name: string;
  schedule: string;
  prompt: string;
  enabled: boolean;
  next_run?: string;
}

export interface WatcherItem {
  id: string;
  name: string;
  target: string;
  interval: string;
  action: string;
  enabled: boolean;
  last_checked?: string;
}

export interface ActiveTaskItem {
  id: string;
  name: string;
  status: string;
  started_at?: string;
}

export interface SchedulesResponse {
  routines: RoutineItem[];
  watchers: WatcherItem[];
  active_tasks: ActiveTaskItem[];
}

export interface PeerItem {
  messages?: { id: string; role: "user" | "bot" | "peer"; content: string; created_at: string }[];
  relay?: "remote" | "local";
  id: string;
  name: string;
  status: "online" | "connecting" | "offline" | "paused" | "pending";
  trust_level: PeerTrustLevel;
  paused?: boolean;
  last_seen?: string;
  last_error?: string;
}

export interface SubBotItem {
  id: string;
  name: string;
  specialty: string;
  instructions: string;
  model?: string;
}

export interface PeersResponse {
  text_model_available: boolean;
  peers: PeerItem[];
  sub_bots: SubBotItem[];
}

export interface InviteResponse {
  peer_id: string;
  invite_code: string;
  expires_at?: string;
}

export interface MemoryItem {
  id: string;
  content: string;
  category?: string;
  created_at?: string;
}

export interface MemoryListResponse {
  items: MemoryItem[];
}

export interface VaultEntry {
  id: string;
  domain: string;
  label: string;
  username: string;
  updated_at?: string;
}

export interface VaultListResponse {
  items: VaultEntry[];
}

export interface AddonItem {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  status?: string;
}

export interface AddonsResponse {
  safety_preset?: SafetyPreset;
  addons: AddonItem[];
}

export interface DoctorCheck {
  id: string;
  title: string;
  level: HealthLevel;
  what_happened: string;
  why: string;
  fix_command?: string;
  fix_label?: string;
  fix_action?: string;
}

export interface DoctorResponse {
  overall: HealthLevel;
  checked_at?: string;
  checks: DoctorCheck[];
}

export interface DoctorExportResponse {
  filename?: string;
  report: string;
}

export interface LiveViewStatus {
  active: boolean;
  mode: LiveViewMode;
  preview_url?: string;
  snapshot_url?: string;
  status_text?: string;
  active_app?: string;
}

export interface StreamEvent {
  type: string;
  runId?: string;
  messageId?: string;
  delta?: string;
  name?: string;
  value?: Record<string, unknown>;
  message?: string;
  status?: string;
}
