import Appearance from "../components/Appearance";

import type { Metadata, Viewport } from "next";
import "./globals.css";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

export const metadata: Metadata = {
  title: "Order Desk - Restaurant Operations & QR Table Ordering",
  description: "Real-time table ordering, kitchen display system (KDS), and floor service management.",
  icons: {
    icon: "/favicon.svg",
    apple: "/favicon.svg",
  },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en">
      <head>
        <link
          rel="stylesheet"
          href="/icons/css/all.min.css"
        />
      </head>
      <body className="antialiased min-h-screen w-full overflow-x-hidden"><Appearance/>{children}</body>
    </html>
  );
}
