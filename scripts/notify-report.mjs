import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = join(__dirname, "..");
const LATEST_JSON_PATH = join(ROOT_DIR, "site", "data", "latest.json");
const REPORTS_DIR = join(ROOT_DIR, "site", "reports");
const LIVE_SITE_URL = "https://marsad-intel.pages.dev";

function escapeHtml(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function resolveNodemailer() {
  const searchBases = [
    process.env.REPORT_DEPS_DIR ? join(process.env.REPORT_DEPS_DIR, "package.json") : null,
    "/tmp/marsad-report-deps/package.json",
    join(ROOT_DIR, "package.json")
  ].filter(Boolean);

  for (const base of searchBases) {
    try {
      const req = createRequire(base);
      return req("nodemailer");
    } catch {}
  }
  throw new Error("nodemailer not found. Install into /tmp/marsad-report-deps first.");
}

export function buildEmailSubject(data) {
  const tension = data?.tension_index ?? 50;
  const date = (data?.meta?.updated_at || new Date().toISOString()).slice(0, 10);
  return `مرصد | تقرير الوضع — مؤشر التوتر ${tension}/100 (${date})`;
}

export function buildArabicEmailHtml(data) {
  const tension = data?.tension_index ?? 50;
  const delta = Number(data?.tension_delta) || 0;
  const deltaStr = delta > 0 ? `▲ +${delta}` : delta < 0 ? `▼ ${delta}` : "• 0";
  const tensionColor = tension >= 80 ? "#ef4444" : tension >= 65 ? "#f59e0b" : "#06b6d4";
  const utcStamp = (data?.meta?.updated_at || new Date().toISOString()).replace("T", " ").slice(0, 16) + " UTC";

  const lenses = [
    { key: "economic", label: "الزاوية الاقتصادية", color: "#10b981" },
    { key: "military_strategic", label: "الزاوية العسكرية والاستراتيجية", color: "#ef4444" },
    { key: "social", label: "الزاوية الاجتماعية والإنسانية", color: "#f59e0b" },
    { key: "diplomatic_political", label: "الزاوية الدبلوماسية والسياسية", color: "#06b6d4" }
  ];

  const lensesRows = lenses
    .map((cfg) => {
      const l = data?.four_lenses?.[cfg.key] || {};
      return `
        <tr>
          <td style="padding:10px 14px;background:#111a2b;border-radius:8px;border-right:4px solid ${cfg.color};">
            <div style="font-size:13px;font-weight:700;color:${cfg.color};margin-bottom:4px;">${escapeHtml(cfg.label)}</div>
            <div style="font-size:13px;font-weight:700;color:#f1f5f9;margin-bottom:3px;">${escapeHtml(l.headline_ar || "")}</div>
            <div style="font-size:12px;color:#cbd5e1;line-height:1.6;">${escapeHtml(l.analysis_ar || "")}</div>
          </td>
        </tr>
        <tr><td style="height:8px;"></td></tr>
      `;
    })
    .join("");

  const top5 = [...(data?.events || [])]
    .sort((a, b) => (b.severity - a.severity) || (b.source_count - a.source_count))
    .slice(0, 5);

  const top5Html = top5
    .map((e, i) => {
      const url = e.sources?.[0]?.url || LIVE_SITE_URL;
      const src = e.sources?.[0]?.source_ar || "المصدر";
      const badgeColor = e.severity >= 5 ? "#dc2626" : e.severity === 4 ? "#d97706" : "#0284c7";
      return `
        <tr>
          <td style="padding:9px 12px;background:#0e1726;border-bottom:1px solid #1e293b;">
            <span style="display:inline-block;background:${badgeColor};color:#ffffff;font-family:monospace;font-size:11px;font-weight:700;padding:2px 6px;border-radius:4px;margin-left:6px;">S${e.severity}</span>
            <span style="font-size:12px;color:#38bdf8;font-weight:700;">${escapeHtml(e.location_ar || "")}</span>
            <div style="font-size:13px;font-weight:700;color:#f8fafc;margin:4px 0 3px;">${i + 1}. ${escapeHtml(e.title_ar || "")}</div>
            <div style="font-size:12px;color:#94a3b8;line-height:1.5;">${escapeHtml(e.summary_ar || "")}</div>
            <div style="margin-top:5px;font-size:11px;">
              <a href="${escapeHtml(url)}" style="color:#38bdf8;text-decoration:none;">المصدر: ${escapeHtml(src)} ↗</a>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  return `<!DOCTYPE html>
<html lang="ar" dir="rtl">
<head><meta charset="UTF-8"></head>
<body style="margin:0;padding:0;background:#060a12;font-family:'IBM Plex Sans Arabic',Tahoma,Arial,sans-serif;direction:rtl;text-align:right;color:#e2e8f0;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#060a12;padding:20px 10px;">
    <tr>
      <td align="center">
        <table role="presentation" width="660" cellpadding="0" cellspacing="0" style="max-width:660px;width:100%;background:#0b1220;border:1px solid #1e293b;border-radius:12px;overflow:hidden;">
          <tr>
            <td style="padding:20px 22px;background:linear-gradient(135deg,#070d18,#10203a);border-bottom:2px solid #06b6d4;">
              <div style="font-size:20px;font-weight:700;color:#ffffff;">مرصد | Marsad Intel v2.1</div>
              <div style="font-size:12px;color:#94a3b8;margin-top:3px;">تقرير غرفة العمليات العالمية والأسواق • ${escapeHtml(utcStamp)}</div>
              <div style="margin-top:12px;display:inline-block;padding:6px 14px;border-radius:999px;background:rgba(239,68,68,0.16);border:1px solid ${tensionColor};color:${tensionColor};font-size:13px;font-weight:700;">
                مؤشر التوتر: ${tension}/100 (${escapeHtml(deltaStr)}) — ${escapeHtml(data?.tension_level_ar || "")}
              </div>
            </td>
          </tr>

          <tr>
            <td style="padding:16px 22px 8px;">
              <div style="font-size:14px;font-weight:700;color:#06b6d4;margin-bottom:8px;">التحليل العام لغرفة العمليات</div>
              <div style="padding:12px 14px;background:#111a2b;border:1px solid #1e3a5f;border-radius:8px;font-size:13px;color:#f1f5f9;line-height:1.7;">
                ${escapeHtml(data?.overall_synthesis?.ar || "")}
              </div>
            </td>
          </tr>

          <tr>
            <td style="padding:12px 22px 4px;">
              <div style="font-size:14px;font-weight:700;color:#06b6d4;margin-bottom:8px;">تحليل الزوايا الأربع</div>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                ${lensesRows}
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:8px 22px 14px;">
              <div style="font-size:14px;font-weight:700;color:#06b6d4;margin-bottom:8px;">أبرز 5 أحداث حرجة</div>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #1e293b;border-radius:8px;overflow:hidden;">
                ${top5Html}
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:14px 22px 20px;background:#080e1a;border-top:1px solid #1e293b;">
              <div style="font-size:13px;font-weight:700;color:#f8fafc;margin-bottom:10px;">روابط غرفة العمليات والتقارير المحدثة</div>
              <div style="line-height:2;">
                <a href="${LIVE_SITE_URL}" style="display:inline-block;padding:6px 12px;margin:2px 0 2px 6px;background:#06b6d4;color:#04111d;font-size:12px;font-weight:700;border-radius:6px;text-decoration:none;">غرفة العمليات الحية</a>
                <a href="${LIVE_SITE_URL}/reports/marsad-latest-brief.pdf" style="display:inline-block;padding:6px 12px;margin:2px 0 2px 6px;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:700;border-radius:6px;text-decoration:none;border:1px solid #334155;">التقرير PDF</a>
                <a href="${LIVE_SITE_URL}/reports/marsad-latest-data.xlsx" style="display:inline-block;padding:6px 12px;margin:2px 0 2px 6px;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:700;border-radius:6px;text-decoration:none;border:1px solid #334155;">ملف Excel</a>
                <a href="${LIVE_SITE_URL}/reports/marsad-map.png" style="display:inline-block;padding:6px 12px;margin:2px 0 2px 6px;background:#1e293b;color:#f8fafc;font-size:12px;font-weight:700;border-radius:6px;text-decoration:none;border:1px solid #334155;">خريطة الموقف PNG</a>
              </div>
              <div style="font-size:11px;color:#64748b;margin-top:12px;">
                مرصد (Marsad Intel) — لأغراض المتابعة المعلوماتية فقط وليس نصيحة مالية أو استثمارية.
              </div>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

export function buildTelegramCaption(data) {
  const tension = data?.tension_index ?? 50;
  const delta = Number(data?.tension_delta) || 0;
  const deltaStr = delta > 0 ? `+${delta}` : `${delta}`;
  const top3 = [...(data?.events || [])]
    .sort((a, b) => (b.severity - a.severity) || (b.source_count - a.source_count))
    .slice(0, 3)
    .map((e, i) => `${i + 1}. [S${e.severity}] ${e.location_ar}: ${e.title_ar}`)
    .join("\n");

  const caption = [
    `مرصد | تقرير غرفة العمليات`,
    `مؤشر التوتر: ${tension}/100 (${deltaStr}) — ${data?.tension_level_ar || ""}`,
    ``,
    top3,
    ``,
    `غرفة العمليات الحية: ${LIVE_SITE_URL}`
  ].join("\n");

  // Telegram caption max length is 1024 chars
  return caption.length > 1000 ? caption.slice(0, 997) + "…" : caption;
}

export async function dispatchReports({
  latestJsonPath = LATEST_JSON_PATH,
  reportsDir = REPORTS_DIR,
  gmailUser = process.env.GMAIL_USER || "",
  gmailAppPassword = process.env.GMAIL_APP_PASSWORD || "",
  reportToEmail = process.env.REPORT_TO_EMAIL || "",
  telegramBotToken = process.env.TELEGRAM_BOT_TOKEN || "",
  telegramChatId = process.env.TELEGRAM_CHAT_ID || "",
  fetchImpl = fetch,
  createTransportImpl = null
} = {}) {
  const results = {
    email: { skipped: true, ok: true },
    telegram: { skipped: true, ok: true }
  };

  if (!existsSync(latestJsonPath)) {
    console.log("[Marsad Notify] Skipped: latest.json not found.");
    return results;
  }

  const data = JSON.parse(readFileSync(latestJsonPath, "utf8"));
  const pdfPath = join(reportsDir, "marsad-latest-brief.pdf");
  const mapPath = join(reportsDir, "marsad-map.png");

  // Channel A: Gmail SMTP (nodemailer)
  if (gmailUser && gmailAppPassword) {
    const to = reportToEmail || gmailUser;
    const subject = buildEmailSubject(data);
    const html = buildArabicEmailHtml(data);
    const attachments = [];
    if (existsSync(pdfPath)) {
      attachments.push({ filename: "marsad-latest-brief.pdf", path: pdfPath, contentType: "application/pdf" });
    }
    if (existsSync(mapPath)) {
      attachments.push({ filename: "marsad-map.png", path: mapPath, contentType: "image/png" });
    }

    try {
      const transport = createTransportImpl
        ? createTransportImpl()
        : resolveNodemailer().createTransport({
            service: "gmail",
            auth: { user: gmailUser, pass: gmailAppPassword }
          });

      const info = await transport.sendMail({
        from: `"Marsad Intel (مرصد)" <${gmailUser}>`,
        to,
        subject,
        html,
        attachments
      });
      console.log(`[Marsad Notify] Gmail SMTP sent to ${to} (${info?.messageId || "ok"}, ${attachments.length} attachments).`);
      results.email = { skipped: false, ok: true, to, messageId: info?.messageId || "ok", attachmentsCount: attachments.length };
    } catch (err) {
      console.error(`[Marsad Notify] Gmail SMTP error: ${err.message}`);
      results.email = { skipped: false, ok: false, error: err.message };
    }
  } else {
    console.log("[Marsad Notify] Gmail SMTP skipped (GMAIL_USER / GMAIL_APP_PASSWORD not configured).");
  }

  // Channel B: Telegram Bot API (native fetch)
  if (telegramBotToken && telegramChatId) {
    if (!existsSync(pdfPath)) {
      console.log("[Marsad Notify] Telegram skipped: marsad-latest-brief.pdf not found.");
    } else {
      try {
        const pdfBytes = readFileSync(pdfPath);
        const form = new FormData();
        form.append("chat_id", String(telegramChatId));
        form.append("caption", buildTelegramCaption(data));
        form.append("document", new Blob([pdfBytes], { type: "application/pdf" }), "marsad-latest-brief.pdf");

        const tgUrl = `https://api.telegram.org/bot${encodeURIComponent(telegramBotToken)}/sendDocument`;
        const res = await fetchImpl(tgUrl, {
          method: "POST",
          body: form,
          signal: AbortSignal.timeout(30000)
        });
        const body = await res.json().catch(() => ({}));
        if (!res.ok || body.ok === false) {
          throw new Error(`HTTP ${res.status}: ${body.description || "Telegram error"}`);
        }
        console.log(`[Marsad Notify] Telegram PDF sent to chat ${telegramChatId}.`);
        results.telegram = { skipped: false, ok: true, messageId: body?.result?.message_id };
      } catch (err) {
        console.error(`[Marsad Notify] Telegram error: ${err.message}`);
        results.telegram = { skipped: false, ok: false, error: err.message };
      }
    }
  } else {
    console.log("[Marsad Notify] Telegram skipped (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID not configured).");
  }

  return results;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  dispatchReports().catch((err) => {
    console.error("[Marsad Notify] Fatal error:", err.message);
    // Keep non-fatal so notification misconfig never breaks intelligence ingestion
    process.exitCode = 0;
  });
}
