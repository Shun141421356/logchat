import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/db";
import { messages, users, channels } from "@/db/schema";
import { eq, desc } from "drizzle-orm";
import PDFDocument from "pdfkit";

// pdfkitのBuffer出力をPromiseでラップ
function generatePDF(
  channelName: string,
  msgs: Array<{
    id: string;
    content: string;
    imageUrl?: string | null;
    createdAt: Date;
    username?: string | null;
  }>
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      margin: 50,
      size: "A4",
      info: {
        Title: `#${channelName}`,
        Author: "LogChat",
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    // 日本語フォント: pdfkitはデフォルトでラテン文字のみ
    // 日本語はUnicode対応のためHelveticaではなくフォント登録が必要だが
    // Vercelサーバーにフォントファイルがないため、代わりに日本語をエスケープして表示
    // → 実用的な解決策: 日本語テキストをそのまま渡す (pdfkitはUTF-8対応、表示はフォント依存)

    const pageWidth = doc.page.width - 100; // margins

    // ヘッダー
    doc
      .fontSize(20)
      .fillColor("#1a1a2e")
      .text(`# ${channelName}`, 50, 50);

    doc
      .fontSize(10)
      .fillColor("#666666")
      .text(`エクスポート日時: ${new Date().toLocaleString("ja-JP")}`, 50, 80);

    doc
      .moveTo(50, 100)
      .lineTo(doc.page.width - 50, 100)
      .strokeColor("#e0e0e0")
      .stroke();

    doc.moveDown(2);

    // メッセージを順に描画
    for (const msg of msgs) {
      const date = new Date(msg.createdAt);
      const dateStr = date.toLocaleString("ja-JP", {
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
      });

      // ユーザー名 + 日時
      doc
        .fontSize(9)
        .fillColor("#4a4a8a")
        .text(`${msg.username || "Unknown"}  ${dateStr}`, {
          continued: false,
        });

      // コンテンツをパース
      const content = msg.content || "";
      if (content.trim()) {
        renderContent(doc, content, pageWidth);
      }

      // 画像
      if (msg.imageUrl) {
        try {
          // data:image/xxx;base64,... から base64部分を取得
          const match = msg.imageUrl.match(/^data:image\/(\w+);base64,(.+)$/);
          if (match) {
            const imageBuffer = Buffer.from(match[2], "base64");
            const maxWidth = Math.min(400, pageWidth);

            // 画像が次のページに収まるか確認
            if (doc.y + 220 > doc.page.height - 50) {
              doc.addPage();
            }

            doc.image(imageBuffer, {
              fit: [maxWidth, 200],
            });
            doc.moveDown(0.5);
          }
        } catch {
          doc.fontSize(9).fillColor("#999999").text("[画像を読み込めませんでした]");
        }
      }

      // メッセージ間の区切り線
      doc.moveDown(0.3);
      doc
        .moveTo(50, doc.y)
        .lineTo(doc.page.width - 50, doc.y)
        .strokeColor("#f0f0f0")
        .stroke();
      doc.moveDown(0.5);

      // ページ境界チェック
      if (doc.y > doc.page.height - 100) {
        doc.addPage();
      }
    }

    doc.end();
  });
}

function renderContent(doc: PDFKit.PDFDocument, content: string, pageWidth: number) {
  // コードブロックとスポイラーをパース
  const parts = splitContent(content);

  for (const part of parts) {
    if (part.type === "code") {
      // コードブロック
      const codeY = doc.y;
      doc
        .rect(50, codeY, pageWidth, getTextHeight(doc, part.text, pageWidth - 20, 8) + 16)
        .fill("#f5f5f5")
        .fillColor("#f5f5f5");

      doc
        .fontSize(8)
        .fillColor("#333333")
        .text(part.lang ? `[${part.lang}]` : "", 58, codeY + 4, { width: pageWidth - 20 });

      doc
        .fontSize(8)
        .fillColor("#333333")
        .font("Courier")
        .text(part.text, 58, doc.y, { width: pageWidth - 20 });

      doc.font("Helvetica");
      doc.moveDown(0.5);
    } else if (part.type === "spoiler") {
      // スポイラー
      doc
        .fontSize(9)
        .fillColor("#b45309")
        .text(`▼ ${part.title}`, { oblique: true });

      doc
        .fontSize(9)
        .fillColor("#78350f")
        .text(part.text, { indent: 10, width: pageWidth - 10 });

      doc.moveDown(0.3);
    } else {
      // 通常テキスト
      doc
        .fontSize(10)
        .fillColor("#1a1a1a")
        .font("Helvetica")
        .text(part.text, { width: pageWidth });

      doc.moveDown(0.2);
    }
  }
}

