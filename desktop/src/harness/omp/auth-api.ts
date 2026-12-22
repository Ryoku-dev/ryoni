export interface OmpAuthMethod {
  id: string;
  name: string;
  available: boolean;
  authenticated: boolean;
  kind: "browser" | "key" | "native";
  credentialProvider: string;
}

export interface OmpAuthAccount {
  credentialId: number;
  provider: string;
  label: string;
  detail?: string;
  type: "api_key" | "oauth";
  active: boolean;
}

export interface OmpAuthFlow {
  id: string;
  providerId: string;
  status: "starting" | "waiting" | "connected" | "cancelled" | "error";
  browserUrl?: string;
  instructions?: string;
  prompt?: { id: string; label: string; placeholder?: string };
  message?: string;
}

export type OmpAuthRequest =
  | { op: "omp-auth-catalog" | "omp-auth-import" }
  | { op: "omp-auth-start" | "omp-auth-accounts"; providerId: string }
  | { op: "omp-auth-status" | "omp-auth-cancel"; flowId: string }
  | { op: "omp-auth-answer"; flowId: string; promptId: string; value: string }
  | OmpProviderAddRequest
  | { op: "omp-auth-key"; providerId: string; apiKey: string }
  | { op: "omp-auth-remove"; providerId: string; credentialId: number };

export type OmpProviderApi = "openai-completions" | "openai-responses" | "anthropic-messages";

export interface OmpProviderAddRequest {
  op: "omp-auth-provider-add";
  providerId: string;
  baseUrl: string;
  api: OmpProviderApi;
  modelId: string;
}

export interface OmpAuthReply {
  ompAuthMethods?: OmpAuthMethod[];
  ompAuthFlow?: OmpAuthFlow;
  ompAuthAccounts?: OmpAuthAccount[];
  ompAuthNotice?: string;
}
