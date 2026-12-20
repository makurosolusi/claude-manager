// Wire shapes for the provider gateway (docs/plans/provider-gateway-t628.md §4): the Anthropic Messages request Claude
// Code sends, the OpenAI chat/completions shapes it is translated to, and the Anthropic answer sent back. Only the
// fields the translator reads or writes are declared; bodies come from JSON, so every reader stays defensive.

export interface AnthropicTextBlock { type: "text"; text: string; cache_control?: unknown }
export type AnthropicImageSource =
  | { type: "base64"; media_type: string; data: string }
  | { type: "url"; url: string };
export interface AnthropicImageBlock { type: "image"; source: AnthropicImageSource }
export interface AnthropicDocumentBlock { type: "document"; source?: unknown }
export interface AnthropicToolUseBlock { type: "tool_use"; id: string; name: string; input: unknown }
export interface AnthropicToolResultBlock {
  type: "tool_result";
  tool_use_id: string;
  content?: string | AnthropicBlock[];
  is_error?: boolean;
}
export interface AnthropicThinkingBlock { type: "thinking" | "redacted_thinking" }
export type AnthropicBlock =
  | AnthropicTextBlock
  | AnthropicImageBlock
  | AnthropicDocumentBlock
  | AnthropicToolUseBlock
  | AnthropicToolResultBlock
  | AnthropicThinkingBlock;

export interface AnthropicInMessage { role: "user" | "assistant"; content: string | AnthropicBlock[] }

/** A custom tool has no `type` (or "custom"); any other `type` is a server tool (web search and the like). */
export interface AnthropicTool { type?: string; name: string; description?: string; input_schema?: unknown }

export type AnthropicToolChoice =
  | { type: "auto" | "any" | "none"; disable_parallel_tool_use?: boolean }
  | { type: "tool"; name: string; disable_parallel_tool_use?: boolean };

export interface AnthropicRequest {
  model: string;
  messages: AnthropicInMessage[];
  system?: string | AnthropicTextBlock[];
  max_tokens?: number;
  stop_sequences?: string[];
  temperature?: number;
  top_p?: number;
  top_k?: number;
  stream?: boolean;
  tools?: AnthropicTool[];
  tool_choice?: AnthropicToolChoice;
  thinking?: unknown;
  /** Carries `effort` alongside adaptive thinking; never forwarded as is. */
  output_config?: unknown;
  metadata?: unknown;
}

export type OpenAIContentPart = { type: "text"; text: string } | { type: "image_url"; image_url: { url: string } };
export interface OpenAIToolCall { id: string; type: "function"; function: { name: string; arguments: string } }
export type OpenAIMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string | OpenAIContentPart[] }
  | { role: "assistant"; content: string | null; tool_calls?: OpenAIToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface OpenAITool { type: "function"; function: { name: string; description?: string; parameters: unknown } }
export type OpenAIToolChoice = "auto" | "required" | "none" | { type: "function"; function: { name: string } };

export interface OpenAIChatRequest {
  model: string;
  messages: OpenAIMessage[];
  tools?: OpenAITool[];
  tool_choice?: OpenAIToolChoice;
  parallel_tool_calls?: boolean;
  max_completion_tokens?: number;
  max_tokens?: number;
  stop?: string[];
  temperature?: number;
  top_p?: number;
  stream?: boolean;
  stream_options?: { include_usage: boolean };
  reasoning_effort?: OpenAIReasoningEffort;
}

export type OpenAIReasoningEffort = "low" | "medium" | "high";

export interface OpenAIUsage {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number } | null;
}

export interface OpenAIChatResponse {
  id?: string;
  choices?: {
    message?: {
      content?: string | null;
      tool_calls?: { id?: string; function?: { name?: string; arguments?: string } }[];
      function_call?: { name?: string; arguments?: string } | null;
    };
    finish_reason?: string | null;
  }[];
  usage?: OpenAIUsage | null;
}

/** One streamed chunk (`data:` line) of chat/completions with `stream: true`. */
export interface OpenAIStreamChunk {
  choices?: {
    delta?: {
      content?: string | null;
      tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[];
    };
    finish_reason?: string | null;
  }[];
  usage?: OpenAIUsage | null;
  error?: { code?: unknown; type?: string; message?: string } | null;
}

export type AnthropicStopReason = "end_turn" | "max_tokens" | "tool_use" | "refusal";

export interface AnthropicUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
}

export type AnthropicOutBlock =
  | { type: "text"; text: string }
  | { type: "tool_use"; id: string; name: string; input: Record<string, unknown> };

export interface AnthropicMessage {
  id: string;
  type: "message";
  role: "assistant";
  model: string;
  content: AnthropicOutBlock[];
  stop_reason: AnthropicStopReason;
  stop_sequence: null;
  usage: AnthropicUsage;
}

export type AnthropicErrorType =
  | "authentication_error"
  | "permission_error"
  | "billing_error"
  | "rate_limit_error"
  | "not_found_error"
  | "invalid_request_error"
  | "api_error"
  | "overloaded_error";

export interface AnthropicErrorBody { type: "error"; error: { type: AnthropicErrorType; message: string } }
