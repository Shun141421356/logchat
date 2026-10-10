"use client";
import { useEffect, useRef, useState, useCallback } from "react";
import { Hash, Archive, Menu, Download } from "lucide-react";
import { MessageItem } from "./MessageItem";
import { MessageInput } from "./MessageInput";
import { cn } from "@/lib/utils";

interface Message {
  id: string;
  content: string;
  imageUrl?: string | null;
  createdAt: string;
  editedAt?: string | null;
  userId: string;
  username?: string | null;
  avatarColor?: string | null;
}

interface ChannelViewProps {
  channelId: string;
  channelName: string;
  isArchived: boolean;
  onOpenSidebar: () => void;
  isDesktop: boolean;
}

export function ChannelView({ channelId, channelName, isArchived, onOpenSidebar, isDesktop }: ChannelViewProps) {
  const [messages, setMessages] = useState<Message[]>([]);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);
  const pollRef = useRef<NodeJS.Timeout | null>(null);
  const lastCountRef = useRef(0);

  const fetchMessages = useCallback(async () => {
    try {
      const res = await fetch(`/api/channels/${channelId}/messages?limit=100`);
      if (res.ok) {
        const data = await res.json();
        setMessages(data);
        // 新メッセージがあれば最下部へスクロール
        if (data.length > lastCountRef.current) {
          lastCountRef.current = data.length;
          setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
        }
      }
    } finally {
      setLoading(false);
    }
  }, [channelId]);

  useEffect(() => {
    setLoading(true);
    setMessages([]);
    lastCountRef.current = 0;
    fetchMessages();

    pollRef.current = setInterval(fetchMessages, 4000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [channelId, fetchMessages]);

  // 初回ロード後にスクロール
  useEffect(() => {
    if (!loading && messages.length > 0) {
      bottomRef.current?.scrollIntoView({ behavior: "instant" });
    }
  }, [loading]);

  const handleSend = async (content: string, imageUrl?: string) => {
    const res = await fetch(`/api/channels/${channelId}/messages`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ content, imageUrl }),
    });
    if (res.ok) {
      const msg = await res.json();
      setMessages((prev) => {
        const next = [...prev, msg];
        lastCountRef.current = next.length;
        return next;
      });
      setTimeout(() => bottomRef.current?.scrollIntoView({ behavior: "smooth" }), 50);
    }
  };

  const handleDelete = (messageId: string) => {
    setMessages((prev) => prev.filter((m) => m.id !== messageId));
    lastCountRef.current -= 1;
  };

  const handleExportPDF = async () => {
    setExporting(true);
    try {
      const res = await fetch(`/api/channels/${channelId}/export-pdf`);
      if (!res.ok) throw new Error("export failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const filename = `logchat-${channelName}-${new Date().toISOString().slice(0, 10)}.pdf`;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    } catch {
      alert("PDFの生成に失敗しました");
    } finally {
      setExporting(false);
    }
  };

  const handleEdit = (messageId: string, newContent: string) => {
    setMessages((prev) =>
      prev.map((m) =>
        m.id === messageId ? { ...m, content: newContent, editedAt: new Date().toISOString() } : m
      )
    );
  };

  return (
    <div className="flex-1 flex flex-col h-screen min-w-0">
      {/* チャンネルヘッダー */}
      <div className={cn("py-3 border-b border-white/5 flex items-center gap-2 flex-shrink-0 bg-[#13131f]/80 backdrop-blur-sm", isDesktop ? "px-4" : "px-3")}>
        {!isDesktop && (
          <button
            onClick={onOpenSidebar}
            className="p-1.5 -ml-1 rounded-md hover:bg-white/10 transition-colors"
          >
            <Menu className="w-4.5 h-4.5 text-white/60" />
          </button>
        )}
        <Hash className="w-4 h-4 text-white/40" />
        <span className="text-white font-semibold text-sm truncate">{channelName}</span>
        {isArchived && (
          <span className="flex items-center gap-1 text-xs text-amber-400/70 bg-amber-400/10 px-2 py-0.5 rounded-full flex-shrink-0">
            <Archive className="w-3 h-3" />
            アーカイブ済み
          </span>
        )}
        <div className="ml-auto flex-shrink-0">
          <button
            onClick={handleExportPDF}
            disabled={exporting || messages.length === 0}
            title="PDFでエクスポート"
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-md text-xs text-white/50 hover:text-white/80 hover:bg-white/10 transition-colors disabled:opacity-30 disabled:cursor-not-allowed"
          >
            <Download className={cn("w-3.5 h-3.5", exporting && "animate-bounce")} />
            {isDesktop && <span>PDF</span>}
          </button>
        </div>
      </div>

      {/* メッセージ一覧 */}
      <div className="flex-1 overflow-y-auto py-4">
        {loading ? (
          <div className="flex items-center justify-center h-full">
            <div className="w-5 h-5 border-2 border-indigo-500/50 border-t-indigo-400 rounded-full animate-spin" />
          </div>
        ) : messages.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full text-white/20">
            <Hash className="w-12 h-12 mb-3 opacity-20" />
            <p className="text-sm">まだメッセージがありません</p>
            <p className="text-xs mt-1 opacity-60">最初のメッセージを送りましょう</p>
          </div>
        ) : (
          <div>
            {messages.map((msg, i) => {
              const prev = messages[i - 1];
              const isFirst =
                !prev ||
                prev.userId !== msg.userId ||
                new Date(msg.createdAt).getTime() - new Date(prev.createdAt).getTime() > 5 * 60 * 1000;
              return (
                <MessageItem
                  key={msg.id}
                  message={msg}
                  isFirst={isFirst}
                  channelId={channelId}
                  onDelete={handleDelete}
                  onEdit={handleEdit}
                />
              );
            })}
            <div ref={bottomRef} className="h-2" />
          </div>
        )}
      </div>

      {/* 入力エリア */}
      <MessageInput onSend={handleSend} channelName={channelName} isArchived={isArchived} />
    </div>
  );
}
