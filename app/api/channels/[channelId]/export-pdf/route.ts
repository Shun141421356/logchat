import { NextRequest, NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { db } from "@/db";
import { messages, users, channels } from "@/db/schema";
import { eq, desc } from "drizzle-orm";
import PDFDocument from "pdfkit";
import path from "path";
import fs from "fs";

// フォントパスを解決（publicディレクトリから）
function getFontPath(): string {
  // Next.js API routes: process.cwd() はプロジェクトルート
  return path.join(process.cwd(), "public", "fonts", "NotoSansJP-subset.ttf");
}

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
    const fontPath = getFontPath();
    const hasFont = fs.existsSync(fontPath);

    const doc = new PDFDocument({
      margin: 50,
      size: "A4",
      info: {
        Title: `#${channelName}`,
        Author: "LogChat",
      },
    });

    // 日本語フォントを登録
    if (hasFont) {
      doc.registerFont("NotoSansJP", fontPath);
    }

    const chunks: Buffer[] = [];
    doc.on("data", (chunk: Buffer) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const pageWidth = doc.page.width - 100; // margins (50 each side)

    // フォントを設定するヘルパー
    const setFont = (size: number, color: string) => {
      if (hasFont) {
        doc.font("NotoSansJP").fontSize(size).fillColor(color);
      } else {
        doc.font("Helvetica").fontSize(size).fillColor(color);
      }
    };

    // ヘッダー
    setFont(18, "#1a1a2e");
    doc.text(`# ${channelName}`, 50, 50);

    setFont(9, "#666666");
    doc.text(`エクスポート日時: ${new Date().toLocaleString("ja-JP")}`, 50, 78);

    doc
      .moveTo(50, 98)
      .lineTo(doc.page.width - 50, 98)
      .strokeColor("#e0e0e0")
      .lineWidth(0.5)
      .stroke();

    doc.y = 108;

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

      // ページ境界チェック（ヘッダー部分のため余裕を持たせる）
      if (doc.y > doc.page.height - 120) {
        doc.addPage();
      }

      // 本文なしで画像だけのメッセージは、見出しと画像を同じページに置く
      if (msg.imageUrl && !(msg.content || "").trim()) {
        const mm = msg.imageUrl.match(/^data:image\/(\w+);base64,(.+)$/);
        if (mm) {
          try {
            const im = (doc as unknown as {
              openImage: (src: Buffer) => { width: number; height: number };
            }).openImage(Buffer.from(mm[2], "base64"));
            const sc = Math.min(Math.min(pageWidth, 460) / im.width, (doc.page.height - 200) / im.height, 1);
            if (doc.y + 16 + im.height * sc > doc.page.height - 50) doc.addPage();
          } catch {
            /* 画像エラーは後段で処理 */
          }
        }
      }

      // ユーザー名 + 日時
      setFont(8, "#4a4a8a");
      doc.text(`${msg.username || "Unknown"}  ${dateStr}`, 50, doc.y, {
        width: pageWidth,
      });

      // コンテンツ
      const content = msg.content || "";
      if (content.trim()) {
        renderContent(doc, content, pageWidth, hasFont);
      }

      // 画像
      if (msg.imageUrl) {
        try {
          const match = msg.imageUrl.match(/^data:image\/(\w+);base64,(.+)$/);
          if (match) {
            const imageBuffer = Buffer.from(match[2], "base64");
            // 実寸を測って縮小率を決める（高さを自前で管理して重なりを防ぐ）
            const img = (doc as unknown as {
              openImage: (src: Buffer) => { width: number; height: number };
            }).openImage(imageBuffer);
            const maxW = Math.min(pageWidth, 460);
            const maxH = doc.page.height - 100 - 100; // 1ページに必ず収まる高さ
            const scale = Math.min(maxW / img.width, maxH / img.height, 1);
            const w = img.width * scale;
            const h = img.height * scale;

            doc.y += 4;
            if (doc.y + h > doc.page.height - 50) {
              doc.addPage();
            }

            const imgY = doc.y;
            doc.image(imageBuffer, 50, imgY, { width: w, height: h });
            doc.y = imgY + h + 8; // 画像の下端まで確実に送る
          }
        } catch {
          setFont(8, "#999999");
          doc.text("[画像を読み込めませんでした]", 50, doc.y, { width: pageWidth });
        }
      }

      // 区切り線
      doc.y += 4;
      if (doc.y < doc.page.height - 60) {
        doc
          .moveTo(50, doc.y)
          .lineTo(doc.page.width - 50, doc.y)
          .strokeColor("#f0f0f0")
          .lineWidth(0.3)
          .stroke();
      }
      doc.y += 6;
    }

    doc.end();
  });
}

