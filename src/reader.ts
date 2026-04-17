import * as fs from "fs";
import * as readline from "readline";
import type { FormattedMessage } from "./types.js";

export function formatAssistantContent(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return String(content);
  const parts: string[] = [];
  for (const block of content) {
    if (block.type === "text" && block.text) parts.push(block.text);
    else if (block.type === "tool_use" && block.name) parts.push(`[Tool: ${block.name}]`);
  }
  return parts.join("\n");
}

export function extractUserText(content: unknown): string | null {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const hasToolResult = content.some((b: any) => b.type === "tool_result");
    if (hasToolResult) return null;
    const texts = content.filter((b: any) => b.type === "text").map((b: any) => b.text);
    return texts.length > 0 ? texts.join("\n") : null;
  }
  return null;
}

export function extractToolUses(content: unknown): { name: string; input: any }[] {
  if (!Array.isArray(content)) return [];
  return content
    .filter((b: any) => b.type === "tool_use")
    .map((b: any) => ({ name: b.name, input: b.input }));
}

export async function streamJsonlMessages(
  filePath: string,
  callback: (line: any) => boolean | void,
): Promise<void> {
  if (!fs.existsSync(filePath)) return;
  let stream: fs.ReadStream | null = null;
  try {
    stream = fs.createReadStream(filePath, { encoding: "utf-8" });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    for await (const line of rl) {
      if (!line.trim()) continue;
      try {
        const parsed = JSON.parse(line);
        if (callback(parsed) === true) {
          rl.close();
          stream.destroy();
          break;
        }
      } catch { /* skip malformed lines — self-healing */ }
    }
  } catch {
    /* graceful degradation: file unreadable, skip it */
  }
}

export async function readConversation(
  filePath: string,
  messageLimit?: number,
): Promise<FormattedMessage[]> {
  const messages: FormattedMessage[] = [];
  if (!filePath || !fs.existsSync(filePath)) return messages;

  await streamJsonlMessages(filePath, (line) => {
    if (messageLimit && messages.length >= messageLimit) return true;

    if (line.type === "user" && line.message?.role === "user") {
      const text = extractUserText(line.message.content);
      if (text) {
        messages.push({
          role: "user",
          content: text,
          timestamp: line._audit_timestamp || line.timestamp,
        });
      }
    } else if (line.type === "assistant" && line.message?.role === "assistant") {
      const text = formatAssistantContent(line.message.content);
      if (text) {
        messages.push({
          role: "assistant",
          content: text,
          timestamp: line._audit_timestamp || line.timestamp,
        });
      }
    }
  });

  return messages;
}
