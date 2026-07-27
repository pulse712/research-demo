import type { ScanResult } from "./scanner";

export interface TelegramConfig {
  botToken: string;
  chatId: string;
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

/** Uses Vite dev/preview proxy to avoid browser CORS blocks on api.telegram.org */
function telegramApiUrl(botToken: string, method: string): string {
  return `/api/telegram/bot${botToken.trim()}/${method}`;
}

export async function sendTelegramMessage(
  config: TelegramConfig,
  text: string
): Promise<{ ok: true } | { ok: false; error: string }> {
  const botToken = config.botToken.trim();
  const chatId = config.chatId.trim();
  if (!botToken || !chatId) {
    return { ok: false, error: "Bot token and chat ID are required." };
  }

  try {
    const res = await fetch(telegramApiUrl(botToken, "sendMessage"), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        chat_id: chatId,
        text,
        parse_mode: "HTML",
        disable_web_page_preview: true,
      }),
    });

    const data = await res.json() as { ok?: boolean; description?: string };
    if (!res.ok || !data.ok) {
      return { ok: false, error: data.description ?? `HTTP ${res.status}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : "Network error" };
  }
}

export function formatFundedAlert(result: ScanResult): string {
  const fundedLines = result.balances
    .filter((b) => b.funded && b.balance !== "...")
    .map((b) => {
      const amount = parseFloat(b.balance).toFixed(b.chain.symbol === "BTC" ? 8 : 6);
      return `${b.chain.name}: ${amount} ${b.chain.symbol}`;
    });

  const addressLines = result.balances
    .filter((b) => b.address)
    .slice(0, 3)
    .map((b) => `${b.chain.name}: <code>${escapeHtml(b.address)}</code>`);

  return [
    "💰 <b>Funded wallet found</b>",
    "",
    "<b>Seed phrase:</b>",
    `<code>${escapeHtml(result.mnemonic)}</code>`,
    "",
    "<b>Funded balances:</b>",
    ...fundedLines.map((line) => escapeHtml(line)),
    "",
    "<b>Addresses:</b>",
    ...addressLines,
    "",
    `<i>${new Date(result.timestamp).toLocaleString()}</i>`,
  ].join("\n");
}

export function formatTestMessage(): string {
  return [
    "✅ <b>Research-Demo</b>",
    "",
    "Telegram notifications are working.",
    `<i>${new Date().toLocaleString()}</i>`,
  ].join("\n");
}

export interface ScanSummaryStats {
  status: string;
  attempts: number;
  attemptsDelta: number;
  fundedCount: number;
  fundedDelta: number;
  attemptsPerSec: number;
  recentResults: ScanResult[];
}

export function formatScanSummary(stats: ScanSummaryStats): string {
  const recentLines = stats.recentResults.length === 0
    ? ["• No scans yet"]
    : stats.recentResults.map((r) => {
        const tag = r.funded ? "💰 FUNDED" : "○ empty";
        const seedPreview = r.mnemonic.split(" ").slice(0, 4).join(" ") + "…";
        return `• ${tag} — <code>${escapeHtml(seedPreview)}</code>`;
      });

  const fundedRecent = stats.recentResults.filter((r) => r.funded);
  const fundedDetail = fundedRecent.length === 0
    ? "None in recent results"
    : fundedRecent.map((r) => {
        const lines = r.balances
          .filter((b) => b.funded && b.balance !== "...")
          .map((b) => `${b.chain.name}: ${parseFloat(b.balance).toFixed(6)} ${b.chain.symbol}`);
        return `<code>${escapeHtml(r.mnemonic)}</code>\n${lines.map(escapeHtml).join("\n")}`;
      }).join("\n\n");

  return [
    "📊 <b>Scan report</b>",
    "",
    `<b>Status:</b> ${escapeHtml(stats.status)}`,
    `<b>Total attempts:</b> ${stats.attempts.toLocaleString()} (+${stats.attemptsDelta.toLocaleString()} since last report)`,
    `<b>Funded found:</b> ${stats.fundedCount.toLocaleString()} (+${stats.fundedDelta} since last report)`,
    `<b>Speed:</b> ${stats.attemptsPerSec.toFixed(2)} seeds/sec`,
    "",
    "<b>Recent scans:</b>",
    ...recentLines,
    "",
    "<b>Funded (recent):</b>",
    fundedDetail,
    "",
    `<i>${new Date().toLocaleString()}</i>`,
  ].join("\n");
}
