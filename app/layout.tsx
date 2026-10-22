import type { Metadata, Viewport } from "next";
import "./globals.css";
import "./public-reading.css";

export const metadata: Metadata = {
  title: "纸间 · 小说书城与创作",
  description: "发现已发布的小说，翻开故事，继续阅读。",
  icons: {
    icon: "/favicon.svg",
    shortcut: "/favicon.svg",
  },
};

export const viewport: Viewport = { width: "device-width", initialScale: 1 };

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="zh-CN">
      <body className="antialiased">{children}</body>
    </html>
  );
}