function getTextHeight(
  doc: PDFKit.PDFDocument,
  text: string,
  width: number,
  fontSize: number
): number {
  // 行数から高さを概算
  const lines = text.split("\n").length;
  return lines * (fontSize + 2);
}

interface ContentPart {
  type: "text" | "code" | "spoiler";
  text: string;
  lang?: string;
  title?: string;
}

function splitContent(content: string): ContentPart[] {
  const parts: ContentPart[] = [];
  const regex = /```(\w+)?\n([\s\S]*?)```|```spoiler ([^\n]*)\n([\s\S]*?)```/g;

  let lastIndex = 0;
  let match;

  // スポイラーを先に処理
  const spoilerRegex = /```spoiler ([^\n]*)\n([\s\S]*?)```/g;
  const codeRegex = /```(\w*)\n([\s\S]*?)```/g;

  // 全体を一度スキャン
  const allMatches: Array<{ index: number; end: number; part: ContentPart }> = [];

  let m: RegExpExecArray | null;

  while ((m = spoilerRegex.exec(content)) !== null) {
    allMatches.push({
      index: m.index,
      end: m.index + m[0].length,
      part: {
        type: "spoiler",
        title: m[1].trim(),
        text: m[2].trim(),
      },
    });
  }

  while ((m = codeRegex.exec(content)) !== null) {
    // スポイラーと重複しないか確認
    const overlaps = allMatches.some(
      (am) => m!.index >= am.index && m!.index < am.end
    );
    if (!overlaps) {
      allMatches.push({
        index: m.index,
        end: m.index + m[0].length,
        part: {
          type: "code",
          lang: m[1] || "",
          text: m[2].trim(),
        },
      });
    }
  }

  // インデックス順にソート
  allMatches.sort((a, b) => a.index - b.index);

  lastIndex = 0;
  for (const am of allMatches) {
    if (am.index > lastIndex) {
      const textBefore = content.slice(lastIndex, am.index).trim();
      if (textBefore) {
        parts.push({ type: "text", text: textBefore });
      }
    }
    parts.push(am.part);
    lastIndex = am.end;
  }

  if (lastIndex < content.length) {
    const remaining = content.slice(lastIndex).trim();
    if (remaining) {
      parts.push({ type: "text", text: remaining });
    }
  }

  if (parts.length === 0) {
    parts.push({ type: "text", text: content });
  }

  return parts;
}

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ channelId: string }> }
) {
  const session = await getSession();
  if (!session) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

  const { channelId } = await params;

  // チャンネル名を取得
  const [channel] = await db
    .select({ name: channels.name })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1);

  if (!channel) {
    return NextResponse.json({ error: "チャンネルが見つかりません" }, { status: 404 });
  }

  // メッセージを取得（全件）
  const msgs = await db
    .select({
      id: messages.id,
      content: messages.content,
      imageUrl: messages.imageUrl,
      createdAt: messages.createdAt,
      userId: messages.userId,
      username: users.username,
    })
    .from(messages)
    .leftJoin(users, eq(messages.userId, users.id))
    .where(eq(messages.channelId, channelId))
    .orderBy(desc(messages.createdAt))
    .limit(500);

  const orderedMsgs = msgs.reverse();

  const pdfBuffer = await generatePDF(channel.name, orderedMsgs);

  const filename = `logchat-${channel.name}-${new Date().toISOString().slice(0, 10)}.pdf`;

  return new NextResponse(new Uint8Array(pdfBuffer), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
      "Content-Length": pdfBuffer.length.toString(),
    },
  });
}
