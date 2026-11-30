import type { Metadata, Viewport } from "next";
import { TabBar } from "@/components/TabBar";
import "./globals.css";

export const metadata: Metadata = {
  title: "harass-memo",
  description: "面談を文字起こしして残すメモアプリ。ハラスメント対策の機能つき",
};

export const viewport: Viewport = { themeColor: "#0e0f11", viewportFit: "cover", width: "device-width", initialScale: 1 };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="ja">
      <body>
        <div className="shell">
          <main>{children}</main>
          <p className="foot">すべてこのPCの中だけに保存します。会社や他の人には送りません。点数も、他の人との比較もつくりません。</p>
        </div>
        <TabBar />
      </body>
    </html>
  );
}
