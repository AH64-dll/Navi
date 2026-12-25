import { ApiError, getCsrfToken } from "./client";
import type { StreamEvent } from "./types";

export interface RunChatOptions {
  conversationId: string;
  message: string;
  signal?: AbortSignal;
  onEvent: (event: StreamEvent) => void;
}

function dispatchRawFrame(
  rawFrame: string,
  onEvent: (event: StreamEvent) => void,
): void {
  const lines = rawFrame.split(/\r?\n/);
  let eventName = "";
  const dataLines: string[] = [];

  for (const line of lines) {
    if (!line || line.startsWith(":")) {
      continue;
    }
    if (line.startsWith("event:")) {
      eventName = line.slice(6).trim();
    } else if (line.startsWith("data:")) {
      dataLines.push(line.slice(5).trimStart());
    }
  }

  if (dataLines.length === 0) {
    return;
  }

  const payloadText = dataLines.join("\n").trim();
  if (!payloadText || payloadText === "[DONE]") {
    return;
  }

  try {
    const parsed = JSON.parse(payloadText) as Record<string, unknown>;
    const type =
      typeof parsed.type === "string" ? parsed.type : eventName || "MESSAGE";

    const event: StreamEvent = {
      type,
      runId:
        typeof parsed.runId === "string"
          ? parsed.runId
          : typeof parsed.run_id === "string"
            ? parsed.run_id
            : undefined,
      messageId:
        typeof parsed.messageId === "string"
          ? parsed.messageId
          : typeof parsed.message_id === "string"
            ? parsed.message_id
            : undefined,
      delta:
        typeof parsed.delta === "string"
          ? parsed.delta
          : typeof parsed.content === "string"
            ? parsed.content
            : undefined,
      name: typeof parsed.name === "string" ? parsed.name : undefined,
      value:
        parsed.value && typeof parsed.value === "object"
          ? (parsed.value as Record<string, unknown>)
          : undefined,
      message: typeof parsed.message === "string" ? parsed.message : undefined,
      status: typeof parsed.status === "string" ? parsed.status : undefined,
    };

    // Handle STATE_DELTA patches or plain status objects
    if (type === "STATE_DELTA" && !event.status) {
      if (Array.isArray(parsed.delta)) {
        for (const op of parsed.delta) {
          if (
            op &&
            typeof op === "object" &&
            typeof (op as Record<string, unknown>).value === "string"
          ) {
            event.status = (op as Record<string, unknown>).value as string;
          }
        }
      } else if (
        parsed.state &&
        typeof parsed.state === "object" &&
        typeof (parsed.state as Record<string, unknown>).status === "string"
      ) {
        event.status = (parsed.state as Record<string, unknown>)
          .status as string;
      }
    }

    onEvent(event);
  } catch {
    // Ignore malformed partial JSON frames gracefully
  }
}

export async function streamChatRun(options: RunChatOptions): Promise<void> {
  const res = await fetch("/api/ag-ui/run", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "text/event-stream",
      "X-CSRF-Token": getCsrfToken(),
    },
    body: JSON.stringify({
      conversation_id: options.conversationId,
      message: options.message,
      messages: [{ role: "user", content: options.message }],
    }),
    signal: options.signal,
  });

  if (!res.ok) {
    let errorMessage = res.statusText || `Request failed (${res.status})`;
    try {
      const errData = (await res.json()) as {
        error?: string;
        message?: string;
      };
      if (errData.error) errorMessage = errData.error;
      else if (errData.message) errorMessage = errData.message;
    } catch {
      // keep default errorMessage
    }
    throw new ApiError(errorMessage, res.status);
  }

  if (!res.body) {
    throw new Error("Live response stream is unavailable.");
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() ?? "";
      for (const frame of frames) {
        dispatchRawFrame(frame, options.onEvent);
      }
    }

    buffer += decoder.decode();
    if (buffer.trim()) {
      dispatchRawFrame(buffer, options.onEvent);
    }
  } finally {
    reader.releaseLock();
  }
}