function renderContent(
  doc: PDFKit.PDFDocument,
  content: string,
  pageWidth: number,
  hasFont: boolean
) {
  const setFont = (size: number, color: string, mono = false) => {
    if (mono) {
      doc.font("Courier").fontSize(size).fillColor(color);
    } else if (hasFont) {
      doc.font("NotoSansJP").fontSize(size).fillColor(color);
    } else {
      doc.font("Helvetica").fontSize(size).fillColor(color);
    }
  };

  const parts = splitContent(content);

  for (const part of parts) {
    if (doc.y > doc.page.height - 80) {
      doc.addPage();
    }

    if (part.type === "code") {
      // コードブロック背景
      const codeText = part.text;
      const innerWidth = pageWidth - 16;

      // 折り返しを含めた実際の高さを測る
      setFont(8, "#2d2d4e", true);
      const textH = doc.heightOfString(codeText, { width: innerWidth });
      const langH = part.lang ? 10 : 0;
      const blockHeight = textH + langH + 10;
      const pageBottom = doc.page.height - 50;
      const fitsOnePage = blockHeight <= pageBottom - 50;

      // 1ページに収まるなら、はみ出す前に改ページ
      if (fitsOnePage && doc.y + blockHeight > pageBottom) {
        doc.addPage();
      }

      const startY = doc.y;
      if (fitsOnePage) {
        doc
          .rect(50, startY, pageWidth, blockHeight)
          .fillColor("#f4f4f8")
          .fill();
      }

      let cursorY = startY + 5;
      if (part.lang) {
        setFont(7, "#6666aa");
        doc.text(part.lang, 58, cursorY, { width: innerWidth });
        cursorY += langH;
      }

      setFont(8, "#2d2d4e", true);
      doc.text(codeText, 58, cursorY, { width: innerWidth });

      // 長すぎて複数ページに渡る場合はflow後のyをそのまま使う
      doc.y = fitsOnePage ? startY + blockHeight + 6 : doc.y + 6;

    } else if (part.type === "spoiler") {
      // スポイラーブロック
      setFont(9, "#b45309");
      doc.text(`▼ ${part.title || "スポイラー"}`, 50, doc.y, { width: pageWidth });

      setFont(9, "#78350f");
      doc.text(part.text, 60, doc.y, { width: pageWidth - 10 });
      doc.y += 3;

    } else {
      // 通常テキスト（インラインコード除去）
      const cleaned = part.text.replace(/`([^`]+)`/g, "[$1]");
      setFont(10, "#1a1a1a");
      doc.text(cleaned, 50, doc.y, { width: pageWidth });
      doc.y += 2;
    }
  }
}

interface ContentPart {
  type: "text" | "code" | "spoiler";
  text: string;
  lang?: string;
  title?: string;
}

function splitContent(content: string): ContentPart[] {
  const parts: ContentPart[] = [];
  const allMatches: Array<{ index: number; end: number; part: ContentPart }> = [];

  const spoilerRegex = /```spoiler ([^\n]*)\n([\s\S]*?)```/g;
  const codeRegex = /```(\w*)\n([\s\S]*?)```/g;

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

  allMatches.sort((a, b) => a.index - b.index);

  let lastIndex = 0;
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

  const [channel] = await db
    .select({ name: channels.name })
    .from(channels)
    .where(eq(channels.id, channelId))
    .limit(1);

  if (!channel) {
    return NextResponse.json({ error: "チャンネルが見つかりません" }, { status: 404 });
  }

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
