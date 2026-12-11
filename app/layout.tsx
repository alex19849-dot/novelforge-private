import "./globals.css";
import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "NovelForge",
  description: "Private Romance Story Builder",
  manifest: "/manifest.json?v=mq-20261211",
  themeColor: "#7a5c3e",
  icons: {
    icon: "/icon.png?v=mq-20261211",
    apple: "/icon.png?v=mq-20261211",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
